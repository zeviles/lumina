// Live sync: devices you paired once keep their progress in step by themselves, with no cloud storage.
//
// Pairing (deviceSync.ts) puts both devices in a "link group": a random group id plus an AES key that never
// leaves your devices. Afterwards, whenever two linked devices are open at the same time they connect straight
// to each other over WebRTC (the PeerJS signalling service only introduces them; it never sees the data, which
// is end-to-end encrypted) and every 30 seconds they swap what changed: where you are in each episode, reader
// pages, chapters read and your history. A device that was closed catches up the next time both are open.
// Linked devices also tell each other about the rest of the group, so pairing a third device to any one of
// them links it to all.
import Peer, { type DataConnection } from 'peerjs';
import { useSyncExternalStore } from 'react';
import { getState, setState, type AppState } from '../state';
import { RTC_CONFIG } from './party';

const STORE = 'lumina.liveLink.v1';
const PREFIX = 'lumina-ls-';
const TICK_MS = 30_000;

export interface LiveLink {
  /** Group id (part of every device's peer id). */
  g: string;
  /** AES-GCM key, base64url. */
  k: string;
  /** This device's id within the group. */
  me: string;
  /** The other devices' ids, with what they called themselves. */
  peers: Record<string, { name: string; seen: number }>;
}

// ───── link storage ─────
const rand = (n: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const b64u = (buf: ArrayBuffer | Uint8Array) => {
  let s = '';
  for (const b of new Uint8Array(buf as ArrayBuffer)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function getLink(): LiveLink | null {
  try {
    const l = JSON.parse(localStorage.getItem(STORE) || 'null');
    return l && typeof l.g === 'string' && typeof l.k === 'string' && typeof l.me === 'string' ? { peers: {}, ...l } : null;
  } catch {
    return null;
  }
}
function saveLink(l: LiveLink | null) {
  try {
    if (l) localStorage.setItem(STORE, JSON.stringify(l));
    else localStorage.removeItem(STORE);
  } catch {
    /* storage full */
  }
  emit();
}
/** This device's link, made if there isn't one yet (used while pairing). */
export function ensureLink(): LiveLink {
  const l = getLink();
  if (l) return l;
  const n: LiveLink = { g: rand(10), k: b64u(crypto.getRandomValues(new Uint8Array(16))), me: rand(8), peers: {} };
  saveLink(n);
  return n;
}
/** Pairing: the host adds the new device. */
export function addPeer(id: string, name: string) {
  const l = ensureLink();
  if (!/^[a-z0-9]{4,16}$/.test(id) || id === l.me) return;
  l.peers[id] = { name, seen: Date.now() };
  saveLink(l);
  restart();
}
/** Pairing: the guest joins the host's group (and forgets an older group it was in). */
export function joinGroup(g: string, k: string, host: string, hostName: string, others: LiveLink['peers'], me: string) {
  const old = getLink();
  const peers: LiveLink['peers'] = { ...(old?.g === g ? old.peers : {}), ...others, [host]: { name: hostName, seen: Date.now() } };
  delete peers[me];
  saveLink({ g, k, me, peers });
  restart();
}
/** Stops live sync on this device (the others drop it when they next can't reach it). */
export function unlinkDevices() {
  stop();
  saveLink(null);
}
/** The id this device will use in a group (its current one, or a new one kept for the pairing). */
let pendingMe = '';
export const myDeviceId = () => getLink()?.me ?? (pendingMe ||= rand(8));
export const deviceName = () => (window.lumina.platform === 'android' ? 'Phone/tablet' : 'Computer');

// ───── status for Settings ─────
export interface LiveStatus {
  linked: number;
  online: string[];
  last: number;
}
let status: LiveStatus = { linked: 0, online: [], last: 0 };
const listeners = new Set<() => void>();
function emit() {
  const l = getLink();
  status = {
    linked: l ? Object.keys(l.peers).length : 0,
    online: [...conns.values()].filter((c) => c.ready).map((c) => l?.peers[c.id]?.name ?? 'Device'),
    last: lastSync,
  };
  listeners.forEach((f) => f());
}
export const useLiveSync = () => useSyncExternalStore((f) => (listeners.add(f), () => listeners.delete(f)), () => status);

// ───── what is sent ─────
type Progress = Partial<Pick<AppState, 'watch' | 'readPos' | 'readLocal' | 'history'>>;
/** Everything changed after `since` (0 = all of it). */
function changes(since: number, lastReadLocal: string): { p: Progress; readLocalSig: string; any: boolean } {
  const s = getState();
  const p: Progress = {};
  const pick = <T extends { at: number }>(m: Record<string, T>) => {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(m)) if (v && v.at > since) out[k] = v;
    return out;
  };
  const watch = pick(s.watch);
  const readPos = pick(s.readPos);
  const history = s.history.filter((h) => h.at > since);
  const sig = JSON.stringify(s.readLocal);
  if (Object.keys(watch).length) p.watch = watch;
  if (Object.keys(readPos).length) p.readPos = readPos;
  if (history.length) p.history = history;
  if (sig !== lastReadLocal) p.readLocal = s.readLocal;
  return { p, readLocalSig: sig, any: Object.keys(p).length > 0 };
}

/** Merges what another device sent: newest wins, read counts keep the highest. */
function absorb(p: Progress) {
  const s = getState();
  if (s.settings.incognito) return;
  const newer = <T extends { at: number }>(mine: Record<string, T>, theirs?: Record<string, T>) => {
    if (!theirs) return null;
    let changed = false;
    const out = { ...mine };
    for (const [k, v] of Object.entries(theirs)) {
      if (!v || typeof v.at !== 'number') continue;
      if (!out[k] || v.at > out[k].at) {
        out[k] = v;
        changed = true;
      }
    }
    return changed ? out : null;
  };
  const w = newer(s.watch, p.watch);
  if (w) setState('watch', w);
  const r = newer(s.readPos, p.readPos);
  if (r) setState('readPos', r);
  if (p.readLocal) {
    let changed = false;
    const out = { ...s.readLocal };
    for (const [k, v] of Object.entries(p.readLocal)) {
      if (typeof v === 'number' && v > (out[k] ?? 0)) {
        out[k] = v;
        changed = true;
      }
    }
    if (changed) setState('readLocal', out);
  }
  if (p.history?.length) {
    const byKey = new Map(s.history.map((h) => [h.key, h]));
    let changed = false;
    for (const h of p.history) {
      if (!h?.key || typeof h.at !== 'number') continue;
      const cur = byKey.get(h.key);
      if (!cur || h.at > cur.at) {
        byKey.set(h.key, h);
        changed = true;
      }
    }
    if (changed) setState('history', [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, 300));
  }
}

// ───── connections ─────
interface Conn {
  id: string;
  conn: DataConnection;
  ready: boolean;
  sentAt: number;
  readLocalSig: string;
  since: number;
}
let peer: Peer | null = null;
let key: CryptoKey | null = null;
let tick: number | undefined;
let lastSync = 0;
const conns = new Map<string, Conn>();

async function seal(o: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key!, new TextEncoder().encode(JSON.stringify(o)));
  return { iv: b64u(iv), ct: b64u(ct) };
}
async function unseal(m: any): Promise<any | null> {
  try {
    if (!key || typeof m?.iv !== 'string' || typeof m?.ct !== 'string' || m.ct.length > 20_000_000) return null;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(m.iv) }, key, unb64u(m.ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null;
  }
}

async function push(c: Conn, full = false) {
  if (!c.ready || getState().settings.incognito) return;
  const now = Date.now();
  const { p, readLocalSig, any } = changes(full ? 0 : c.sentAt, full ? '' : c.readLocalSig);
  if (!any && !full) return;
  const l = getLink();
  try {
    await c.conn.send(await seal({ t: full ? 'hi' : 'up', from: l?.me, name: deviceName(), peers: l?.peers ?? {}, p }));
    c.sentAt = now - 1000; // overlap a second so nothing written mid-send is skipped
    c.readLocalSig = readLocalSig;
  } catch {
    /* the connection dropped: it is retried on the next tick */
  }
}

function wire(conn: DataConnection, id: string) {
  const old = conns.get(id);
  if (old && old.conn !== conn && old.ready) {
    // Already connected to that device: keep one connection.
    conn.close();
    return;
  }
  const c: Conn = { id, conn, ready: false, sentAt: 0, readLocalSig: '', since: Date.now() };
  conns.set(id, c);
  conn.on('open', () => {
    c.ready = true;
    emit();
    void push(c, true);
  });
  if (conn.open) {
    c.ready = true;
    void push(c, true);
  }
  conn.on('data', async (raw) => {
    const msg = await unseal(raw);
    if (!msg || (msg.t !== 'hi' && msg.t !== 'up')) return;
    const l = getLink();
    if (!l) return;
    // Learn about the rest of the group.
    let grew = false;
    const known: LiveLink['peers'] = { ...l.peers };
    if (typeof msg.from === 'string' && msg.from !== l.me) {
      known[msg.from] = { name: String(msg.name || 'Device').slice(0, 30), seen: Date.now() };
      grew = true;
    }
    for (const [pid, info] of Object.entries((msg.peers ?? {}) as LiveLink['peers'])) {
      if (pid !== l.me && /^[a-z0-9]{4,16}$/.test(pid) && !known[pid]) {
        known[pid] = { name: String((info as any)?.name || 'Device').slice(0, 30), seen: 0 };
        grew = true;
      }
    }
    if (grew) saveLink({ ...l, peers: known });
    absorb(msg.p ?? {});
    lastSync = Date.now();
    emit();
  });
  const drop = () => {
    if (conns.get(id)?.conn === conn) conns.delete(id);
    emit();
  };
  conn.on('close', drop);
  conn.on('error', drop);
}

function connectAll() {
  const l = getLink();
  if (!l || !peer || peer.destroyed || peer.disconnected) return;
  for (const id of Object.keys(l.peers)) {
    const c = conns.get(id);
    // Connected, or a try still under way: leave it. (A second connection between the same two is closed.)
    if (c?.ready || (c && Date.now() - c.since < 20_000)) continue;
    try {
      wire(peer.connect(PREFIX + l.g + '-' + id, { reliable: true }), id);
    } catch {
      /* tried again next tick */
    }
  }
}

function stop() {
  clearInterval(tick);
  tick = undefined;
  for (const c of conns.values()) c.conn.close();
  conns.clear();
  try {
    peer?.destroy();
  } catch {
    /* already gone */
  }
  peer = null;
  emit();
}

let enabled = false;
function restart() {
  if (!enabled) return;
  stop();
  void begin();
}

async function begin() {
  const l = getLink();
  if (!l || !Object.keys(l.peers).length) return emit();
  key = await crypto.subtle.importKey('raw', unb64u(l.k), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const p = new Peer(PREFIX + l.g + '-' + l.me, { debug: 0, config: RTC_CONFIG });
  peer = p;
  p.on('open', connectAll);
  p.on('connection', (conn) => {
    const id = conn.peer.slice((PREFIX + l.g + '-').length);
    if (!conn.peer.startsWith(PREFIX + l.g + '-') || !/^[a-z0-9]{4,16}$/.test(id)) return conn.close();
    wire(conn, id);
  });
  p.on('disconnected', () => {
    // Lost the signalling server (sleep, network change): come back without dropping open connections.
    setTimeout(() => {
      if (peer === p && !p.destroyed) p.reconnect();
    }, 5000);
  });
  p.on('error', (e: any) => {
    // A device that's offline just isn't reachable now; anything else, start over in a bit.
    if (e?.type === 'peer-unavailable') return;
    if (e?.type === 'unavailable-id') return; // this device's id is busy (another Lumina window): that one syncs
    if (e?.type === 'network' || e?.type === 'server-error' || e?.type === 'socket-error') {
      setTimeout(() => peer === p && restart(), 30_000);
    }
  });
  tick = window.setInterval(() => {
    connectAll();
    for (const c of conns.values()) void push(c);
  }, TICK_MS);
  emit();
}

/** Starts live sync if this device is linked. Pushes straight away when you leave the app. */
export function startLiveSync(): () => void {
  enabled = true;
  void begin();
  const onHide = () => {
    if (document.visibilityState === 'hidden') for (const c of conns.values()) void push(c);
    else connectAll();
  };
  document.addEventListener('visibilitychange', onHide);
  return () => {
    enabled = false;
    document.removeEventListener('visibilitychange', onHide);
    stop();
  };
}
