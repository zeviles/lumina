// Your devices, kept in sync with each other. No account and no storage anywhere.
//
// Every device has its own short pairing code. Typing one device's code on a new device adds the new one to the
// whole group: every device you've linked before learns about it, and they all swap library, history and
// progress. While devices are open they send what changed every 30 seconds; a device that was off asks the
// others for everything when it starts.
//
// Messages travel through public MQTT relays (see relay.ts), which works on any network, even when two devices
// can't reach each other directly (phone data, strict routers). The relays only pass along scrambled bytes:
// everything is compressed, then encrypted with AES-GCM using the group key, which never leaves your devices,
// and topic names are hashes. Nothing is stored on the relays.
//
// Pairing: the code (10 characters, 50 bits) is stretched with PBKDF2 and used only to introduce the two
// devices. The group key itself is sent under an ECDH key agreement, so even someone who recorded the pairing
// and later guessed the code could not read it.
import { useSyncExternalStore } from 'react';
import { DEVICE_SETTINGS, defaultSettings, getState, setState, subscribeState, withoutStamps, type AppState, type Settings } from '../state';
import type { ExtMeta } from '../types';
import { Relay } from './relay';
import { availableMap, refreshRepos } from './repos';
import { toast } from './toast';
import { mergeBy, mergeMax, pickHistory, pickRead, pickWatch } from './progressMerge';

const STORE = 'lumina.devices.v1';
/** Heartbeat: devices say they're here this often, even with nothing new. */
const TICK_MS = 15_000;
/**
 * Seen within this long counts as online: four heartbeats, so a lost message or two (or a timer the system
 * delayed while the app was in the background) doesn't show a device that is on as offline.
 */
const ONLINE_MS = 90_000;
const CODE_ABC = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; // Crockford base32: no I, L, O, U

export interface DevicePeer {
  name: string;
  seen: number;
  synced?: number;
}
interface DevStore {
  /** Group id and key (base64url). */
  g: string;
  k: string;
  /** This device. */
  me: string;
  name: string;
  /** This device's pairing code (10 characters, shown as XXXXX-XXXXX). */
  code: string;
  peers: Record<string, DevicePeer>;
  on: boolean;
}

// ───── bytes and crypto ─────
const enc = new TextEncoder();
const dec = new TextDecoder();
const b64u = (buf: ArrayBuffer | Uint8Array) => {
  let s = '';
  const a = new Uint8Array(buf as ArrayBuffer);
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const randId = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const hex = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function pipe(bytes: Uint8Array, t: CompressionStream | DecompressionStream) {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(t)).arrayBuffer());
}
/** JSON → deflate → AES-GCM → "iv.ciphertext" */
async function seal(key: CryptoKey, o: unknown): Promise<string> {
  let body = enc.encode(JSON.stringify(o));
  const zip = typeof CompressionStream !== 'undefined';
  if (zip) body = await pipe(body, new CompressionStream('deflate-raw'));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, body as BufferSource);
  return (zip ? 'z' : 'j') + b64u(iv) + '.' + b64u(ct);
}
async function unseal(key: CryptoKey, s: unknown): Promise<any | null> {
  try {
    if (typeof s !== 'string' || s.length > 30_000_000) return null;
    const [ivs, cts] = s.slice(1).split('.');
    let body = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(ivs) }, key, unb64u(cts)));
    if (s[0] === 'z') body = await pipe(body, new DecompressionStream('deflate-raw'));
    return JSON.parse(dec.decode(body));
  } catch {
    return null;
  }
}
const aesKey = (raw: Uint8Array) => crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
async function codeKey(code: string) {
  const base = await crypto.subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('lumina-pair-v2'), iterations: 200_000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}
const newEcdh = () => crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveKey']) as Promise<CryptoKeyPair>;
const exportPub = async (k: CryptoKey) => b64u(await crypto.subtle.exportKey('raw', k));
async function sharedKey(mine: CryptoKey, theirPub: string) {
  const pub = await crypto.subtle.importKey('raw', unb64u(theirPub) as BufferSource, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  return crypto.subtle.deriveKey({ name: 'ECDH', public: pub }, mine, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// ───── codes ─────
function newCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => CODE_ABC[b & 31]).join('');
}
/** Accepts typing slips: lower case, spaces, dashes, O for 0, I/L for 1. */
export function normalizeCode(input: string): string | null {
  const c = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');
  return /^[0-9A-HJKMNP-TV-Z]{10}$/.test(c) ? c : null;
}
export const formatCode = (c: string) => `${c.slice(0, 5)}-${c.slice(5)}`;
const pairTopic = async (code: string) => `lumina/p2/${(await hex('lumina-pair:' + code)).slice(0, 32)}`;
const groupBase = async (g: string) => `lumina/d2/${(await hex('lumina-devices:' + g)).slice(0, 32)}`;

// ───── storage ─────
const defaultName = () => (window.lumina.platform === 'android' ? (Math.min(screen.width, screen.height) >= 600 ? 'Tablet' : 'Phone') : 'PC');
function load(): DevStore {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (s && typeof s.g === 'string' && typeof s.k === 'string' && typeof s.me === 'string' && typeof s.code === 'string') return { peers: {}, on: true, ...s };
  } catch {
    /* corrupt: start fresh */
  }
  // Devices linked by 0.7.9 keep their group.
  let old: any = null;
  try {
    old = JSON.parse(localStorage.getItem('lumina.liveLink.v1') || 'null');
  } catch {
    /* none */
  }
  const fresh: DevStore = {
    g: old?.g ?? randId(12),
    k: old?.k ?? b64u(crypto.getRandomValues(new Uint8Array(32))),
    me: old?.me ?? randId(10),
    name: defaultName(),
    code: newCode(),
    peers: old?.peers ? Object.fromEntries(Object.entries(old.peers).map(([id, p]: any) => [id, { name: String(p?.name || 'Device'), seen: 0 }])) : {},
    on: true,
  };
  save(fresh);
  return fresh;
}
let store: DevStore | null = null;
const st = () => (store ??= load());
function save(s: DevStore) {
  store = s;
  try {
    localStorage.setItem(STORE, JSON.stringify(s));
  } catch {
    /* storage full */
  }
  emit();
}

// ───── status for Settings ─────
export interface DevicesView {
  me: string;
  name: string;
  code: string;
  on: boolean;
  peers: { id: string; name: string; online: boolean; seen: number; synced?: number }[];
  pairing: '' | 'working' | 'done' | 'error';
  pairMsg: string;
  connected: boolean;
  /** Relay brokers connected, of how many. */
  links: number;
  linksOf: number;
  /** The last thing that went wrong while syncing, if anything. */
  problem: string;
}
let pairing: DevicesView['pairing'] = '';
let pairMsg = '';
let connected = false;
let problem = '';
let view: DevicesView | null = null;
const listeners = new Set<() => void>();
function emit() {
  view = null;
  listeners.forEach((f) => f());
}
function getView(): DevicesView {
  if (view) return view;
  const s = st();
  const now = Date.now();
  view = {
    me: s.me,
    name: s.name,
    code: s.code,
    on: s.on,
    peers: Object.entries(s.peers)
      .map(([id, p]) => ({ id, name: p.name, online: now - p.seen < ONLINE_MS, seen: p.seen, synced: p.synced }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    pairing,
    pairMsg,
    connected,
    links: relay?.upCount() ?? 0,
    linksOf: relay?.size() ?? 3,
    problem,
  };
  return view;
}
export const useDevices = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), getView);
setInterval(() => {
  // Online dots age, and the connection light follows the relay's real state.
  const up = !!relay?.isUp();
  if (relay && up !== connected) connected = up;
  if (listeners.size) emit();
}, 10_000);

// ───── what is synced ─────
const FULL_KEYS = ['localLibrary', 'categories', 'entryCategories', 'history', 'watch', 'readPos', 'readLocal', 'watchLocal', 'mappings', 'preferredSource', 'repos', 'installed', 'disabledExts', 'extSettings', 'readerSeries'] as const;
type Full = Partial<Pick<AppState, (typeof FULL_KEYS)[number]>> & { settings?: Partial<Settings>; stamps?: Record<string, number> };
/** Settings shared with your other devices (Sub / Dub, player, reader, look…). Device-only ones stay. */
function sharedSettings(): Partial<Settings> {
  const out: any = { ...getState().settings };
  for (const k of DEVICE_SETTINGS) delete out[k];
  return out;
}
type Progress = Partial<Pick<AppState, 'watch' | 'readPos' | 'readLocal' | 'watchLocal' | 'history'>>;

/** Everything worth sharing. Extension code isn't sent: each device installs it from the repository. */
function fullPayload(): Full {
  const s = getState();
  const out: any = {};
  for (const k of FULL_KEYS) out[k] = s[k];
  out.settings = sharedSettings();
  out.stamps = s.syncStamps;
  out.installed = Object.fromEntries(Object.entries(s.installed).map(([id, e]) => [id, { ...e, script: undefined }]));
  // Passwords and tokens in extension settings stay on the device.
  out.extSettings = Object.fromEntries(
    Object.entries(s.extSettings).map(([id, v]) => [id, Object.fromEntries(Object.entries(v).filter(([k]) => !/pass|token|secret|cookie|key/i.test(k)))]),
  );
  return out;
}
const bigSig = () => {
  const s = getState();
  const all = JSON.stringify([s.localLibrary, s.categories, s.entryCategories, s.mappings, s.preferredSource, s.repos, Object.keys(s.installed).sort(), s.disabledExts, s.extSettings, s.readerSeries, sharedSettings()]);
  return all.length + ':' + hashStr(all);
};
function hashStr(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
}

function absorbProgress(p: Progress) {
  const s = getState();
  // The newest save wins for the same episode / chapter, to the second; a save made without knowing about a
  // further one (a second device opened it before your progress arrived) doesn't reset it (see progressMerge).
  const w = mergeBy(s.watch, p.watch, pickWatch);
  if (w) setState('watch', w);
  const r = mergeBy(s.readPos, p.readPos, pickRead);
  if (r) setState('readPos', r);
  const rl = mergeMax(s.readLocal, p.readLocal);
  if (rl) setState('readLocal', rl);
  const wl = mergeMax(s.watchLocal ?? {}, p.watchLocal);
  if (wl) setState('watchLocal', wl);
  if (Array.isArray(p.history) && p.history.length) {
    const map = new Map(s.history.map((h) => [h.key, h]));
    let changed = false;
    for (const h of p.history) {
      if (!h?.key || typeof h.at !== 'number') continue;
      const cur = map.get(h.key);
      const next = pickHistory(cur, h);
      if (next && JSON.stringify(next) !== JSON.stringify(cur)) ((map.set(h.key, next), (changed = true)));
    }
    if (changed) setState('history', [...map.values()].sort((a, b) => b.at - a.at).slice(0, 300));
  }
}
const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
/** Adds what another device has. Newest wins for times; nothing here is deleted by syncing. */
export async function absorbFull(f: Full) {
  const s = getState();
  absorbProgress(f);
  const set = <K extends keyof AppState>(k: K, v: AppState[K]) => {
    if (JSON.stringify(v) !== JSON.stringify(s[k])) setState(k, v);
  };
  if (f.localLibrary) {
    const lib = { ...s.localLibrary };
    const when = (e: any) => e?.changedAt ?? e?.addedAt ?? 0;
    for (const [k, v] of Object.entries(f.localLibrary)) if (v && (!lib[k] || when(v) > when(lib[k]))) lib[k] = v;
    set('localLibrary', lib);
  }
  if (f.categories) {
    const cats = [...s.categories];
    for (const c of f.categories) if (c?.id && !cats.some((x) => x.id === c.id)) cats.push(c);
    set('categories', cats);
  }
  if (f.entryCategories) {
    const ec = { ...s.entryCategories };
    for (const [k, v] of Object.entries(f.entryCategories)) ec[k] = union(ec[k], v);
    set('entryCategories', ec);
  }
  // Settings and source matches: the newest change wins (a re-matched title, Sub ⇄ Dub, a new theme…).
  const theirs = f.stamps && typeof f.stamps === 'object' ? f.stamps : {};
  const mine = s.syncStamps ?? {};
  const stamps = { ...mine };
  const newer = (k: string) => (theirs[k] ?? 0) > (mine[k] ?? 0);
  const take = <T extends Record<string, any>>(cur: T, incoming: Record<string, any> | undefined, prefix: string, skip: string[] = []) => {
    if (!incoming || typeof incoming !== 'object') return cur;
    const out: Record<string, any> = { ...cur };
    for (const [k, v] of Object.entries(incoming)) {
      if (skip.includes(k) || v === undefined) continue;
      // Something this device never had is taken as it is; something both have, only if theirs is newer.
      if (!(k in cur) || newer(prefix + k)) {
        out[k] = v;
        if (theirs[prefix + k]) stamps[prefix + k] = theirs[prefix + k];
      }
    }
    return out as T;
  };
  withoutStamps(() => {
    if (f.mappings) set('mappings', take(s.mappings, f.mappings, 'm:'));
    if (f.preferredSource) set('preferredSource', take(s.preferredSource, f.preferredSource, 'p:'));
    if (f.settings) {
      const next = { ...s.settings };
      for (const [k, v] of Object.entries(f.settings)) {
        const d = (defaultSettings as any)[k];
        if ((DEVICE_SETTINGS as string[]).includes(k) || v === undefined || (d !== undefined && typeof v !== typeof d)) continue;
        if (newer('s:' + k)) {
          (next as any)[k] = v;
          stamps['s:' + k] = theirs['s:' + k];
        }
      }
      set('settings', next);
    }
    if (f.readerSeries && typeof f.readerSeries === 'object') set('readerSeries', { ...f.readerSeries, ...s.readerSeries });
    set('syncStamps', stamps);
  });
  if (f.repos) set('repos', union(s.repos, f.repos));
  if (f.extSettings) {
    const es = { ...s.extSettings };
    for (const [id, v] of Object.entries(f.extSettings)) es[id] = { ...v, ...(es[id] ?? {}) };
    set('extSettings', es);
  }
  // Extensions this device is missing: install them from the repositories.
  const missing = Object.values(f.installed ?? {}).filter((e: any) => e?.id && !getState().installed[e.id]) as ExtMeta[];
  if (missing.length) {
    const avail = availableMap(await refreshRepos(true).catch(() => null));
    for (const m of missing) {
      const meta = avail.get(m.id);
      if (!meta) continue;
      try {
        setState('installed', await window.lumina.ext.install(meta), false);
      } catch {
        /* an extension that won't install here (an APK on PC, say) is skipped */
      }
    }
  }
}

// ───── relay link ─────
let relay: Relay | null = null;
let gKey: CryptoKey | null = null;
let topics: { all: string; inbox: (id: string) => string } | null = null;
let tick: number | undefined;
let lastSent = 0;
let lastBig = '';
let lastReadLocal = '';
let running = false;
const parts = new Map<string, { n: number; got: (string | undefined)[]; at: number }>();
const CHUNK = 40_000;

/** Sends through the relay. False if no broker took it (all down): the caller tries again later. */
async function publish(topic: string, sealed: string): Promise<boolean> {
  if (!relay) return false;
  if (sealed.length <= CHUNK) return relay.send(topic, { f: st().me, x: sealed });
  const id = randId(8);
  const n = Math.ceil(sealed.length / CHUNK);
  let ok = true;
  for (let i = 0; i < n; i++) {
    ok = relay.send(topic, { f: st().me, c: { id, n, i, d: sealed.slice(i * CHUNK, (i + 1) * CHUNK) } }) && ok;
    await new Promise((r) => setTimeout(r, 15));
  }
  return ok;
}
/** Reassembles chunked messages; returns the sealed string once complete. */
function collect(m: any): string | null {
  if (typeof m?.x === 'string') return m.x;
  const c = m?.c;
  if (!c || typeof c.id !== 'string' || typeof c.d !== 'string' || !(c.n > 0 && c.n < 2000) || !(c.i >= 0 && c.i < c.n)) return null;
  let p = parts.get(c.id);
  if (!p) parts.set(c.id, (p = { n: c.n, got: new Array(c.n), at: Date.now() }));
  p.got[c.i] = c.d;
  for (const [k, v] of parts) if (Date.now() - v.at > 120_000) parts.delete(k);
  if (p.got.some((x) => x === undefined)) return null;
  parts.delete(c.id);
  return p.got.join('');
}

async function sendGroup(o: Record<string, unknown>, to?: string): Promise<boolean> {
  // Incognito still sends (so this device shows as online and gets everything); only progress is held back (tickOnce).
  if (!gKey || !topics || !st().on) return false;
  const s = st();
  const msg = { ...o, from: s.me, name: s.name, peers: s.peers };
  const ok = await publish(to ? topics.inbox(to) : topics.all, await seal(gKey, msg));
  if (!ok) setProblem('The sync relay is unreachable right now: changes are kept and sent once it is back.');
  return ok;
}
function setProblem(p: string) {
  if (p === problem) return;
  problem = p;
  emit();
}

/** Learns names and members from any message. */
function learn(m: any) {
  const s = st();
  const peers = { ...s.peers };
  let changed = false;
  const from = typeof m.from === 'string' && /^[a-z0-9]{4,16}$/.test(m.from) ? m.from : '';
  if (from && from !== s.me) {
    const name = String(m.name || 'Device').slice(0, 30);
    const isNew = !peers[from];
    if (isNew) changed = true;
    if (peers[from]?.name !== name) changed = true;
    peers[from] = { ...peers[from], name, seen: Date.now() };
    if (isNew) toast(`${name} is now synced with this device`, 'success');
  }
  if (m.peers && typeof m.peers === 'object') {
    for (const [id, p] of Object.entries(m.peers as Record<string, DevicePeer>)) {
      if (id === s.me || !/^[a-z0-9]{4,16}$/.test(id) || peers[id] || removed.has(id)) continue;
      peers[id] = { name: String(p?.name || 'Device').slice(0, 30), seen: 0 };
      changed = true;
    }
  }
  // Seen times change every message: save them without re-rendering more than needed.
  store = { ...s, peers };
  if (changed) save(store);
  else {
    try {
      localStorage.setItem(STORE, JSON.stringify(store));
    } catch {
      /* full */
    }
  }
}
const removed = new Set<string>();
const answered = new Map<string, number>();
let lastHi = 0;

async function onGroup(raw: any) {
  try {
    await handleGroup(raw);
  } catch (e: any) {
    console.error('[devices] message failed', e);
    setProblem(`A change from another device couldn’t be applied: ${e?.message ?? e}`);
  }
}
/** What each device confirmed it received (ack-capable devices only, 0.8.8+). */
const acks = new Map<string, { up: number; big: string; bigSentAt: number }>();
const askedAt = new Map<string, number>();
async function handleGroup(raw: any) {
  if (!gKey) return;
  // Every piece of a long message shows its sender is there, even before the whole message is in (a big
  // library arrives in pieces, and a lost piece used to leave that device looking offline for a minute).
  const f = typeof raw?.f === 'string' ? raw.f : '';
  if (f && f !== st().me && st().peers[f]) {
    const p = st().peers[f];
    if (Date.now() - p.seen > 5_000) {
      const wasOff = Date.now() - p.seen >= ONLINE_MS;
      store = { ...st(), peers: { ...st().peers, [f]: { ...p, seen: Date.now() } } };
      if (wasOff) emit();
    }
  }
  const sealed = collect(raw);
  if (!sealed) return;
  const m = await unseal(gKey, sealed);
  if (!m || m.from === st().me) return;
  if (removed.has(m.from)) return;
  learn(m);
  if (!st().on) return;
  // Confirm what arrived, so the sender stops repeating it (or sends it again if this never comes).
  const confirm = (extra: Record<string, unknown>) => void sendGroup({ t: 'got', ...extra }, m.from);
  switch (m.t) {
    case 'hi': {
      // A device just started, joined or reconnected: send it everything (its own data comes with its 'full').
      const last = answered.get(m.from) ?? 0;
      if (Date.now() - last < 8_000) return;
      answered.set(m.from, Date.now());
      return void sendGroup({ t: 'full', data: fullPayload(), n: Date.now(), sig: bigSig() }, m.from);
    }
    case 'full':
      await absorbFull(m.data ?? {});
      markSynced(m.from);
      if (typeof m.n === 'number') confirm({ n: m.n, sig: m.sig });
      setProblem('');
      return;
    case 'up':
      absorbProgress(m.p ?? {});
      markSynced(m.from);
      if (typeof m.n === 'number') confirm({ n: m.n });
      setProblem('');
      return;
    case 'got': {
      const a = acks.get(m.from) ?? { up: 0, big: '', bigSentAt: 0 };
      if (typeof m.n === 'number' && m.n > a.up) a.up = m.n;
      if (typeof m.sig === 'string') a.big = m.sig;
      acks.set(m.from, a);
      return;
    }
    case 'ask': {
      // Another device opened a show or chapter: send it our latest progress for it straight away.
      const id = Number(m.m);
      if (!Number.isFinite(id) || !id) return;
      const k = `${m.from}:${id}`;
      if (Date.now() - (askedAt.get(k) ?? 0) < 3000) return;
      askedAt.set(k, Date.now());
      if (getState().settings.incognito) return;
      const p = progressFor(id);
      if (Object.keys(p).length) void sendGroup({ t: 'up', p, n: Date.now() }, m.from);
      return;
    }
    case 'move': {
      // The group merged into another one: follow it.
      if (typeof m.g === 'string' && typeof m.k === 'string' && m.g !== st().g) {
        const s = st();
        save({ ...s, g: m.g, k: m.k, peers: { ...s.peers, ...(m.newPeers ?? {}) } });
        void restart(true);
      }
      return;
    }
    case 'bye':
      if (typeof m.id === 'string') {
        if (m.id === st().me) return leaveGroup(false);
        const s = st();
        const peers = { ...s.peers };
        delete peers[m.id];
        removed.add(m.id);
        save({ ...s, peers });
      }
      return;
  }
}
function markSynced(id: string) {
  const s = st();
  if (s.peers[id]) save({ ...s, peers: { ...s.peers, [id]: { ...s.peers[id], synced: Date.now() } } });
}

let ticking: Promise<void> | null = null;
let tickAgain = false;
/** Sends what changed (or a heartbeat). Calls made while one is sending run once more afterwards. */
function tickNow(): Promise<void> {
  if (ticking) {
    tickAgain = true;
    return ticking;
  }
  ticking = tickOnce().finally(() => {
    ticking = null;
    if (tickAgain) {
      tickAgain = false;
      void tickNow();
    }
  });
  return ticking;
}
async function tickOnce() {
  if (!st().on || !gKey) return;
  const s = getState();
  const now = Date.now();
  // Changes since the last send go out, and the last minute's again (relay messages can be lost on the way;
  // merging the same change twice is harmless). Devices that confirm what they got (0.8.8+) are also sent
  // everything since their last confirmation, so a change is never dropped by a lost message.
  let since = lastSent - 60_000;
  const online = Object.entries(st().peers).filter(([, p]) => now - p.seen < ONLINE_MS);
  for (const [id] of online) {
    const a = acks.get(id);
    if (a?.up) since = Math.min(since, a.up - 5_000);
  }
  since = Math.max(since, now - 7 * 24 * 3600_000);
  const pick = <T extends { at: number }>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v && v.at > since));
  const p: Progress = {};
  // Incognito: what you watch or read now isn't shared (it isn't saved either).
  const quiet = getState().settings.incognito;
  const watch = pick(s.watch);
  const readPos = pick(s.readPos);
  const history = s.history.filter((h) => h.at > since);
  const rl = JSON.stringify([s.readLocal, s.watchLocal]);
  if (!quiet) {
    if (Object.keys(watch).length) p.watch = watch;
    if (Object.keys(readPos).length) p.readPos = readPos;
    if (history.length) p.history = history;
    if (rl !== lastReadLocal || since < lastSent - 60_000) {
      p.readLocal = s.readLocal;
      p.watchLocal = s.watchLocal;
    }
  }
  const big = bigSig();
  let ok: boolean;
  if (big !== lastBig) ok = await sendGroup({ t: 'full', data: fullPayload(), n: now, sig: big });
  else if (Object.keys(p).length) ok = await sendGroup({ t: 'up', p, n: now });
  else ok = await sendGroup({ t: 'beat' });
  // Not sent (relay down): keep everything for the next try.
  if (!ok) return;
  if (big !== lastBig) for (const [id] of online) acks.set(id, { ...(acks.get(id) ?? { up: 0, big: '' }), bigSentAt: now });
  lastBig = big;
  lastReadLocal = rl;
  lastSent = now - 1000;
  // A device that confirms messages but hasn't confirmed our current library / settings within a minute
  // (the big message was lost, or arrived in pieces that didn't all make it): send it to that device again.
  for (const [id] of online) {
    const a = acks.get(id);
    if (!a || !a.up || a.big === big || now - a.bigSentAt < 60_000) continue;
    a.bigSentAt = now;
    void sendGroup({ t: 'full', data: fullPayload(), n: now, sig: big }, id);
  }
}

/** This device's progress for one show (resume spots, pages, watched / read marks, history). */
function progressFor(mediaId: number): Progress {
  const s = getState();
  const prefix = `${mediaId}:`;
  const only = <T,>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([k]) => k.startsWith(prefix)));
  const p: Progress = {};
  const w = only(s.watch);
  const r = only(s.readPos);
  if (Object.keys(w).length) p.watch = w;
  if (Object.keys(r).length) p.readPos = r;
  if (s.watchLocal?.[mediaId]) p.watchLocal = { [mediaId]: s.watchLocal[mediaId] };
  if (s.readLocal[mediaId]) p.readLocal = { [mediaId]: s.readLocal[mediaId] };
  const h = s.history.filter((x) => x.mediaId === mediaId);
  if (h.length) p.history = h;
  return p;
}

/**
 * Asks your other devices for their latest progress in a show (opening it, or starting an episode / chapter):
 * answers arrive within a second or two, instead of at their next heartbeat.
 */
export function askDevices(mediaId: number) {
  if (!gKey || !st().on || !Object.keys(st().peers).length) return;
  void sendGroup({ t: 'ask', m: mediaId });
}

// ───── pairing ─────
let pairKey: CryptoKey | null = null;
const welcomes = new Map<string, { topic: string; msg: string }>();
async function onPairRequest(raw: any) {
  const s = st();
  if (!pairKey || !relay || !s.on) return;
  const m = await unseal(pairKey, collect(raw));
  if (!m || m.t !== 'join' || typeof m.pub !== 'string' || typeof m.reply !== 'string' || !/^[a-z0-9]{8,24}$/.test(m.reply)) return;
  const id = typeof m.me === 'string' && /^[a-z0-9]{4,16}$/.test(m.me) ? m.me : '';
  if (!id || id === s.me) return;
  // The same request comes again until our answer arrives: send the same answer again (no new keys each time).
  const cached = welcomes.get(m.reply);
  if (cached) return void publish(cached.topic, cached.msg);
  const mine = await newEcdh();
  const shared = await sharedKey(mine.privateKey, m.pub);
  const name = String(m.name || 'Device').slice(0, 30);
  removed.delete(id);
  save({ ...s, peers: { ...s.peers, [id]: { name, seen: Date.now() } } });
  const box = await seal(shared, { g: s.g, k: s.k, peers: { ...st().peers, [s.me]: { name: s.name, seen: Date.now() } } });
  const wTopic = `${await pairTopic(s.code)}/r/${m.reply}`;
  const wMsg = await seal(pairKey, { t: 'welcome', pub: await exportPub(mine.publicKey), box, from: s.me, name: s.name });
  welcomes.set(m.reply, { topic: wTopic, msg: wMsg });
  setTimeout(() => welcomes.delete(m.reply), 60_000);
  await publish(wTopic, wMsg);
  toast(`${name} added. Syncing…`, 'success');
  // Tell the rest of the group about the new device straight away.
  void sendGroup({ t: 'beat' });
}

/** This device enters another device's code and joins its group. */
export async function pairWith(input: string) {
  const code = normalizeCode(input);
  const setP = (p: DevicesView['pairing'], msg: string) => {
    pairing = p;
    pairMsg = msg;
    emit();
  };
  if (!code) return setP('error', 'That code doesn’t look right. It has 10 letters and numbers, like 7KQ4M-ZPX9H.');
  if (code === st().code) return setP('error', 'That’s this device’s own code. Enter it on the other device, or type the other device’s code here.');
  setP('working', 'Looking for your other device…');
  // The connections device sync already has open are used when they're up: no new connections to wait for.
  const reuse = relay && relay.isUp() ? relay : null;
  const tmp = reuse ?? new Relay();
  let replyTopic = '';
  try {
    if (!(await tmp.whenReady(10_000))) throw new Error('Couldn’t reach the sync relay. Check this device is online.');
    const key = await codeKey(code);
    const topic = await pairTopic(code);
    const reply = randId(16);
    const mine = await newEcdh();
    const s = st();
    replyTopic = `${topic}/r/${reply}`;
    const answer = new Promise<any>((res) => {
      tmp.listen(replyTopic, async (raw) => {
        const m = await unseal(key, collect(raw));
        if (m?.t === 'welcome') res(m);
      });
    });
    const join = await seal(key, { t: 'join', pub: await exportPub(mine.publicKey), reply, me: s.me, name: s.name });
    // The relays don't keep messages: ask again while the other device subscribes, quickly at first.
    let got: any = null;
    for (let i = 0; i < 16 && !got; i++) {
      tmp.send(topic, { f: s.me, x: join });
      got = await Promise.race([answer, new Promise((r) => setTimeout(() => r(null), i < 6 ? 800 : 2500))]);
    }
    if (!got) throw new Error('No answer. Check the code, and that Lumina is open on the other device.');
    const shared = await sharedKey(mine.privateKey, got.pub);
    const grp = await unseal(shared, got.box);
    if (!grp || typeof grp.g !== 'string' || typeof grp.k !== 'string') throw new Error('The other device’s answer couldn’t be read.');
    // Already in a group with other devices: bring them along.
    const cur = st();
    if (cur.g !== grp.g && Object.keys(cur.peers).length && gKey) {
      await sendGroup({ t: 'move', g: grp.g, k: grp.k, newPeers: grp.peers });
    }
    const peers: Record<string, DevicePeer> = { ...(cur.g === grp.g ? cur.peers : cur.peers), ...grp.peers };
    delete peers[cur.me];
    for (const id of Object.keys(peers)) removed.delete(id);
    save({ ...cur, g: grp.g, k: grp.k, peers });
    await restart(true);
    setP('done', `Linked with ${String(got.name || 'your other device')}. Everything is syncing now.`);
  } catch (e: any) {
    setP('error', e.message);
  } finally {
    if (reuse) reuse.unlisten(replyTopic);
    else tmp.close();
  }
}

// ───── settings actions ─────
export function renameThisDevice(name: string) {
  const n = name.trim().slice(0, 30);
  if (!n) return;
  save({ ...st(), name: n });
  void sendGroup({ t: 'beat' });
}
export function newPairingCode() {
  save({ ...st(), code: newCode() });
  void restart(false);
}
export function setDeviceSyncOn(on: boolean) {
  save({ ...st(), on });
  void restart(on);
}
/** Stops syncing with one device (it's told too, and the others forget it). */
export function removeDevice(id: string) {
  void sendGroup({ t: 'bye', id });
  const s = st();
  const peers = { ...s.peers };
  delete peers[id];
  removed.add(id);
  save({ ...s, peers });
}
/** This device leaves the group and starts a new one of its own. */
export function leaveGroup(tell = true) {
  if (tell) void sendGroup({ t: 'bye', id: st().me });
  const s = st();
  save({ ...s, g: randId(12), k: b64u(crypto.getRandomValues(new Uint8Array(32))), peers: {}, code: newCode() });
  void restart(false);
}
export const clearPairStatus = () => {
  pairing = '';
  pairMsg = '';
  emit();
};
/** Sends everything now (Settings "Sync now"). */
export async function syncDevicesNow(): Promise<boolean> {
  relay?.check();
  if (relay && !(await relay.whenReady(6000))) return false;
  lastBig = '';
  lastHi = Date.now();
  const ok = await sendGroup({ t: 'hi' });
  await tickNow();
  return ok;
}

// ───── lifecycle ─────
async function begin(announce: boolean, reuse: Relay | null = null) {
  const s = st();
  if (!s.on) {
    reuse?.close();
    if (relay === reuse) relay = null;
    return;
  }
  const r = reuse ?? new Relay();
  relay = r;
  // A broker came back (or connected late): whatever was sent while none were up was lost, so ask the others
  // for their data again and send ours.
  r.onUp = () => {
    if (relay !== r || !gKey) return;
    connected = true;
    setProblem('');
    emit();
    if (Date.now() - lastHi > 15_000 && Object.keys(st().peers).length) {
      lastHi = Date.now();
      void sendGroup({ t: 'hi' });
    }
    void tickNow();
  };
  gKey = await aesKey(unb64u(s.k));
  pairKey = await codeKey(s.code);
  const base = await groupBase(s.g);
  topics = { all: `${base}/a`, inbox: (id) => `${base}/i/${id}` };
  r.listen(topics.all, (m) => void onGroup(m));
  r.listen(topics.inbox(s.me), (m) => void onGroup(m));
  r.listen(await pairTopic(s.code), (m) => void onPairRequest(m));
  connected = await r.whenReady(10_000);
  emit();
  if (relay !== r) return;
  if (Object.keys(st().peers).length || announce) {
    // Ask everyone for their data, and share ours.
    lastHi = Date.now();
    await sendGroup({ t: 'hi' });
    lastBig = '';
    await tickNow();
  }
  clearInterval(tick);
  tick = window.setInterval(() => void tickNow(), TICK_MS);
  watchChanges();
}

// ───── sync as you go ─────
/** The parts of the app's state that other devices get. */
const SYNCED = ['watch', 'readPos', 'readLocal', 'watchLocal', 'history', 'settings', ...FULL_KEYS] as const;
let unwatch: (() => void) | null = null;
let soon: number | undefined;
let firstChange = 0;
/** Sends changes within a couple of seconds of them happening, instead of waiting for the next heartbeat. */
function watchChanges() {
  unwatch?.();
  let last = SYNCED.map((k) => getState()[k]);
  unwatch = subscribeState(() => {
    const now = SYNCED.map((k) => getState()[k]);
    if (now.every((v, i) => v === last[i])) return;
    last = now;
    if (!gKey || !st().on) return;
    if (!firstChange) firstChange = Date.now();
    clearTimeout(soon);
    // Wait for a quiet moment (progress saves come in bursts), but never longer than 2 s after the first change.
    const wait = Math.max(0, Math.min(600, firstChange + 2000 - Date.now()));
    soon = window.setTimeout(() => {
      firstChange = 0;
      void tickNow();
    }, wait);
  });
}
function stop(keepRelay = false) {
  clearInterval(tick);
  tick = undefined;
  unwatch?.();
  unwatch = null;
  clearTimeout(soon);
  if (keepRelay) relay?.unlistenAll();
  else relay?.close();
  if (!keepRelay) relay = null;
  gKey = null;
  pairKey = null;
  topics = null;
  connected = false;
  emit();
}
async function restart(announce: boolean) {
  if (!running) return;
  // Same connections, new topics: after linking, the first sync goes out at once instead of after reconnecting.
  const keep = relay;
  stop(true);
  await begin(announce, keep);
}

/** Starts device sync (at app start). Also syncs when the app goes to the background and comes back. */
export function startDevices(): () => void {
  running = true;
  void begin(false);
  const onVis = () => {
    if (document.visibilityState === 'hidden') void tickNow();
    else if (relay) {
      // Back in front (a phone waking up, say): reconnect if the link died meanwhile, then catch up.
      relay.check();
      if (Date.now() - lastHi > 30_000) {
        lastHi = Date.now();
        void relay.whenReady(8000).then(() => sendGroup({ t: 'hi' }));
      }
      void tickNow();
    }
  };
  // Network back after a drop: reconnect at once and catch up.
  const onOnline = () => {
    if (!relay) return;
    relay.check();
    void relay.whenReady(8000).then(() => {
      void sendGroup({ t: 'hi' });
      void tickNow();
    });
  };
  // Closing the app: send the last changes.
  const onLeave = () => void tickNow();
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('online', onOnline);
  window.addEventListener('pagehide', onLeave);
  return () => {
    running = false;
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('pagehide', onLeave);
    stop();
  };
}
