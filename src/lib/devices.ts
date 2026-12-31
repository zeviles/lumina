// Your devices, kept in sync with each other. No account.
//
// Every device has its own short pairing code. Typing one device's code on a new device adds the new one to the
// whole group: every device you've linked before learns about it, and they all swap library, history and
// progress. While devices are open they send what changed every 30 seconds; a device that was off asks the
// others for everything when it starts.
//
// Messages travel through public MQTT relays (see relay.ts), which works on any network, even when two devices
// can't reach each other directly (phone data, strict routers). The relays only pass along scrambled bytes:
// everything is compressed, then encrypted with AES-GCM using the group key, which never leaves your devices,
// and topic names are hashes.
//
// Only one device needs to be on: each device leaves its latest snapshot (library, progress, settings) on the
// relays, sealed with the same group key, replacing its previous one. A device that comes online later finds it
// there and catches up by itself. Public relays may drop what they keep at any time, so a snapshot is left on all
// of them and renewed, and live messages still carry every change.
//
// Pairing: the code (10 characters, 50 bits) is stretched with PBKDF2 and used only to introduce the two
// devices. The group key itself is sent under an ECDH key agreement, so even someone who recorded the pairing
// and later guessed the code could not read it.
import { useSyncExternalStore } from 'react';
import { asFlags, DEVICE_SETTINGS, defaultSettings, flatExtSettings, getState, isSecretSetting, setState, subscribeState, withoutStamps, type AppState, type Settings } from '../state';
import type { ExtMeta } from '../types';
import { Relay, wrap } from './relay';
import { availableMap, refreshRepos } from './repos';
import { beforeClose } from './closing';
import { acceptLogin, queueFinishedElsewhere } from './anilist';
import { getParty } from './party';
import { toast } from './toast';
import { pickDay } from './diary';
import { mergeBy, mergeMax, pickHistory, pickRead, pickWatch } from './progressMerge';

const STORE = 'lumina.devices.v1';
/** Heartbeat: devices say they're here this often, even with nothing new. */
const TICK_MS = 15_000;
/**
 * Seen within this long counts as online: four heartbeats, so a lost message or two (or a timer the system
 * delayed while the app was in the background) doesn't show a device that is on as offline.
 */
const ONLINE_MS = 90_000;
/** In the tray, minimised or locked: a sign of life this often is enough. Changes still go out and come in at once. */
const REST_TICK_MS = 5 * 60_000;
const REST_BATTERY_MS = 10 * 60_000;
/** Devices whose last sign of life said they are resting: they count as online for longer. */
const restful = new Set<string>();
const isOnline = (id: string, p: { seen: number }, now = Date.now()) => now - p.seen < (restful.has(id) ? REST_BATTERY_MS + 120_000 : ONLINE_MS);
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
  /** Devices that were removed or left: their ids never come back (a device that joins again gets a new one). */
  gone?: string[];
  /** A one-day invite token other devices can use while this one is off. */
  invite?: { token: string; exp: number };
  /** When the link itself (group, devices, name, on or off) last changed: tells which of the two copies is newer. */
  at?: number;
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
function newCode(n = 10) {
  return Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => CODE_ABC[b & 31]).join('');
}
/** Accepts typing slips: lower case, spaces, dashes, O for 0, I/L for 1. */
export function normalizeCode(input: string): string | null {
  const c = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');
  return /^(?:[0-9A-HJKMNP-TV-Z]{10}){1,2}$/.test(c) ? c : null;
}
export const formatCode = (c: string) => c.match(/.{1,5}/g)!.join('-');
const inviteTopic = async (token: string) => `lumina/p3/${(await hex('lumina-invite:' + token)).slice(0, 32)}`;
const pairTopic = async (code: string) => `lumina/p2/${(await hex('lumina-pair:' + code)).slice(0, 32)}`;
const groupBase = async (g: string) => `lumina/d2/${(await hex('lumina-devices:' + g)).slice(0, 32)}`;

// ───── storage ─────
const defaultName = () => (window.lumina.platform === 'android' ? (Math.min(screen.width, screen.height) >= 600 ? 'Tablet' : 'Phone') : 'PC');
const whole = (s: any): s is DevStore => !!s && typeof s.g === 'string' && typeof s.k === 'string' && typeof s.me === 'string' && typeof s.code === 'string';
/**
 * The pairing code, the linked devices and their key also live in the app's own data file: the browser storage they
 * are read from can be lost (a crash, a full disk), and this device would come back as a new one with another code.
 * It is also written late: an app killed soon after linking (Android does that) comes back with the state from before,
 * so the newer of the two counts.
 */
const COPY = 'deviceLink';
let copied = '';
const linkSig = (s: DevStore) => JSON.stringify([s.g, s.k, s.me, s.name, s.code, s.on, Object.keys(s.peers ?? {}), s.gone]);
function keepCopy(s: DevStore) {
  const sig = linkSig(s);
  if (sig === copied) return;
  copied = sig;
  void Promise.resolve(window.lumina.store.set(COPY, s)).catch(() => (copied = ''));
}
/** Before anything asks for this device's code (main.tsx): brings it back from the copy if it was lost. */
export async function recoverDevices() {
  try {
    let s: unknown = null;
    try {
      s = JSON.parse(localStorage.getItem(STORE) || 'null');
    } catch {
      /* damaged: the copy */
    }
    const copy = (await window.lumina.store.getAll())[COPY];
    if (whole(copy) && (!whole(s) || (copy.at ?? 0) > (s.at ?? 0))) {
      localStorage.setItem(STORE, JSON.stringify(copy));
      s = copy;
    }
    if (!whole(s)) return;
    keepCopy(s as DevStore);
  } catch {
    /* starts as it can */
  }
}
function load(): DevStore {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || 'null');
    if (whole(s)) return { ...s, peers: s.peers ?? {}, on: s.on ?? true };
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
  return store!;
}
let store: DevStore | null = null;
const st = () => (store ??= load());
function save(s: DevStore) {
  if (!store || linkSig(store) !== linkSig(s)) s = { ...s, at: Date.now() };
  store = s;
  try {
    localStorage.setItem(STORE, JSON.stringify(s));
  } catch {
    /* storage full */
  }
  keepCopy(s);
  emit();
}

// ───── status for Settings ─────
export interface DevicesView {
  me: string;
  name: string;
  code: string;
  invite?: { token: string; exp: number };
  /** When this device last left its snapshot on the relays (0 = not yet). */
  kept: number;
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
  /** Linked devices that would like to use this device's AniList login. */
  loginAsks: { id: string; name: string }[];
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
    invite: s.invite && s.invite.exp > now ? s.invite : undefined,
    kept: snapState().at,
    on: s.on,
    peers: Object.entries(s.peers)
      .map(([id, p]) => ({ id, name: p.name, online: isOnline(id, p, now), seen: p.seen, synced: p.synced }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
    pairing,
    pairMsg,
    connected,
    links: relay?.upCount() ?? 0,
    linksOf: relay?.size() ?? 3,
    problem,
    loginAsks: [...loginAsks].map(([id, a]) => ({ id, name: a.name })),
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
const FULL_KEYS = ['localLibrary', 'categories', 'entryCategories', 'history', 'diary', 'watch', 'readPos', 'readLocal', 'watchLocal', 'mappings', 'preferredSource', 'manualSource', 'repos', 'installed', 'disabledExts', 'extSettings', 'readerSeries'] as const;
type Full = Partial<Pick<AppState, (typeof FULL_KEYS)[number]>> & { settings?: Partial<Settings>; stamps?: Record<string, number> };
/** Settings shared with your other devices (Sub / Dub, player, reader, look…). Device-only ones stay. */
function sharedSettings(): Partial<Settings> {
  const out: any = { ...getState().settings };
  for (const k of DEVICE_SETTINGS) delete out[k];
  return out;
}
type Progress = Partial<Pick<AppState, 'watch' | 'readPos' | 'readLocal' | 'watchLocal' | 'history' | 'diary'>>;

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
    Object.entries(s.extSettings).map(([id, v]) => [id, Object.fromEntries(Object.entries(v).filter(([k]) => !isSecretSetting(k)))]),
  );
  return out;
}
/** Only the switches and choices (small enough for one message), for devices that are on right now. */
const SWITCH_KEYS = ['settings', 'manualSource', 'disabledExts', 'extSettings', 'readerSeries'] as const;
function switchPayload(): Full {
  const { settings, manualSource, disabledExts, extSettings, readerSeries, stamps } = fullPayload();
  const only = Object.fromEntries(Object.entries(stamps ?? {}).filter(([k]) => /^[sardx]:/.test(k)));
  return { settings, manualSource, disabledExts, extSettings, readerSeries, stamps: only };
}
let bigOf: unknown[] = [];
let bigNow = '';
/** Everything but progress, as one short value. Asked for every few seconds: worked out only when something changed. */
const bigSig = () => {
  const s = getState();
  const of = [s.localLibrary, s.categories, s.entryCategories, s.mappings, s.preferredSource, s.manualSource, s.repos, s.installed, s.disabledExts, s.extSettings, s.readerSeries, s.settings, s.syncStamps];
  if (of.every((x, i) => x === bigOf[i])) return bigNow;
  bigOf = of;
  const removed = Object.entries(s.syncStamps).filter(([k]) => k[0] === '-');
  const all = JSON.stringify([s.localLibrary, s.categories, s.entryCategories, s.mappings, s.preferredSource, s.manualSource, s.repos, Object.keys(s.installed).sort(), s.disabledExts, s.extSettings, s.readerSeries, sharedSettings(), removed]);
  return (bigNow = all.length + ':' + hashStr(all));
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
  const d = mergeBy(s.diary ?? {}, p.diary, pickDay);
  if (d) setState('diary', d);
  const rl = mergeMax(s.readLocal, p.readLocal);
  if (rl) setState('readLocal', rl);
  const wl = mergeMax(s.watchLocal ?? {}, p.watchLocal);
  if (wl) setState('watchLocal', wl);
  // Finished on another device, maybe while it was offline or without a login: AniList hears about it from here.
  const recent = Date.now() - 14 * 24 * 3600_000;
  const risen = (was: Record<string, number>, now: Record<string, number> | null, spots: Record<string, { at: number }>, sep: string) =>
    Object.entries(now ?? {}).flatMap(([id, n]) => {
      if (!(n > (was[id] ?? 0))) return [];
      const at = Math.max(0, ...Object.entries(spots).filter(([k]) => k.startsWith(`${id}:${sep}`) && Math.floor(Number(k.slice(id.length + 1 + sep.length))) === n).map(([, v]) => v.at));
      return at > recent ? [{ mediaId: Number(id), number: n, at }] : [];
    });
  queueFinishedElsewhere([
    ...risen(s.watchLocal ?? {}, wl, getState().watch, ''),
    ...(s.settings.readerSync ? risen(s.readLocal, rl, getState().readPos, 'c') : []),
  ]);
  if (Array.isArray(p.history) && p.history.length) {
    const map = new Map(s.history.map((h) => [h.key, h]));
    let changed = false;
    for (const h of p.history) {
      if (!h?.key || typeof h.at !== 'number' || h.at <= (s.syncStamps['-h:' + h.key] ?? 0)) continue;
      const cur = map.get(h.key);
      const next = pickHistory(cur, h);
      if (next && JSON.stringify(next) !== JSON.stringify(cur)) ((map.set(h.key, next), (changed = true)));
    }
    if (changed) setState('history', [...map.values()].sort((a, b) => b.at - a.at).slice(0, 300));
  }
}
const union = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];
/**
 * Takes in what another device has. The newest change wins, and removing something by hand is a change too: it goes
 * on your other devices as well. (Until 1.0.20 whatever you removed came back from them.) Extensions and repositories
 * are only ever added, but one you removed here isn't put back.
 */
export async function absorbFull(f: Full) {
  const s = getState();
  absorbProgress(f);
  const theirs = f.stamps && typeof f.stamps === 'object' ? f.stamps : {};
  const mine = s.syncStamps ?? {};
  const stamps = { ...mine };
  const newer = (k: string) => (theirs[k] ?? 0) > (mine[k] ?? 0);
  /** When it was last removed by hand, on either device. */
  const removed = (k: string) => Math.max(theirs['-' + k] ?? 0, mine['-' + k] ?? 0);
  for (const [k, at] of Object.entries(theirs)) if (/^-[lhcoi]:/.test(k) && typeof at === 'number' && newer(k)) stamps[k] = at;
  /** Added by hand again after it was removed. */
  const back = (k: string) => {
    const at = Math.max(theirs[k] ?? 0, mine[k] ?? 0);
    if (at > (stamps[k] ?? 0)) stamps[k] = at;
    return !removed(k) || at > removed(k);
  };
  const set = <K extends keyof AppState>(k: K, v: AppState[K]) => {
    if (JSON.stringify(v) !== JSON.stringify(getState()[k])) withoutStamps(() => setState(k, v));
  };
  if (f.localLibrary) {
    const lib = { ...s.localLibrary };
    const when = (e: any) => e?.changedAt ?? e?.addedAt ?? 0;
    for (const [k, v] of Object.entries(f.localLibrary)) if (v && (!lib[k] || when(v) > when(lib[k]))) lib[k] = v;
    for (const k of Object.keys(lib)) if (removed('l:' + k) >= Math.max(1, when(lib[k]))) delete lib[k];
    set('localLibrary', lib);
  }
  set('history', getState().history.filter((h) => !(removed('h:' + h.key) >= h.at)));
  if (f.categories) {
    const cats = s.categories.map((c) => {
      const other = newer('c:' + c.id) && f.categories!.find((x) => x?.id === c.id);
      if (!other) return c;
      stamps['c:' + c.id] = theirs['c:' + c.id];
      return other;
    });
    for (const c of f.categories) if (c?.id && !cats.some((x) => x.id === c.id)) cats.push(c);
    set('categories', cats.filter((c) => !removed('c:' + c.id)));
  }
  if (f.entryCategories) {
    const ec = { ...s.entryCategories };
    for (const k of new Set([...Object.keys(ec), ...Object.keys(f.entryCategories)])) {
      const a = mine['e:' + k];
      const b = theirs['e:' + k];
      // Changed since 1.0.21 on one of them: the newest choice. Before that there were no times: both.
      const list = a || b ? ((b ?? 0) > (a ?? 0) ? f.entryCategories[k] : ec[k]) : union(ec[k], f.entryCategories[k]);
      const left = list?.filter((id) => !removed('c:' + id));
      if (left?.length) ec[k] = left;
      else delete ec[k];
      if ((b ?? 0) > (a ?? 0)) stamps['e:' + k] = b;
    }
    set('entryCategories', ec);
  }
  // Settings and source matches: the newest change wins (a re-matched title, Sub ⇄ Dub, a new theme…).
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
    // Auto / Manual per title, reading modes, extensions turned off and their settings: the newest change wins,
    // and so does undoing one (a key that is gone on the other device).
    const follow = <T,>(cur: Record<string, T>, incoming: Record<string, T> | undefined, prefix: string) => {
      if (!incoming || typeof incoming !== 'object') return cur;
      const out: Record<string, T> = { ...cur };
      for (const [k, v] of Object.entries(incoming)) if (!(k in cur) && !mine[prefix + k] && v !== undefined) out[k] = v;
      for (const [sk, at] of Object.entries(theirs)) {
        if (!sk.startsWith(prefix) || !newer(sk)) continue;
        const k = sk.slice(prefix.length);
        if (incoming[k] !== undefined) out[k] = incoming[k];
        else delete out[k];
        stamps[sk] = at;
      }
      return out;
    };
    if (f.manualSource) set('manualSource', follow(s.manualSource, f.manualSource, 'a:'));
    if (f.readerSeries) set('readerSeries', follow(s.readerSeries, f.readerSeries, 'r:'));
    if (Array.isArray(f.disabledExts)) set('disabledExts', Object.keys(follow(asFlags(s.disabledExts), asFlags(f.disabledExts), 'd:')));
    if (f.extSettings && typeof f.extSettings === 'object') {
      const flat = follow(flatExtSettings(s.extSettings), flatExtSettings(f.extSettings), 'x:');
      // Passwords and tokens stay as they are here.
      const es: AppState['extSettings'] = {};
      for (const [id, v] of Object.entries(s.extSettings)) es[id] = Object.fromEntries(Object.entries(v).filter(([k]) => isSecretSetting(k)));
      for (const [k, v] of Object.entries(flat)) {
        const cut = k.indexOf('\n');
        (es[k.slice(0, cut)] ??= {})[k.slice(cut + 1)] = v;
      }
      set('extSettings', es);
    }
    if (f.settings) {
      const next = { ...s.settings };
      // 18+ turned on elsewhere doesn't get around a PIN set here: that device has to know the same PIN.
      const pinOk = !s.settings.pinHash || f.settings.pinHash === s.settings.pinHash || newer('s:pinHash');
      for (const [k, v] of Object.entries(f.settings)) {
        const d = (defaultSettings as any)[k];
        if ((DEVICE_SETTINGS as string[]).includes(k) || v === undefined || (d !== undefined && typeof v !== typeof d)) continue;
        if (k === 'showAdult' && v && !pinOk) continue;
        if (newer('s:' + k)) {
          (next as any)[k] = v;
          stamps['s:' + k] = theirs['s:' + k];
        }
      }
      set('settings', next);
    }
    if (f.repos) set('repos', union(s.repos, f.repos.filter((r) => back('o:' + r))));
    for (const id of Object.keys(f.installed ?? {})) back('i:' + id);
    set('syncStamps', stamps);
  });
  // Extensions this device is missing: install them from the repositories.
  const missing = Object.values(f.installed ?? {}).filter((e: any) => e?.id && !getState().installed[e.id] && back('i:' + e.id)) as ExtMeta[];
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
let topics: { all: string; roster: string; inbox: (id: string) => string; now: (id: string) => string; snap: (id: string, i: number) => string } | null = null;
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
  // (r: this one is resting and only says something every few minutes.)
  const msg = { ...o, ...(resting && { r: 1 }), from: s.me, name: s.name, peers: s.peers };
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
      if (id === s.me || !/^[a-z0-9]{4,16}$/.test(id) || peers[id] || isGone(id)) continue;
      peers[id] = { name: String(p?.name || 'Device').slice(0, 30), seen: 0 };
      changed = true;
    }
  }
  // Seen times change every message: save them without re-rendering more than needed.
  store = { ...s, peers };
  if (changed) {
    save(store);
    watchSnapshots();
    void pushRoster();
  }
  else {
    try {
      localStorage.setItem(STORE, JSON.stringify(store));
    } catch {
      /* full */
    }
  }
}
const isGone = (id: string) => !!st().gone?.includes(id);
const withGone = (s: DevStore, id: string) => ({ ...s, gone: [...new Set([...(s.gone ?? []), id])].slice(-60) });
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
      const wasOff = !isOnline(f, p);
      store = { ...st(), peers: { ...st().peers, [f]: { ...p, seen: Date.now() } } };
      if (wasOff) emit();
    }
  }
  const sealed = collect(raw);
  if (!sealed) return;
  const m = await unseal(gKey, sealed);
  if (!m || m.from === st().me) return;
  if (m.r) restful.add(m.from);
  else restful.delete(m.from);
  if (isGone(m.from)) return;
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
    case 'set': {
      // A switch was flipped on another device: follow at once.
      await absorbFull(m.data ?? {});
      markSynced(m.from);
      setProblem('');
      return;
    }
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
    case 'ani?':
      return void onLoginAsked(m);
    case 'ani!':
      return void onLoginShared(m);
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
        save({ ...withGone(s, m.id), peers });
      }
      return;
  }
}
function markSynced(id: string, at = Date.now()) {
  const s = st();
  if (s.peers[id]) save({ ...s, peers: { ...s.peers, [id]: { ...s.peers[id], synced: Math.max(at, s.peers[id].synced ?? 0) } } });
}

// ───── AniList login ─────
// A linked device that isn't logged in asks the others that are on. The first time, the device with the login asks
// you; after a yes it answers that device by itself. The login only travels in a live message, sealed for the one
// device that asked (its own one-time key, inside the group's encryption). It is never part of what the relays keep.
const SHARE_KEY = 'lumina.aniShare.v1';
const OUT_KEY = 'lumina.aniLoggedOut';
const shareChoices = (): Record<string, boolean> => {
  try {
    return JSON.parse(localStorage.getItem(SHARE_KEY) ?? '{}');
  } catch {
    return {};
  }
};
const loginAsks = new Map<string, { name: string; pub: string }>();
let myAsk: { key: CryptoKeyPair; pub: string } | null = null;
let nextLoginAsk = 0;

/** You logged out here on purpose: no login is fetched from another device until you ask for one. */
export const stayLoggedOut = (on: boolean) => (on ? localStorage.setItem(OUT_KEY, '1') : localStorage.removeItem(OUT_KEY));

/** Asks your other devices for their AniList login. `manual`: you pressed the button, so they ask again after a no. */
export async function askForLogin(manual = false): Promise<boolean> {
  if (manual) stayLoggedOut(false);
  else if (Date.now() < nextLoginAsk || localStorage.getItem(OUT_KEY)) return false;
  if (getState().auth || !gKey || !st().on || !Object.keys(st().peers).length) return false;
  nextLoginAsk = Date.now() + 60_000;
  if (!myAsk) {
    const key = await newEcdh();
    myAsk = { key, pub: await exportPub(key.publicKey) };
  }
  return sendGroup({ t: 'ani?', pub: myAsk.pub, manual });
}

function onLoginAsked(m: any) {
  if (!getState().auth || typeof m.pub !== 'string' || !st().peers[m.from]) return;
  const choice = shareChoices()[m.from];
  if (choice) return sendLogin(m.from, m.pub);
  if (choice === false && !m.manual) return;
  const known = loginAsks.has(m.from);
  const name = String(m.name || 'Device').slice(0, 30);
  loginAsks.set(m.from, { name, pub: m.pub });
  emit();
  if (!known || m.manual) toast(`Log ${name} in to AniList as ${getState().auth!.user.name} too?`, 'alert', { label: 'Share login', run: () => answerLoginAsk(m.from, true) });
}

/** Your answer to a device that asked. It is remembered for that device. */
export function answerLoginAsk(id: string, yes: boolean) {
  const ask = loginAsks.get(id);
  loginAsks.delete(id);
  localStorage.setItem(SHARE_KEY, JSON.stringify({ ...shareChoices(), [id]: yes }));
  emit();
  if (yes && ask) void sendLogin(id, ask.pub).then((ok) => ok && toast(`AniList login sent to ${ask.name}`, 'success'));
}

async function sendLogin(to: string, pub: string): Promise<boolean> {
  const auth = getState().auth;
  if (!auth) return false;
  try {
    const mine = await newEcdh();
    const box = await seal(await sharedKey(mine.privateKey, pub), { token: auth.token });
    return await sendGroup({ t: 'ani!', for: pub, pub: await exportPub(mine.publicKey), box }, to);
  } catch (e) {
    console.warn('[devices] login not sent', e);
    return false;
  }
}

let accepting = false;
async function onLoginShared(m: any) {
  // Only the answer to this device's own question.
  if (accepting || !myAsk || m.for !== myAsk.pub || typeof m.pub !== 'string' || getState().auth) return;
  accepting = true;
  try {
    const got = await unseal(await sharedKey(myAsk.key.privateKey, m.pub), m.box);
    if (typeof got?.token !== 'string' || getState().auth) return;
    const user = await acceptLogin(got.token);
    myAsk = null;
    toast(`Logged in to AniList as ${user.name} (from ${String(m.name || 'your other device').slice(0, 30)})`, 'success');
  } catch (e) {
    // A login AniList no longer takes: asking again every minute wouldn't change that.
    console.warn('[devices] shared login not used', e);
    nextLoginAsk = Date.now() + 15 * 60_000;
  } finally {
    accepting = false;
  }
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
  if (!Object.keys(st().peers).length) {
    // Nobody to tell. The connection was for pairing: closed a while after that page was.
    if (!needed()) stop();
    return;
  }
  const s = getState();
  const now = Date.now();
  // Changes since the last send go out, and the last minute's again (relay messages can be lost on the way;
  // merging the same change twice is harmless). Devices that confirm what they got (0.8.8+) are also sent
  // everything since their last confirmation, so a change is never dropped by a lost message.
  let since = lastSent - 60_000;
  const online = Object.entries(st().peers).filter(([id, p]) => isOnline(id, p, now));
  if (!s.auth && online.length) void askForLogin();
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
  const diary = pick(s.diary ?? {});
  const rl = JSON.stringify([s.readLocal, s.watchLocal]);
  if (!quiet) {
    if (Object.keys(watch).length) p.watch = watch;
    if (Object.keys(readPos).length) p.readPos = readPos;
    if (history.length) p.history = history;
    if (Object.keys(diary).length) p.diary = diary;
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
  save({ ...st(), peers: { ...st().peers, [id]: { name, seen: Date.now() } }, gone: st().gone?.filter((x) => x !== id) });
  watchSnapshots();
  void pushRoster();
  void pushSnapshot();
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
  if (!code) return setP('error', 'That code doesn’t look right. It has 10 letters and numbers (20 for an invite), like 7KQ4M-ZPX9H.');
  if (code.length === 20) return joinByInvite(code, setP);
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
    // This request isn't kept by the relays: ask again while the other device subscribes, quickly at first.
    let got: any = null;
    for (let i = 0; i < 16 && !got; i++) {
      tmp.send(topic, { f: s.me, x: join });
      got = await Promise.race([answer, new Promise((r) => setTimeout(() => r(null), i < 6 ? 800 : 2500))]);
    }
    if (!got) throw new Error('No answer. Check the code, and that Settings → Account is open on the other device. If it can’t be open now, make an invite there next time: that works while it’s off.');
    const shared = await sharedKey(mine.privateKey, got.pub);
    const grp = await unseal(shared, got.box);
    if (!grp || typeof grp.g !== 'string' || typeof grp.k !== 'string') throw new Error('The other device’s answer couldn’t be read.');
    await joinGroup(grp);
    setP('done', `Linked with ${String(got.name || 'your other device')}. Everything is syncing now.`);
  } catch (e: any) {
    setP('error', e.message);
  } finally {
    if (reuse) reuse.unlisten(replyTopic);
    else tmp.close();
  }
}

/** Moves this device (and the ones already linked with it) into another group. */
async function joinGroup(grp: { g: string; k: string; peers?: Record<string, DevicePeer>; gone?: string[] }) {
  const cur = st();
  // Already in a group with other devices: bring them along.
  if (cur.g !== grp.g && Object.keys(cur.peers).length && gKey) await sendGroup({ t: 'move', g: grp.g, k: grp.k, newPeers: grp.peers });
  if (cur.g !== grp.g) dropSnapshot();
  const peers: Record<string, DevicePeer> = { ...cur.peers, ...grp.peers };
  delete peers[cur.me];
  // An id the group removed earlier stays removed: this device joins as a new one.
  const me = grp.gone?.includes(cur.me) ? randId(10) : cur.me;
  save({ ...cur, me, g: grp.g, k: grp.k, peers, gone: grp.gone ?? [], invite: undefined });
  await restart(true);
  await pushRoster();
  await pushSnapshot(true);
}

const INVITE_MS = 24 * 3600_000;
/**
 * A token that works for a day even while this device is off: the sealed way in waits on the relays. It is long
 * (20 characters, 100 bits), because unlike a pairing code it has to stand up to someone who copied what the relay
 * keeps.
 */
export async function createInvite(): Promise<string> {
  // Without linked devices there is no connection yet (see `needed`), or it's only just being made.
  pairUntil = Math.max(pairUntil, Date.now() + 10 * 60_000);
  if (running && !relay && st().on) await begin(false);
  for (let i = 0; relay && !gKey && i < 50; i++) await new Promise((r) => setTimeout(r, 100));
  if (!relay || !gKey || !(await relay.whenReady(8000, 4))) throw new Error('Couldn’t reach the sync relay. Check this device is online.');
  const old = st().invite;
  if (old) relay.clear(await inviteTopic(old.token));
  const token = newCode(20);
  const s = st();
  const exp = Date.now() + INVITE_MS;
  const sealed = await seal(await codeKey(token), { t: 'invite', exp, g: s.g, k: s.k, gone: s.gone, peers: { ...s.peers, [s.me]: { name: s.name, seen: Date.now() - ONLINE_MS } }, name: s.name });
  const topic = await inviteTopic(token);
  const text = wrap({ f: s.me, x: sealed });
  relay.keep(topic, text);
  // It has to be there after this device is turned off.
  if (!(await relay.isKept(topic, text, 15_000))) {
    relay.clear(topic);
    throw new Error('The relays that hold invites are unreachable right now. Try again in a moment.');
  }
  save({ ...st(), invite: { token, exp } });
  await pushSnapshot(true);
  return token;
}
export async function cancelInvite() {
  const inv = st().invite;
  if (inv) relay?.clear(await inviteTopic(inv.token));
  save({ ...st(), invite: undefined });
}
async function joinByInvite(token: string, setP: (p: DevicesView['pairing'], msg: string) => void) {
  if (token === st().invite?.token) return setP('error', 'That’s this device’s own invite. Type it on the other device.');
  setP('working', 'Looking for the invite…');
  const own = relay && relay.isUp() ? relay : null;
  const r = own ?? new Relay();
  let topic = '';
  try {
    if (!(await r.whenReady(10_000))) throw new Error('Couldn’t reach the sync relay. Check this device is online.');
    const key = await codeKey(token);
    topic = await inviteTopic(token);
    const inv = await new Promise<any>((res) => {
      setTimeout(() => res(null), 12_000);
      r.listen(topic, (raw) => void unseal(key, collect(raw)).then((m) => m?.t === 'invite' && res(m)));
    });
    if (!inv) throw new Error('No invite found for that code. Check it, or make a new one on the other device.');
    if (!(inv.exp > Date.now())) throw new Error('That invite has run out. Make a new one on the other device.');
    if (typeof inv.g !== 'string' || typeof inv.k !== 'string') throw new Error('That invite couldn’t be read.');
    await joinGroup(inv);
    setP('done', `Linked with ${String(inv.name || 'your other device')}. Its library and progress are coming in, even if it’s off.`);
  } catch (e: any) {
    setP('error', e.message);
  } finally {
    if (own) own.unlisten(topic);
    else r.close();
  }
}

// ───── snapshots (one device on is enough) ─────
const SNAP_KEY = 'lumina.snapshot.v1';
/** What this device last left on the relays, and the newest snapshot already taken in from each other device. */
interface SnapState {
  g: string;
  sig: string;
  at: number;
  n: number;
  seen: Record<string, number>;
  /** The id of its last piece, to ask the relays whether they still have it. */
  last?: string;
}
let snap: SnapState | null = null;
function snapState(): SnapState {
  if (!snap) {
    try {
      snap = JSON.parse(localStorage.getItem(SNAP_KEY) ?? 'null');
    } catch {
      /* start over */
    }
  }
  if (!snap || snap.g !== st().g || !snap.seen) snap = { g: st().g, sig: '', at: 0, n: 0, seen: {} };
  return snap;
}
function saveSnap(p: Partial<SnapState>) {
  snap = { ...snapState(), ...p };
  try {
    localStorage.setItem(SNAP_KEY, JSON.stringify(snap));
  } catch {
    /* sent again next time */
  }
}
/** Public relays may forget: an unchanged snapshot is left again after this long. */
const SNAP_RENEW_MS = 6 * 3600_000;
/** The last one wasn't kept by any relay: when to try again. */
let snapRetry: number | undefined;
let pushing: Promise<void> | null = null;
let pushNext: Promise<void> | null = null;
/** Leaves this device's latest library, progress and settings on the relays, sealed. Replaces its last one. */
function pushSnapshot(force = false): Promise<void> {
  // One is on its way: whatever changed since goes right after it.
  if (pushing)
    return (pushNext ??= pushing.then(() => {
      pushNext = null;
      return pushSnapshot(force);
    }));
  return (pushing = pushOnce(force)
    .catch((e) => console.error('[devices] snapshot not sent', e))
    .finally(() => (pushing = null)));
}
async function pushOnce(force: boolean) {
  const s = st();
  if (!gKey || !topics || !s.on || (!Object.keys(s.peers).length && !((s.invite?.exp ?? 0) > Date.now()))) return;
  const data = fullPayload();
  const text = JSON.stringify(data);
  const sig = text.length + ':' + hashStr(text);
  const cur = snapState();
  const has = { big: bigSig(), rl: getState().readLocal, wl: getState().watchLocal };
  if (!force && sig === cur.sig && Date.now() - cur.at < SNAP_RENEW_MS) return void (inSnap = has);
  const at = Date.now();
  const sealed = await seal(gKey, { t: 'snap', at, from: s.me, name: s.name, peers: s.peers, data });
  const id = randId(8);
  const n = Math.ceil(sealed.length / CHUNK);
  if (n > 200 || !topics) return;
  const out = Array.from({ length: n }, (_, i) => ({ topic: topics!.snap(s.me, i), text: wrap({ f: s.me, c: { id, n, i, d: sealed.slice(i * CHUNK, (i + 1) * CHUNK) } }) }));
  // Android finishes the job on its own if the screen locks before it's through.
  handToSystem(out);
  const r = relay;
  if (!r) return;
  // Relays that aren't connected yet get it as soon as they are.
  for (const m of out) r.keep(m.topic, m.text);
  for (let i = n; i < cur.n; i++) r.clear(topics.snap(s.me, i));
  // Until a relay is known to hold it, it doesn't count as left: the next start (or a minute from now) tries again.
  saveSnap({ sig: '', n: Math.max(n, cur.n) });
  const last = out[out.length - 1];
  clearTimeout(snapRetry);
  if (!(await r.isKept(last.topic, last.text))) {
    if (relay === r) snapRetry = window.setTimeout(() => void pushSnapshot(), 60_000);
    return;
  }
  if (st().g !== s.g || relay !== r) return;
  saveSnap({ sig, at, n, last: JSON.parse(last.text).i });
  inSnap = has;
  snapChecked = at;
  emit();
}
/** How often to look whether a relay still holds the last snapshot. */
const SNAP_CHECK_MS = 30 * 60_000;
let snapChecked = 0;
/** Relays forget without a word (a restart is enough): then it's left again now, not at the next renewal hours later. */
async function checkSnapshot() {
  const r = relay;
  const cur = snapState();
  if (!r || !topics || !st().on || pushing || !cur.sig || !cur.last || Date.now() - snapChecked < SNAP_CHECK_MS) return;
  snapChecked = Date.now();
  if (await r.isKept(topics.snap(st().me, cur.n - 1), JSON.stringify({ i: cur.last }))) return;
  if (relay !== r || snapState().at !== cur.at) return;
  await pushSnapshot(true);
}
/** Takes this device's snapshot off the relays (sync turned off, or it left the group). */
function dropSnapshot() {
  const cur = snapState();
  if (relay && topics) {
    for (let i = 0; i < Math.max(1, cur.n); i++) relay.clear(topics.snap(st().me, i));
    if (nowLeft) relay.clear(topics.now(st().me));
  }
  nowLeft = false;
  inSnap = null;
  saveSnap({ sig: '', at: 0, n: 0 });
}
/** What the snapshot on the relays already has (this run). */
let inSnap: { big: string; rl: Record<string, number>; wl: Record<string, number> } | null = null;
let nowLeft = false;
/**
 * While you watch or read only your place changes. The whole library (hundreds of kilobytes, on every relay, twice a
 * minute) isn't left again for that: a small message with what changed since the snapshot is, and the snapshot itself
 * when you leave. False if the snapshot has to go instead.
 */
async function pushPlace(): Promise<boolean> {
  const has = inSnap;
  const since = snapState().at;
  if (!has || !since || !gKey || !topics || !relay || !st().on || bigSig() !== has.big) return false;
  const s = getState();
  const later = <T extends { at: number }>(m: Record<string, T>) => Object.fromEntries(Object.entries(m).filter(([, v]) => v.at > since - 5000));
  const risen = (now: Record<string, number>, was: Record<string, number>) => (now === was ? {} : Object.fromEntries(Object.entries(now).filter(([k, v]) => v !== was[k])));
  const p: Progress = { watch: later(s.watch), readPos: later(s.readPos), diary: later(s.diary ?? {}), history: s.history.filter((h) => h.at > since - 5000), readLocal: risen(s.readLocal, has.rl), watchLocal: risen(s.watchLocal, has.wl) };
  const topic = topics.now(st().me);
  const text = wrap({ f: st().me, x: await seal(gKey, { t: 'now', at: Date.now(), from: st().me, p }) });
  if (text.length > CHUNK) return false;
  nowLeft = true;
  return relay?.keep(topic, text) ?? false;
}
const nowSeen = new Map<string, number>();
async function onPlace(peer: string, raw: any) {
  const text = collect(raw);
  const m = gKey && text && st().on && !isGone(peer) ? await unseal(gKey, text) : null;
  if (!m || m.t !== 'now' || m.from !== peer || typeof m.at !== 'number' || m.at <= (nowSeen.get(peer) ?? 0)) return;
  nowSeen.set(peer, m.at);
  absorbProgress(m.p ?? {});
  markSynced(peer, m.at);
}
let snapTimer: number | undefined;
let snapDue = 0;
/** After a change: once things are quiet, and at least every half minute while they aren't (a video playing). */
function snapshotSoon() {
  const now = Date.now();
  if (!snapDue) snapDue = now + 30_000;
  clearTimeout(snapTimer);
  snapTimer = window.setTimeout(
    () => {
      snapDue = 0;
      void pushPlace()
        .catch(() => false)
        .then((ok) => (ok ? undefined : pushSnapshot()));
    },
    Math.max(0, Math.min(5000, snapDue - now)),
  );
}

const snapParts = new Map<string, { n: number; got: (string | undefined)[] }>();
let snapListening = new Set<string>();
/** Listens for the snapshot of every device in the group (the relay sends the kept one straight away). */
function watchSnapshots() {
  if (!relay || !topics) return;
  for (const id of Object.keys(st().peers)) {
    listenSnap(id, 0);
    const topic = topics.now(id);
    if (snapListening.has(topic)) continue;
    snapListening.add(topic);
    relay.listen(topic, (raw) => void onPlace(id, raw).catch((e) => console.error('[devices] place failed', e)));
  }
}
function listenSnap(id: string, i: number) {
  if (!relay || !topics) return;
  const topic = topics.snap(id, i);
  if (snapListening.has(topic)) return;
  snapListening.add(topic);
  relay.listen(topic, (raw) => void onSnapshot(id, raw).catch((e) => console.error('[devices] snapshot failed', e)));
}
async function onSnapshot(peer: string, raw: any) {
  const c = raw?.c;
  if (!gKey || !st().on || isGone(peer) || typeof c?.id !== 'string' || typeof c.d !== 'string' || !(c.n > 0 && c.n <= 200) || !(c.i >= 0 && c.i < c.n)) return;
  for (let i = 1; i < c.n; i++) listenSnap(peer, i);
  // Relays can hold different ages of the same snapshot: pieces are only joined with their own.
  const key = `${peer}:${c.id}`;
  let p = snapParts.get(key);
  if (!p) {
    snapParts.set(key, (p = { n: c.n, got: new Array(c.n) }));
    if (snapParts.size > 30) snapParts.delete(snapParts.keys().next().value!);
  }
  p.got[c.i] = c.d;
  for (let i = 0; i < p.n; i++) if (p.got[i] === undefined) return;
  snapParts.delete(key);
  const m = await unseal(gKey, p.got.join(''));
  if (!m || m.t !== 'snap' || m.from !== peer || typeof m.at !== 'number' || m.at <= (snapState().seen[peer] ?? 0)) return;
  const before = snapState().seen[peer] ?? 0;
  saveSnap({ seen: { ...snapState().seen, [peer]: m.at } });
  const known = st().peers[peer];
  const name = String(m.name || 'Device').slice(0, 30);
  if (known && known.name !== name) save({ ...st(), peers: { ...st().peers, [peer]: { ...known, name } } });
  mergeRoster(m.peers, undefined, { [peer]: { name: String(m.name || 'Device').slice(0, 30), seen: 0 } });
  try {
    await absorbFull(m.data ?? {});
  } catch (e) {
    saveSnap({ seen: { ...snapState().seen, [peer]: before } }); // taken in again next time
    throw e;
  }
  markSynced(peer, m.at);
}

/**
 * Who is in the group, kept on the relays too: a device that joined or was removed while this one was off is
 * known as soon as it's back.
 */
async function pushRoster() {
  if (!gKey || !topics || !relay || !st().on) return;
  const s = st();
  relay.keep(topics.roster, wrap({ f: s.me, x: await seal(gKey, { t: 'roster', from: s.me, peers: { ...s.peers, [s.me]: { name: s.name, seen: 0 } }, gone: s.gone ?? [] }) }));
}
/** Adds members and removals learned from a roster or snapshot. True if something was new here. */
function mergeRoster(incoming: unknown, goneIds: unknown, extra: Record<string, DevicePeer> = {}): boolean {
  const s = st();
  const okId = (id: string) => /^[a-z0-9]{4,16}$/.test(id);
  const gone = [...new Set([...(s.gone ?? []), ...(Array.isArray(goneIds) ? goneIds.filter((x): x is string => typeof x === 'string' && okId(x)) : [])])].slice(-60);
  if (gone.includes(s.me)) {
    // Removed from the group while this device was off.
    leaveGroup(false);
    return false;
  }
  const peers = { ...s.peers };
  for (const [id, p] of Object.entries({ ...((incoming && typeof incoming === 'object' ? incoming : {}) as Record<string, DevicePeer>), ...extra })) {
    if (id !== s.me && okId(id) && !peers[id]) peers[id] = { name: String(p?.name || 'Device').slice(0, 30), seen: 0 };
  }
  for (const id of gone) delete peers[id];
  const changed = Object.keys(peers).sort().join() !== Object.keys(s.peers).sort().join() || gone.length !== (s.gone?.length ?? 0);
  if (changed) {
    save({ ...s, peers, gone });
    watchSnapshots();
  }
  return changed;
}
async function onRoster(raw: any) {
  const text = collect(raw);
  const m = gKey && text ? await unseal(gKey, text) : null;
  if (!m || m.t !== 'roster' || m.from === st().me || isGone(m.from)) return;
  mergeRoster(m.peers, m.gone);
  // Something here that the kept list lacks: complete it.
  const s = st();
  const listed = new Set([...Object.keys(m.peers ?? {}), ...(m.gone ?? [])]);
  if (![s.me, ...Object.keys(s.peers), ...(s.gone ?? [])].every((id) => listed.has(id))) void pushRoster();
}

// ───── Android: sync with the app closed or the screen locked ─────
/** Gives the system what to send and what to fetch by itself (already sealed; it never gets the key). */
function handToSystem(send: { topic: string; text: string }[] = []) {
  const job = window.lumina.syncJob;
  if (!job) return;
  const s = st();
  const ids = s.on ? Object.keys(s.peers) : [];
  void job({
    on: ids.length > 0,
    relays: relay?.urls() ?? [],
    // The first pieces are enough for nearly every library; the rest is fetched when the app opens.
    fetch: topics ? [topics.roster, ...ids.map((id) => topics!.now(id)), ...ids.flatMap((id) => [0, 1, 2, 3, 4, 5].map((i) => topics!.snap(id, i)))].slice(0, 60) : [],
    send,
    now: send.length > 0 && document.visibilityState === 'hidden',
  }).catch(() => {});
}
/** Takes in what the system fetched while the app was closed. */
async function takeFetched() {
  const got = await window.lumina.syncTake?.().catch(() => null);
  if (!got || !relay) return;
  for (const { topic, text } of got) relay.feed(topic, text);
}

// ───── settings actions ─────
export function renameThisDevice(name: string) {
  const n = name.trim().slice(0, 30);
  if (!n) return;
  save({ ...st(), name: n });
  void sendGroup({ t: 'beat' });
  void pushSnapshot(true);
}
export function newPairingCode() {
  save({ ...st(), code: newCode() });
  void restart(false);
}
export function setDeviceSyncOn(on: boolean) {
  if (!on) dropSnapshot();
  save({ ...st(), on });
  void restart(on);
}
/** Stops syncing with one device (it's told too, and the others forget it). */
export function removeDevice(id: string) {
  void sendGroup({ t: 'bye', id });
  const s = st();
  const peers = { ...s.peers };
  delete peers[id];
  if (relay && topics) {
    for (let i = 0; i < 6; i++) relay.clear(topics.snap(id, i));
    relay.clear(topics.now(id));
  }
  save({ ...withGone(s, id), peers });
  void pushRoster();
}
/** This device leaves the group and starts a new one of its own. Its pairing code stays: only "New code" changes it. */
export function leaveGroup(tell = true) {
  if (tell) void sendGroup({ t: 'bye', id: st().me });
  dropSnapshot();
  const s = st();
  save({ ...s, me: randId(10), gone: [], invite: undefined, g: randId(12), k: b64u(crypto.getRandomValues(new Uint8Array(32))), peers: {} });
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
  await pushSnapshot(true);
  return ok;
}

// ───── lifecycle ─────
/** Until when this device answers to its pairing code. */
let pairUntil = 0;
/** Without linked devices nothing is sent and the relays aren't used at all: most people have one device. */
const needed = () => Object.keys(st().peers).length > 0 || (st().invite?.exp ?? 0) > Date.now() || Date.now() < pairUntil;
/** The page with this device's code is open (call the result when it closes): the code works until 10 minutes after. */
export function pairingOpen(): () => void {
  pairUntil = Infinity;
  if (running && !relay && st().on) void begin(false);
  return () => void (pairUntil = Date.now() + 10 * 60_000);
}
async function begin(announce: boolean, reuse: Relay | null = null) {
  const s = st();
  if (!s.on || !needed()) {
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
  topics = { all: `${base}/a`, roster: `${base}/r`, inbox: (id) => `${base}/i/${id}`, now: (id) => `${base}/n/${id}`, snap: (id, i) => `${base}/s/${id}/${i}` };
  r.listen(topics.all, (m) => void onGroup(m));
  r.listen(topics.inbox(s.me), (m) => void onGroup(m));
  r.listen(topics.roster, (m) => void onRoster(m));
  r.listen(await pairTopic(s.code), (m) => void onPairRequest(m));
  snapListening = new Set();
  watchSnapshots();
  void takeFetched();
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
  // An invite that ran out is taken off the relays.
  const inv = st().invite;
  if (inv && inv.exp < Date.now()) void cancelInvite();
  // First the others' snapshots come in, then this device leaves its own.
  setTimeout(() => {
    if (relay !== r) return;
    if (Object.keys(st().peers).length) void pushRoster();
    void pushSnapshot();
    handToSystem();
  }, 4000);
  if (resting) r.rest(true);
  beat();
  watchChanges();
}
function beat() {
  clearInterval(tick);
  tick = window.setInterval(() => {
    void tickNow();
    void checkSnapshot();
  }, resting ? (onBattery ? REST_BATTERY_MS : REST_TICK_MS) : TICK_MS);
}

// ───── resting: as little battery as possible while nobody looks ─────
let resting = false;
let onBattery = false;
/** Phones: the connection is closed a while after you leave, and Android's own job takes over (SyncWorker). */
let hungUp = false;
let hangTimer: number | undefined;
const busyHere = () => getParty().status === 'live' || [...document.querySelectorAll<HTMLMediaElement>('video, audio')].some((v) => !v.paused);
function setResting(on: boolean) {
  if (resting === on) return;
  resting = on;
  relay?.rest(on);
  if (!relay || !gKey) return;
  beat();
  // The others learn that this one is resting (or back), and not that it's gone.
  void tickNow();
}
/** Desktop: the window went to the tray, was minimised, or the screen was locked (or it came back). */
function onAway(a: { away: boolean; battery: boolean }) {
  const changed = onBattery !== a.battery;
  onBattery = a.battery;
  clearTimeout(hangTimer);
  // Nothing moves behind a window nobody sees.
  document.documentElement.classList.toggle('asleep', a.away);
  if (!a.away) return setResting(false);
  if (resting && changed) return beat();
  const look = () => {
    if (busyHere()) hangTimer = window.setTimeout(look, 60_000);
    else setResting(true);
  };
  hangTimer = window.setTimeout(look, 20_000);
}
function hangUpSoon() {
  clearTimeout(hangTimer);
  const look = () => {
    if (document.visibilityState !== 'hidden') return;
    if (busyHere() || pushing) hangTimer = window.setTimeout(look, 30_000);
    else if (relay) ((hungUp = true), stop());
  };
  hangTimer = window.setTimeout(look, 45_000);
}

// ───── sync as you go ─────
/** The parts of the app's state that other devices get. */
const SYNCED = ['watch', 'readPos', 'readLocal', 'watchLocal', 'history', 'diary', 'settings', ...FULL_KEYS] as const;
let unwatch: (() => void) | null = null;
let soon: number | undefined;
let switchSoon: number | undefined;
let firstChange = 0;
/** Sends changes within a couple of seconds of them happening, instead of waiting for the next heartbeat. */
function watchChanges() {
  unwatch?.();
  let last = SYNCED.map((k) => getState()[k]);
  let lastSwitch: unknown[] = SWITCH_KEYS.map((k) => getState()[k]);
  let stampedHere = getState().syncStamps;
  unwatch = subscribeState(() => {
    const now = SYNCED.map((k) => getState()[k]);
    if (now.every((v, i) => v === last[i])) return;
    last = now;
    if (!gKey || !st().on) return;
    // A setting changed here: it goes out right away on its own, ahead of the full library.
    const sw = SWITCH_KEYS.map((k) => getState()[k]);
    if (stampedHere !== getState().syncStamps && sw.some((v, i) => v !== lastSwitch[i])) {
      clearTimeout(switchSoon);
      switchSoon = window.setTimeout(() => void sendGroup({ t: 'set', data: switchPayload() }), 120);
    }
    lastSwitch = sw;
    stampedHere = getState().syncStamps;
    if (!firstChange) firstChange = Date.now();
    clearTimeout(soon);
    // Wait for a quiet moment (progress saves come in bursts), but never longer than 2 s after the first change.
    const wait = Math.max(0, Math.min(600, firstChange + 2000 - Date.now()));
    soon = window.setTimeout(() => {
      firstChange = 0;
      void tickNow();
    }, wait);
    snapshotSoon();
  });
}
function stop(keepRelay = false) {
  clearInterval(tick);
  tick = undefined;
  unwatch?.();
  unwatch = null;
  clearTimeout(soon);
  clearTimeout(switchSoon);
  clearTimeout(snapTimer);
  clearTimeout(snapRetry);
  snapDue = 0;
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
    if (document.visibilityState === 'hidden') {
      void tickNow();
      void pushSnapshot();
      if (window.lumina.syncJob) hangUpSoon();
    } else if (hungUp) {
      clearTimeout(hangTimer);
      hungUp = false;
      void begin(false);
    } else if (relay) {
      clearTimeout(hangTimer);
      void takeFetched();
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
  const onLeave = () => (void tickNow(), void pushSnapshot());
  // Desktop: the window waits a moment for this before it closes.
  const offAway = window.lumina.onAway?.(onAway);
  const offClosing = beforeClose(async () => {
    if (!gKey || !Object.keys(st().peers).length) return;
    await relay?.whenReady(1500);
    // The copy for devices that are off is what matters: this waits until a relay is known to hold it.
    await Promise.all([tickNow(), pushSnapshot()]);
    await new Promise((r) => setTimeout(r, 200));
  });
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('online', onOnline);
  window.addEventListener('pagehide', onLeave);
  return () => {
    running = false;
    offClosing();
    offAway?.();
    clearTimeout(hangTimer);
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('online', onOnline);
    window.removeEventListener('pagehide', onLeave);
    stop();
  };
}
