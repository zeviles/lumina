// Watch parties: up to 10 people watching the same episode, in sync.
//
// How it stays safe:
//   - Peer-to-peer. Everyone connects straight to the host over WebRTC (encrypted with DTLS). The PeerJS
//     signalling server only introduces the peers; no video, chat or watch data goes through it.
//   - End-to-end encrypted on top. The short invite code (like K7M-4QP) never leaves the app: the room name is a
//     hash of it and the AES-GCM key is stretched from it (PBKDF2), so the signalling server only ever sees a hash,
//     and neither it nor a relay can read or forge anything.
//   - Nothing but small sync messages. Each person streams the episode from their own source; no files, links
//     or video are passed around. Messages are checked against a fixed shape, chat is plain text with a length
//     limit, and anyone flooding the room is dropped.
//   - The host is in charge: max 10 people, can lock the room and remove people.
//   - Each person's AniList is updated by their own Lumina (their own account), as with normal watching.
import Peer, { type DataConnection } from 'peerjs';
import { useSyncExternalStore } from 'react';
import { getState } from '../state';
import { openPlayer, navigate } from '../nav';
import { sourceEpisodes } from './extensions';
import { toast } from './toast';
import { Relay, RelayConn, relayTopics } from './relay';

/** A link to another person: a direct WebRTC connection, or the relay when a direct one isn't possible. */
type Link = {
  peer: string;
  open: boolean;
  send(d: unknown): void;
  close(): void;
  on(ev: 'open' | 'data' | 'close' | 'error', fn: (x?: any) => void): unknown;
};
/** How long a guest waits for a direct connection before using the relay. */
const DIRECT_WAIT_MS = 6000;

export const PARTY_MAX = 10;
const ROOM_PREFIX = 'lumina-wp-';
const ROOM_PREFIX2 = 'lumina-wp2-';
/** Letters and digits that can't be mixed up when read out or typed (no 0/O, 1/I/L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * How peers find a direct way to each other (public STUN servers). When that isn't possible (phone data, strict
 * routers), party messages go through the relay instead (see relay.ts). The free TURN relays that used to exist
 * (PeerJS's, Open Relay) are gone, which is why parties across networks used to fail.
 */
export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
    { urls: 'stun:stun.cloudflare.com:3478' },
  ],
  iceCandidatePoolSize: 2,
};
const HELLO_TIMEOUT = 10_000;
const HEARTBEAT_MS = 4000;

export interface PartyMember {
  id: string;
  name: string;
  avatar?: string;
  host?: boolean;
}

/** What the host is watching, and where. */
export interface PartyPlayback {
  mediaId: number;
  malId?: number | null;
  title: string;
  cover?: string;
  total?: number | null;
  extId?: string;
  itemId?: string;
  ep: number;
  epTitle?: string;
  pos: number;
  paused: boolean;
  rate: number;
}

export interface ChatMsg {
  from: string;
  name: string;
  text: string;
  at: number;
  system?: boolean;
}

export interface PartySnapshot {
  status: 'off' | 'connecting' | 'live' | 'error';
  role: 'host' | 'guest' | null;
  code: string;
  myId: string;
  members: PartyMember[];
  chat: ChatMsg[];
  playing: PartyPlayback | null;
  locked: boolean;
  error: string;
}

const OFF: PartySnapshot = { status: 'off', role: null, code: '', myId: '', members: [], chat: [], playing: null, locked: false, error: '' };
let snap: PartySnapshot = OFF;
const listeners = new Set<() => void>();
function set(p: Partial<PartySnapshot>) {
  snap = { ...snap, ...p };
  listeners.forEach((l) => l());
}
export const getParty = () => snap;
export const usePartyState = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => snap,
  );

// ───────────── Crypto ─────────────
const b64u = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

let key: CryptoKey | null = null;
async function seal(o: unknown): Promise<{ iv: string; ct: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key!, new TextEncoder().encode(JSON.stringify(o)));
  return { iv: b64u(iv), ct: b64u(ct) };
}
async function open(m: unknown): Promise<any | null> {
  try {
    const { iv, ct } = m as { iv: string; ct: string };
    if (typeof iv !== 'string' || typeof ct !== 'string' || ct.length > 64_000) return null;
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(iv) }, key!, unb64u(ct));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    return null; // wrong key or tampered
  }
}

/** A short invite code like K7M-4QP: easy to read out, type or text. */
function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const raw = [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  return `${raw.slice(0, 3)}-${raw.slice(3)}`;
}
/** Any way of typing a code (lower case, spaces, no dash) → K7M-4QP, or null. Old long LMN- codes still work. */
export function normalizeCode(input: string): { v: 2; code: string } | { v: 1; room: string; k: string } | null {
  const old = /^LMN-([a-z0-9]{6,12})-([A-Za-z0-9_-]{20,24})$/.exec(input.trim());
  if (old) return { v: 1, room: old[1], k: old[2] };
  const raw = input.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  // 0 and 1 aren't used in codes: someone who typed them meant the lookalike letter's twin, which isn't valid either.
  if (raw.length !== 6 || [...raw].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return { v: 2, code: `${raw.slice(0, 3)}-${raw.slice(3)}` };
}
async function sha256Hex(text: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** Room name (what the signalling server sees) and the encryption key, both from the short code. */
async function fromShortCode(code: string) {
  const room = ROOM_PREFIX2 + (await sha256Hex('lumina-party-room:' + code)).slice(0, 24);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveKey']);
  key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: new TextEncoder().encode('lumina-party-key-v2'), iterations: 150_000, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  return room;
}

// ───────────── Message checks ─────────────
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const cleanName = (v: unknown) => str(v, 24).replace(/[\u0000-\u001f<>]/g, '').trim() || 'Guest';
function cleanPlayback(p: any): PartyPlayback | null {
  if (!p || typeof p !== 'object' || !(num(p.mediaId) > 0)) return null;
  return {
    mediaId: num(p.mediaId),
    malId: p.malId == null ? null : num(p.malId),
    title: str(p.title, 200),
    cover: /^https:\/\//.test(str(p.cover, 500)) ? str(p.cover, 500) : undefined,
    total: p.total == null ? null : num(p.total),
    extId: str(p.extId, 120) || undefined,
    itemId: str(p.itemId, 400) || undefined,
    ep: num(p.ep, 1),
    epTitle: str(p.epTitle, 200) || undefined,
    pos: Math.max(0, num(p.pos)),
    paused: !!p.paused,
    rate: Math.min(4, Math.max(0.25, num(p.rate, 1))),
  };
}

// ───────────── Player link ─────────────
/** The open player registers itself so the party can read and steer it. */
export interface PartyPlayerHandle {
  info(): Omit<PartyPlayback, 'pos' | 'paused' | 'rate'> | null;
  read(): { pos: number; paused: boolean; rate: number } | null;
  apply(p: { pos: number; paused: boolean; rate: number }): void;
}
let player: PartyPlayerHandle | null = null;
export function attachPartyPlayer(h: PartyPlayerHandle | null) {
  player = h;
  if (!h) return;
  if (snap.role === 'host') void hostBroadcastNow();
  else if (snap.role === 'guest' && snap.playing) applyToPlayer(snap.playing);
}

/**
 * The player finished swapping its stream (Sub ⇄ Dub, quality, another mirror) without the user doing anything.
 * Guest: line up with the host again. Host: tell everyone where things are now.
 */
export function partyResync() {
  if (snap.status !== 'live' || !player) return;
  if (snap.role === 'host') void hostBroadcastNow();
  else if (snap.playing) applyToPlayer(snap.playing);
}

/** The local user played/paused/seeked. Host: tell everyone. Guest: ask the host. */
export function partyLocalAction(action: 'play' | 'pause' | 'seek' | 'rate') {
  if (snap.status !== 'live' || !player) return;
  const r = player.read();
  if (!r) return;
  if (snap.role === 'host') void hostBroadcastNow();
  else void sendToHost({ t: 'cmd', action, pos: r.pos, paused: r.paused, rate: r.rate });
}

let rttMs = 120;
function applyToPlayer(p: PartyPlayback) {
  const info = player?.info();
  if (!player || !info || info.mediaId !== p.mediaId || info.ep !== p.ep) return;
  // Account for the time the message spent travelling.
  const pos = p.paused ? p.pos : p.pos + (rttMs / 2000) * p.rate;
  player.apply({ pos, paused: p.paused, rate: p.rate });
}

// ───────────── Shared state ─────────────
let peer: Peer | null = null;
let hostConn: Link | null = null; // guest → host
const guests = new Map<string, { conn: Link; member: PartyMember | null; times: number[] }>();
let relay: Relay | null = null;
let heartbeat: number | undefined;
let pinger: number | undefined;

function me(): PartyMember {
  const u = getState().auth?.user;
  return { id: peer?.id ?? '', name: cleanName(u?.name ?? getState().settings.partyName ?? 'Guest'), avatar: u?.avatar ?? undefined };
}
function addChat(m: ChatMsg) {
  set({ chat: [...snap.chat, m].slice(-80) });
}
function system(text: string) {
  addChat({ from: '', name: '', text, at: Date.now(), system: true });
}

export function leaveParty(reason = '') {
  clearInterval(heartbeat);
  clearInterval(pinger);
  try {
    for (const g of guests.values()) g.conn.close();
    hostConn?.close();
    peer?.destroy();
    relay?.close();
  } catch {
    /* already gone */
  }
  relay = null;
  guests.clear();
  hostConn = null;
  peer = null;
  key = null;
  pendingJump = null;
  set({ ...OFF, ...(reason ? { status: 'error', error: reason } : {}) });
}

async function importKey(k: string) {
  key = await crypto.subtle.importKey('raw', unb64u(k), 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function peerError(e: any) {
  const t = String(e?.type ?? '');
  if (t === 'peer-unavailable') return "Couldn't find that party. Check the code, or ask the host if the party is still on.";
  if (t === 'unavailable-id') return 'That party code is already in use. Try starting the party again.';
  if (t === 'network' || t === 'server-error' || t === 'socket-error') return "Couldn't reach the party service. Check your connection and try again.";
  if (t === 'browser-incompatible') return "This device can't run watch parties.";
  return String(e?.message ?? e ?? 'Watch party error');
}

// ───────────── Host ─────────────
export async function startParty(): Promise<void> {
  leaveParty();
  const code = makeCode();
  const room = await fromShortCode(code);
  set({ status: 'connecting', role: 'host', code, error: '' });
  // Guests reach the host directly when their networks allow it, and through the relay otherwise.
  const r = (relay = new Relay());
  const topics = await relayTopics(room);
  const relayLinks = new Map<string, RelayConn>();
  r.listen(topics.host, (m: any) => {
    const from = typeof m?.f === 'string' ? m.f.slice(0, 64) : '';
    if (!from || snap.role !== 'host') return;
    let link = relayLinks.get(from);
    if (m.k === 'open') {
      if (!link || !link.open) {
        link = new RelayConn(r, from, topics.guest(from), room);
        relayLinks.set(from, link);
        link.on('close', () => relayLinks.get(from) === link && relayLinks.delete(from));
        acceptGuest(link);
        link.markOpen();
      }
      link.sendRaw('open');
      return;
    }
    link?.receive(m);
  });
  const goLive = (id: string) => {
    if (snap.status === 'live') return;
    set({ status: 'live', myId: id, members: [{ ...me(), id, host: true }] });
    system('Party started. Tell your friends the code: it works from phones, tablets and PCs, on any network.');
    heartbeat = window.setInterval(() => void hostBroadcastNow(), HEARTBEAT_MS);
  };
  peer = new Peer(room, { debug: 0, config: RTC_CONFIG });
  peer.on('open', (id) => goLive(id));
  peer.on('error', async (e) => {
    if (snap.status === 'live' || snap.role !== 'host') return;
    // The direct-connection service is down or busy: the relay alone is enough.
    if (await r.whenReady(6000)) return goLive(room);
    leaveParty(peerError(e));
  });
  peer.on('disconnected', () => peer?.reconnect());
  // No answer from the direct service in a while: start on the relay anyway.
  setTimeout(() => {
    if (snap.status === 'connecting' && snap.role === 'host') void r.whenReady(4000).then((ok) => ok && goLive(room));
  }, 7000);
  peer.on('connection', (conn) => acceptGuest(conn as unknown as Link));
}

function acceptGuest(conn: Link) {
  {
    const g = { conn, member: null as PartyMember | null, times: [] as number[] };
    guests.set(conn.peer, g);
    const helloTimer = setTimeout(() => !g.member && conn.close(), HELLO_TIMEOUT);
    conn.on('data', async (raw) => {
      // Flood guard: more than 40 messages in 5 s gets you dropped.
      const now = Date.now();
      g.times = [...g.times.filter((t) => now - t < 5000), now];
      if (g.times.length > 40) return conn.close();
      const m = await open(raw);
      if (!m) return conn.close(); // not invited (wrong key) or tampered
      if (!g.member) {
        if (m.t !== 'hello') return conn.close();
        clearTimeout(helloTimer);
        const full = snap.members.length >= PARTY_MAX;
        if (full || snap.locked) {
          await sendTo(conn, { t: 'bye', reason: full ? 'The party is full (10 people).' : 'The host has locked the party.' });
          return setTimeout(() => conn.close(), 300);
        }
        g.member = { id: conn.peer, name: cleanName(m.name), avatar: /^https:\/\//.test(str(m.avatar, 500)) ? str(m.avatar, 500) : undefined };
        set({ members: [...snap.members, g.member] });
        system(`${g.member.name} joined`);
        await sendTo(conn, { t: 'welcome', members: snap.members, chat: snap.chat.slice(-20), locked: snap.locked });
        await hostBroadcastNow();
        return broadcast({ t: 'members', members: snap.members }, conn.peer);
      }
      switch (m.t) {
        case 'cmd': {
          if (!player) return;
          const pos = Math.max(0, num(m.pos));
          const paused = !!m.paused;
          const rate = Math.min(4, Math.max(0.25, num(m.rate, 1)));
          player.apply({ pos, paused, rate });
          const verb = m.action === 'pause' ? 'paused' : m.action === 'play' ? 'pressed play' : m.action === 'seek' ? 'skipped to ' + fmt(pos) : 'changed the speed';
          system(`${g.member.name} ${verb}`);
          broadcast({ t: 'note', text: `${g.member.name} ${verb}` }, conn.peer);
          return setTimeout(() => void hostBroadcastNow(), 150);
        }
        case 'chat': {
          const text = str(m.text, 300).trim();
          if (!text) return;
          const msg = { from: g.member.id, name: g.member.name, text, at: Date.now() };
          addChat(msg);
          return broadcast({ t: 'chat', msg });
        }
        case 'ping':
          return sendTo(conn, { t: 'pong', n: num(m.n) });
      }
    });
    conn.on('close', () => {
      clearTimeout(helloTimer);
      guests.delete(conn.peer);
      if (g.member) {
        set({ members: snap.members.filter((x) => x.id !== conn.peer) });
        system(`${g.member.name} left`);
        broadcast({ t: 'members', members: snap.members });
      }
    });
    conn.on('error', () => conn.close());
  }
}

async function sendTo(conn: Link, o: unknown) {
  if (!key || !conn.open) return;
  try {
    conn.send(await seal(o));
  } catch {
    /* closed meanwhile */
  }
}
async function broadcast(o: unknown, except?: string) {
  if (!key) return;
  const sealed = await seal(o);
  for (const [id, g] of guests) if (g.member && id !== except && g.conn.open) g.conn.send(sealed);
}

async function hostBroadcastNow() {
  if (snap.role !== 'host' || snap.status !== 'live') return;
  const info = player?.info();
  const r = player?.read();
  const playing = info && r ? { ...info, ...r } : null;
  set({ playing });
  await broadcast({ t: 'state', playing });
}

export function kickMember(id: string) {
  if (snap.role !== 'host') return;
  const g = guests.get(id);
  if (!g) return;
  void sendTo(g.conn, { t: 'bye', reason: 'The host removed you from the party.' }).then(() => setTimeout(() => g.conn.close(), 300));
}
export function setPartyLocked(locked: boolean) {
  if (snap.role !== 'host') return;
  set({ locked });
  system(locked ? 'Party locked: no one new can join.' : 'Party unlocked.');
  void broadcast({ t: 'locked', locked });
}

// ───────────── Guest ─────────────
export async function joinParty(code: string): Promise<void> {
  const parsed = normalizeCode(code);
  if (!parsed) throw new Error('Party codes are 6 letters and numbers, like K7M-4QP.');
  leaveParty();
  let room: string;
  if (parsed.v === 1) {
    await importKey(parsed.k);
    room = ROOM_PREFIX + parsed.room;
  } else room = await fromShortCode(parsed.code);
  set({ status: 'connecting', role: 'guest', code: parsed.v === 2 ? parsed.code : code.trim(), error: '' });
  const giveUp = setTimeout(() => snap.status === 'connecting' && leaveParty("Couldn't connect to the party. Check the code, and that the host still has the party open."), 45_000);
  const hello = () => void sendToHost({ t: 'hello', name: me().name, avatar: me().avatar });
  let viaRelay = false;
  let myId = 'g' + Math.random().toString(36).slice(2, 12);

  // 1) Direct connection (fastest), when both networks allow it.
  peer = new Peer({ debug: 0, config: RTC_CONFIG });
  peer.on('error', () => {
    /* the relay takes over */
  });
  peer.on('open', (id) => {
    if (viaRelay || snap.role !== 'guest') return;
    myId = id;
    set({ myId: id });
    const conn = peer!.connect(room, { reliable: true, serialization: 'json' });
    conn.on('open', () => {
      if (viaRelay || hostConn) return conn.close();
      hostConn = conn as unknown as Link;
      wireGuest(hostConn, giveUp);
      hello();
    });
  });

  // 2) The relay, if no direct connection opened in a few seconds (different networks, phone data, strict routers).
  const r = (relay = new Relay());
  const topics = await relayTopics(room);
  setTimeout(async () => {
    if (hostConn || snap.role !== 'guest' || snap.status !== 'connecting') return;
    viaRelay = true;
    await r.whenReady(10_000);
    if (hostConn || snap.role !== 'guest') return;
    set({ myId });
    const link = new RelayConn(r, 'host', topics.host, myId);
    r.listen(topics.guest(myId), (m: any) => link.receive(m));
    hostConn = link;
    wireGuest(link, giveUp);
    link.on('open', hello);
    // Knock until the host answers (it may still be connecting to the brokers).
    const knock = setInterval(() => {
      if (link.open || hostConn !== link || snap.status !== 'connecting') return clearInterval(knock);
      link.sendRaw('open');
    }, 2000);
    link.sendRaw('open');
  }, DIRECT_WAIT_MS);
}

function wireGuest(conn: Link, giveUp: ReturnType<typeof setTimeout>) {
  {
    conn.on('data', async (raw) => {
      const m = await open(raw);
      if (!m) return;
      switch (m.t) {
        case 'welcome':
          clearTimeout(giveUp);
          set({
            status: 'live',
            members: Array.isArray(m.members) ? m.members.slice(0, PARTY_MAX).map((x: any) => ({ id: str(x.id, 80), name: cleanName(x.name), avatar: str(x.avatar, 500) || undefined, host: !!x.host })) : [],
            chat: Array.isArray(m.chat) ? m.chat.slice(-20).map(cleanChat) : [],
            locked: !!m.locked,
          });
          system('You joined the party. The host controls what plays; anyone can pause or skip.');
          pinger = window.setInterval(() => void sendToHost({ t: 'ping', n: Date.now() }), 5000);
          return;
        case 'members':
          return set({ members: Array.isArray(m.members) ? m.members.slice(0, PARTY_MAX).map((x: any) => ({ id: str(x.id, 80), name: cleanName(x.name), avatar: str(x.avatar, 500) || undefined, host: !!x.host })) : [] });
        case 'state':
          return onRemotePlayback(cleanPlayback(m.playing));
        case 'chat':
          return addChat(cleanChat(m.msg));
        case 'note':
          return system(str(m.text, 120));
        case 'locked':
          return set({ locked: !!m.locked });
        case 'pong':
          rttMs = Math.min(3000, Math.max(10, Date.now() - num(m.n)));
          return;
        case 'bye':
          return leaveParty(str(m.reason, 200) || 'You left the party.');
      }
    });
    conn.on('close', () => {
      // A retry replaced this connection: not the end of anything.
      if (hostConn !== conn || snap.role !== 'guest') return;
      if (snap.status === 'live') leaveParty('The party ended (the host left).');
    });
  }
}
function cleanChat(c: any): ChatMsg {
  return { from: str(c?.from, 80), name: cleanName(c?.name), text: str(c?.text, 300), at: num(c?.at, Date.now()), system: !!c?.system };
}
async function sendToHost(o: unknown) {
  if (hostConn) await sendTo(hostConn, o);
}

export function sendChat(text: string) {
  const t = text.trim().slice(0, 300);
  if (!t || snap.status !== 'live') return;
  if (snap.role === 'host') {
    const msg = { from: snap.myId, name: me().name, text: t, at: Date.now() };
    addChat(msg);
    void broadcast({ t: 'chat', msg });
  } else void sendToHost({ t: 'chat', text: t });
}

// Guests follow the host to whatever episode is playing.
let opening = '';
async function onRemotePlayback(p: PartyPlayback | null) {
  set({ playing: p });
  if (!p) return;
  const info = player?.info();
  if (info && info.mediaId === p.mediaId && info.ep === p.ep) return applyToPlayer(p);
  const k = `${p.mediaId}:${p.ep}`;
  if (opening === k) return;
  opening = k;
  try {
    await openForGuest(p);
  } finally {
    setTimeout(() => opening === k && (opening = ''), 4000);
  }
}

/** Set when the guest has to pick a source first; the episode list jumps to it once loaded. */
let pendingJump: { mediaId: number; ep: number } | null = null;
export function takePartyJump(mediaId: number): number | null {
  if (!pendingJump || pendingJump.mediaId !== mediaId) return null;
  const ep = pendingJump.ep;
  pendingJump = null;
  return ep;
}

async function openForGuest(p: PartyPlayback) {
  const s = getState();
  const usable = (id?: string) => !!id && !!s.installed[id] && !s.disabledExts.includes(id);
  let extId: string | undefined;
  let itemId: string | undefined;
  if (usable(p.extId) && p.itemId) {
    extId = p.extId;
    itemId = p.itemId;
  } else {
    // Use the source you already matched this title on.
    const preferred = s.preferredSource[String(p.mediaId)];
    const keys = Object.keys(s.mappings).filter((k) => k.startsWith(`${p.mediaId}:`));
    const pick = keys.find((k) => k === `${p.mediaId}:${preferred}` && usable(preferred)) ?? keys.find((k) => usable(k.slice(String(p.mediaId).length + 1)));
    if (pick) {
      extId = pick.slice(String(p.mediaId).length + 1);
      itemId = s.mappings[pick].itemId;
    }
  }
  if (!extId || !itemId) {
    pendingJump = { mediaId: p.mediaId, ep: p.ep };
    navigate({ name: 'anime', id: p.mediaId });
    toast(`Party: pick a source for ${p.title}. Lumina jumps to episode ${p.ep} once it's found.`);
    return;
  }
  try {
    const eps = [...((await sourceEpisodes(extId, itemId, s.settings.audio)) ?? [])].sort((a, b) => a.number - b.number);
    const index = eps.findIndex((e) => e.number === p.ep);
    if (index < 0) throw new Error(`episode ${p.ep} isn't on ${s.installed[extId]?.name ?? 'your source'}`);
    openPlayer({ kind: 'online', mediaId: p.mediaId, malId: p.malId, title: p.title, cover: p.cover, totalEpisodes: p.total, extId, itemId, episodes: eps, index });
  } catch (e: any) {
    pendingJump = { mediaId: p.mediaId, ep: p.ep };
    navigate({ name: 'anime', id: p.mediaId });
    toast(`Party: couldn't open it automatically (${e.message}). Pick another source.`, 'error');
  }
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
