// Sync two of your devices directly, with no cloud storage and nothing to host.
//
// One device shows a pairing code, the other enters it. They connect peer-to-peer over WebRTC (the PeerJS
// signalling service only introduces them, like for watch parties) and swap their library, history, watch and
// reading positions, local read progress, categories, AniList links, repositories, extensions and their
// settings. Everything is end-to-end encrypted with a key that only exists inside the pairing code.
// Both devices then hold the merged result. Downloaded files stay on each device.
import Peer, { type DataConnection } from 'peerjs';
import { useSyncExternalStore } from 'react';
import { getState, setState, type AppState, type Settings } from '../state';
import type { ExtMeta } from '../types';
import { RTC_CONFIG } from './party';
import { addPeer, deviceName, ensureLink, joinGroup, myDeviceId } from './liveSync';

const ROOM_PREFIX = 'lumina-ds-';
const TIMEOUT_MS = 5 * 60_000;

export interface DeviceSyncState {
  phase: 'idle' | 'waiting' | 'connecting' | 'syncing' | 'done' | 'error';
  code: string;
  message: string;
}
let snap: DeviceSyncState = { phase: 'idle', code: '', message: '' };
const listeners = new Set<() => void>();
const set = (p: Partial<DeviceSyncState>) => {
  snap = { ...snap, ...p };
  listeners.forEach((l) => l());
};
export const useDeviceSync = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => snap);

// ───── crypto ─────
const b64u = (buf: ArrayBuffer | Uint8Array) => {
  let s = '';
  for (const b of new Uint8Array(buf as ArrayBuffer)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
let key: CryptoKey | null = null;
async function seal(o: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key!, new TextEncoder().encode(JSON.stringify(o)));
  return { iv: b64u(iv), ct: b64u(ct) };
}
async function unseal(m: any): Promise<any | null> {
  try {
    if (typeof m?.iv !== 'string' || typeof m?.ct !== 'string' || m.ct.length > 40_000_000) return null;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(m.iv) }, key!, unb64u(m.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

/** Pairing code: LDS-<room>-<key>, typed or pasted on the other device. */
function makeCode() {
  const room = b64u(crypto.getRandomValues(new Uint8Array(6))).toLowerCase().replace(/[^a-z0-9]/g, 'x');
  const k = b64u(crypto.getRandomValues(new Uint8Array(16)));
  return { room, k, code: `LDS-${room}-${k}` };
}
function parseCode(code: string) {
  const m = /^LDS-([a-z0-9]{6,12})-([A-Za-z0-9_-]{20,24})$/.exec(code.trim());
  return m ? { room: m[1], k: m[2] } : null;
}

// ───── what is synced, and how two copies merge ─────
const SYNC_KEYS = [
  'localLibrary',
  'categories',
  'entryCategories',
  'history',
  'watch',
  'readPos',
  'readLocal',
  'readerSeries',
  'mappings',
  'preferredSource',
  'repos',
  'installed',
  'disabledExts',
  'extSettings',
] as const;
type SyncKey = (typeof SYNC_KEYS)[number];
type Payload = Pick<AppState, SyncKey> & { settings?: Settings; device: string };
/** Settings that belong to one device (window look, sidebar), never copied. */
const DEVICE_ONLY: (keyof Settings)[] = ['windowEffect', 'railCollapsed', 'pinHash', 'incognito'];

function payload(withSettings: boolean): Payload {
  const s = getState();
  const p: any = { device: window.lumina.platform };
  for (const k of SYNC_KEYS) p[k] = s[k];
  if (withSettings) p.settings = s.settings;
  return p;
}

const newer = <T extends { at: number }>(a?: T, b?: T) => (!a ? b : !b ? a : b.at > a.at ? b : a);
const byAt = <T extends { at: number }>(a: Record<string, T>, b: Record<string, T>) => {
  const out: Record<string, T> = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = newer(out[k], v)!;
  return out;
};
const unionArr = (a: string[] = [], b: string[] = []) => [...new Set([...a, ...b])];

/**
 * Merges the host's copy (h) and the guest's (g). Both devices run this same function on the same two
 * inputs, so they end up identical. Timestamped things keep the newest; read counts keep the highest; for
 * plain links and preferences the host's value wins a conflict.
 */
function merge(h: Payload, g: Payload): Omit<Payload, 'device' | 'settings'> {
  const readLocal: Record<string, number> = { ...g.readLocal };
  for (const [k, v] of Object.entries(h.readLocal ?? {})) readLocal[k] = Math.max(readLocal[k] ?? 0, v);
  const history = Object.values(
    [...(g.history ?? []), ...(h.history ?? [])].reduce<Record<string, AppState['history'][number]>>((acc, x) => ((acc[x.key] = newer(acc[x.key], x)!), acc), {}),
  )
    .sort((a, b) => b.at - a.at)
    .slice(0, 300);
  const cats = [...(h.categories ?? [])];
  for (const c of g.categories ?? []) if (!cats.some((x) => x.id === c.id)) cats.push(c);
  const entryCategories: Record<string, string[]> = { ...g.entryCategories };
  for (const [k, v] of Object.entries(h.entryCategories ?? {})) entryCategories[k] = unionArr(entryCategories[k], v);
  const library = { ...g.localLibrary };
  for (const [k, v] of Object.entries(h.localLibrary ?? {})) library[k] = !library[k] || v.addedAt <= library[k].addedAt ? v : library[k];
  const extSettings = { ...g.extSettings };
  for (const [k, v] of Object.entries(h.extSettings ?? {})) extSettings[k] = { ...(extSettings[k] ?? {}), ...v };
  const installed: Record<string, ExtMeta> = { ...g.installed };
  for (const [k, v] of Object.entries(h.installed ?? {})) installed[k] = v;
  return {
    localLibrary: library,
    categories: cats,
    entryCategories,
    history,
    watch: byAt(h.watch ?? {}, g.watch ?? {}),
    readPos: byAt(h.readPos ?? {}, g.readPos ?? {}),
    readLocal,
    readerSeries: { ...g.readerSeries, ...h.readerSeries },
    mappings: { ...g.mappings, ...h.mappings },
    preferredSource: { ...g.preferredSource, ...h.preferredSource },
    repos: unionArr(h.repos, g.repos),
    installed,
    disabledExts: unionArr(h.disabledExts, g.disabledExts).filter((id) => installed[id]),
    extSettings,
  };
}

/** Puts the merged copy on this device; extensions this device is missing are installed. */
async function apply(m: ReturnType<typeof merge>, settings?: Settings) {
  for (const k of SYNC_KEYS) if (k !== 'installed') setState(k, m[k] as any);
  if (settings) {
    const mine = getState().settings;
    const next: any = { ...mine, ...settings };
    for (const k of DEVICE_ONLY) next[k] = mine[k];
    setState('settings', next);
  }
  let added = 0;
  const have = getState().installed;
  for (const meta of Object.values(m.installed)) {
    if (have[meta.id]) continue;
    try {
      setState('installed', await window.lumina.ext.install(meta), false);
      added++;
    } catch {
      /* a broken or removed extension shouldn't stop the sync */
    }
  }
  return added;
}

// ───── connection ─────
let peer: Peer | null = null;
let timer: number | undefined;
function close() {
  clearTimeout(timer);
  try {
    peer?.destroy();
  } catch {
    /* already closed */
  }
  peer = null;
}
export function cancelDeviceSync() {
  close();
  set({ phase: 'idle', code: '', message: '' });
}
const fail = (message: string) => {
  close();
  set({ phase: 'error', message });
};
const peerError = (e: any) =>
  fail(
    e?.type === 'peer-unavailable'
      ? "Couldn't find the other device. Check the code, and that it's still showing on the other device."
      : e?.type === 'network' || e?.type === 'server-error'
        ? "Couldn't connect: check both devices are online."
        : String(e?.message ?? e),
  );
const summary = (added: number, other: string) =>
  `Synced with your ${other === 'android' ? 'phone/tablet' : 'computer'}: library, history, progress and extensions match now${added ? ` (${added} extension${added > 1 ? 's' : ''} installed)` : ''}.`;

/** This device shows a code and waits for the other one. */
export async function hostDeviceSync(withSettings: boolean) {
  cancelDeviceSync();
  const { room, k, code } = makeCode();
  key = await crypto.subtle.importKey('raw', unb64u(k), 'AES-GCM', false, ['encrypt', 'decrypt']);
  set({ phase: 'waiting', code, message: 'Enter this code on your other device. It works once, for 5 minutes.' });
  peer = new Peer(ROOM_PREFIX + room, { debug: 0, config: RTC_CONFIG });
  peer.on('error', peerError);
  timer = window.setTimeout(() => fail('The pairing code expired. Start again.'), TIMEOUT_MS);
  peer.on('connection', (conn: DataConnection) => {
    if (snap.phase !== 'waiting') return conn.close();
    set({ phase: 'syncing', message: 'Connected. Syncing…' });
    conn.on('data', async (raw) => {
      const msg = await unseal(raw);
      if (!msg || msg.t !== 'hello') return fail("The other device's data couldn't be read (wrong code?).");
      try {
        const mine = payload(withSettings);
        const merged = merge(mine, msg.p);
        // Stay linked: from now on the two keep progress in step by themselves whenever both are open.
        const link = ensureLink();
        const peers = { ...link.peers };
        if (typeof msg.me === 'string') addPeer(msg.me, String(msg.name || 'Device').slice(0, 30));
        const live = { g: link.g, k: link.k, me: link.me, name: deviceName(), peers };
        await conn.send(await seal({ t: 'merged', m: merged, settings: mine.settings, device: mine.device, live }));
        const added = await apply(merged);
        set({ phase: 'done', code: '', message: summary(added, msg.p.device) });
        setTimeout(close, 1500);
      } catch (e: any) {
        fail(e.message);
      }
    });
    conn.on('error', (e) => fail(String(e?.message ?? e)));
  });
}

/** This device enters the code shown on the other one. */
export async function joinDeviceSync(code: string) {
  cancelDeviceSync();
  const parsed = parseCode(code);
  if (!parsed) return fail('That doesn’t look like a pairing code. It starts with LDS-.');
  key = await crypto.subtle.importKey('raw', unb64u(parsed.k), 'AES-GCM', false, ['encrypt', 'decrypt']);
  set({ phase: 'connecting', message: 'Connecting to your other device…' });
  peer = new Peer({ debug: 0, config: RTC_CONFIG });
  peer.on('error', peerError);
  timer = window.setTimeout(() => fail('The other device didn’t answer. Try again.'), 60_000);
  peer.on('open', () => {
    const conn = peer!.connect(ROOM_PREFIX + parsed.room, { reliable: true });
    conn.on('open', async () => {
      set({ phase: 'syncing', message: 'Connected. Syncing…' });
      clearTimeout(timer);
      timer = window.setTimeout(() => fail('The sync took too long. Try again.'), TIMEOUT_MS);
      await conn.send(await seal({ t: 'hello', p: payload(false), me: myDeviceId(), name: deviceName() }));
    });
    conn.on('data', async (raw) => {
      const msg = await unseal(raw);
      if (!msg || msg.t !== 'merged') return fail("The other device's data couldn't be read (wrong code?).");
      try {
        const added = await apply(msg.m, msg.settings);
        const lv = msg.live;
        if (lv && typeof lv.g === 'string' && typeof lv.k === 'string' && typeof lv.me === 'string')
          joinGroup(lv.g, lv.k, lv.me, String(lv.name || 'Device').slice(0, 30), lv.peers ?? {}, myDeviceId());
        set({ phase: 'done', code: '', message: summary(added, msg.device) });
        setTimeout(close, 1500);
      } catch (e: any) {
        fail(e.message);
      }
    });
    conn.on('error', (e) => fail(String(e?.message ?? e)));
  });
}
