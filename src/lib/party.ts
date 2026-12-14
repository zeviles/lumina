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
import { profilePic, safeAvatar } from './profile';
import { useSyncExternalStore } from 'react';
import { getState, subscribeState, updateSettings } from '../state';
import { openPlayer, navigate } from '../nav';
import { findMapping, sourceEpisodes } from './extensions';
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
  /** Sub or Dub: the whole party watches the same one. */
  audio?: 'sub' | 'dub';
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
    audio: p.audio === 'dub' ? 'dub' : p.audio === 'sub' ? 'sub' : undefined,
  };
}

// ───────────── Sub / Dub for everyone ─────────────
/** The audio this guest had before the party changed it (put back when they leave), if they didn't pick one since. */
let audioBefore: 'sub' | 'dub' | null = null;
/** Set while the party itself switches this device's audio (so it isn't taken for the user's choice). */
let applyingAudio = false;
/** When this guest last switched it themselves: a state the host sent before it arrived must not switch it back. */
let audioPickedAt = 0;
let unwatchAudio: (() => void) | null = null;
function watchAudio() {
  unwatchAudio?.();
  let last = getState().settings.audio;
  unwatchAudio = subscribeState(() => {
    const a = getState().settings.audio;
    if (a === last) return;
    last = a;
    if (snap.status !== 'live' || applyingAudio) return;
    const label = a === 'dub' ? 'Dub' : 'Sub';
    if (snap.role === 'host') {
      system(`You switched everyone to ${label}`);
      void broadcast({ t: 'note', text: `The host switched to ${label}` });
      void hostBroadcastNow();
    } else if (hostConn) {
      audioBefore = null; // their own choice now: kept after the party
      audioPickedAt = Date.now();
      sendReliable(hostConn, { t: 'cmd', action: 'audio', audio: a });
    }
  });
}
/** Guests: use the party's Sub / Dub. */
function matchAudio(a?: 'sub' | 'dub') {
  const mine = getState().settings.audio;
  if (!a || a === mine || Date.now() - audioPickedAt < 4000) return;
  if (audioBefore == null) audioBefore = mine;
  applyingAudio = true;
  try {
    updateSettings({ audio: a });
  } finally {
    applyingAudio = false;
  }
  system(`Switched to ${a === 'dub' ? 'Dub' : 'Sub'} to match the party`);
}
function stopAudio() {
  unwatchAudio?.();
  unwatchAudio = null;
  if (audioBefore && audioBefore !== getState().settings.audio) {
    applyingAudio = true;
    updateSettings({ audio: audioBefore });
    applyingAudio = false;
  }
  audioBefore = null;
}

// ───────────── Player link ─────────────
/** The open player registers itself so the party can read and steer it. */
export interface PartyPlayerHandle {
  info(): Omit<PartyPlayback, 'pos' | 'paused' | 'rate'> | null;
  read(): { pos: number; paused: boolean; rate: number } | null;
  apply(p: { pos: number; paused: boolean; rate: number }): void;
  /** Enough of the video is loaded to start playing smoothly. */
  ready?(): boolean;
  /** Playing but not moving: out of video to show (a real stall, not just a short buffer). */
  stuck?(): boolean;
}
let player: PartyPlayerHandle | null = null;
let hostEpKey = '';
export function attachPartyPlayer(h: PartyPlayerHandle | null) {
  player = h;
  if (!h) return;
  const info = h.info();
  const key = info ? `${info.mediaId}:${info.ep}` : '';
  if (snap.role === 'host') {
    // A new episode: hold everyone at the start until they have it loaded, then start together.
    if (key && key !== hostEpKey) {
      hostEpKey = key;
      openGate(key);
    }
    void hostBroadcastNow();
  } else if (snap.role === 'guest') {
    if (snap.playing) applyToPlayer(snap.playing);
    watchReady();
  }
}

// ───────────── Reliable delivery and a shared clock ─────────────
// Playback messages are numbered. The other side confirms each one (ack); one that isn't confirmed is sent
// again, a copy that arrives twice is ignored, and an older state that arrives after a newer one is dropped.
// Every message is also sealed with AES-GCM, so one that was changed on the way fails to open at all.
let seqN = 0;
const pendingAcks = new Map<string, number>();
function sendReliable(conn: Link, o: Record<string, unknown>) {
  const seq = ++seqN;
  const msg = { ...o, seq };
  const k = `${conn.peer}:${seq}`;
  const attempt = (tries: number) => {
    void sendTo(conn, msg);
    pendingAcks.set(
      k,
      window.setTimeout(() => {
        if (!pendingAcks.has(k)) return;
        if (tries >= 4 || !conn.open) return void pendingAcks.delete(k);
        attempt(tries + 1);
      }, 1200),
    );
  };
  attempt(1);
}
function gotAck(conn: Link, seq: number) {
  const k = `${conn.peer}:${seq}`;
  clearTimeout(pendingAcks.get(k));
  pendingAcks.delete(k);
}
const seenSeq = new Map<string, Set<number>>();
/** Confirms a numbered message and says whether it is new. */
function firstTime(conn: Link, m: any): boolean {
  if (typeof m?.seq !== 'number') return true;
  void sendTo(conn, { t: 'ack', seq: m.seq });
  let s = seenSeq.get(conn.peer);
  if (!s) seenSeq.set(conn.peer, (s = new Set()));
  if (s.has(m.seq)) return false;
  s.add(m.seq);
  if (s.size > 300) s.delete(s.values().next().value!);
  return true;
}
async function broadcastReliable(o: Record<string, unknown>, except?: string) {
  for (const [id, g] of guests) if (g.member && id !== except && g.conn.open) sendReliable(g.conn, o);
}

/** Guests: the host's clock minus ours, measured with pings (the fastest round trips are trusted most). */
let clockOffset = 0;
let bestRtt = Infinity;
const hostNow = () => Date.now() + (snap.role === 'guest' ? clockOffset : 0);
function clockSample(sentAt: number, hostAt: number) {
  const now = Date.now();
  const rtt = now - sentAt;
  if (!(rtt >= 0) || !(hostAt > 0)) return;
  const sample = hostAt + rtt / 2 - now;
  bestRtt *= 1.05; // let the best round trip age, so a network change is picked up
  if (rtt <= bestRtt) {
    bestRtt = rtt;
    clockOffset = sample;
  } else if (rtt < bestRtt * 2) clockOffset = clockOffset * 0.8 + sample * 0.2;
}

// ───────────── Starting together ─────────────
let gate: { key: string; ready: Set<string>; until: number; timer: number; openedAt: number } | null = null;
function closeGate() {
  if (gate) clearInterval(gate.timer);
  gate = null;
}
function openGate(key: string) {
  closeGate();
  // A new episode: everyone gets a fresh chance to be waited for.
  stallHistory.clear();
  toldSlow.clear();
  if (snap.status !== 'live' || ![...guests.values()].some((g) => g.member)) return;
  gate = { key, ready: new Set(), until: Date.now() + 15_000, timer: window.setInterval(gateTick, 300), openedAt: Date.now() };
  system('Waiting for everyone to load the episode so you all start together…');
}
function gateTick() {
  if (!gate) return;
  const info = player?.info();
  const r = player?.read();
  if (!player || !info || !r || `${info.mediaId}:${info.ep}` !== gate.key) return closeGate();
  if (!r.paused) player.apply({ pos: r.pos, paused: true, rate: r.rate }); // hold at the start meanwhile
  const members = [...guests.entries()].filter(([, g]) => g.member).map(([id]) => id);
  const everyone = members.every((id) => gate!.ready.has(id)) && (player.ready?.() ?? true);
  if (everyone || Date.now() > gate.until) startTogether(!everyone);
}
const LEAD_MS = 1200;
function startTogether(someoneLate: boolean) {
  const g = gate;
  closeGate();
  const r = player?.read();
  if (!g || !r || !player) return;
  const startAt = Date.now() + LEAD_MS;
  void broadcastReliable({ t: 'go', key: g.key, pos: r.pos, rate: r.rate, startAt });
  window.setTimeout(() => {
    player?.apply({ pos: r.pos, paused: false, rate: r.rate });
    window.setTimeout(() => void hostBroadcastNow(), 400);
  }, LEAD_MS);
  system(someoneLate ? 'Starting now. Anyone still loading catches up in a moment.' : "Everyone's loaded. Starting together.");
}

// ───────────── Waiting for everyone ─────────────
// Someone's video buffering (a slow connection, a jump) would leave them behind while the others play on.
// So the whole party pauses until everyone's ready, then starts again together: nobody is ahead or behind.
/** Who is buffering right now (host side): member id ('host' for the host) → name. */
const stalled = new Map<string, string>();
/** The party is paused because someone is buffering (not because someone pressed pause). */
let holding = false;
let holdTimer: number | undefined;
/** Longest the party waits for one person: after this it goes on, and they catch up on their own. */
const HOLD_MAX_MS = 12_000;
/** One person holding the party up this often (within STALL_WINDOW_MS) has a slow link: the party plays on. */
const STALL_LIMIT = 2;
const STALL_WINDOW_MS = 120_000;
const stallHistory = new Map<string, number[]>();
const toldSlow = new Set<string>();
const curKey = () => {
  const i = player?.info();
  return i ? `${i.mediaId}:${i.ep}` : '';
};
function hostStall(id: string, name: string, key: string) {
  if (snap.role !== 'host' || gate || key !== curKey() || !player) return;
  // Pausing everyone again and again for one slow connection is worse than letting that person catch up.
  const now = Date.now();
  const past = (stallHistory.get(id) ?? []).filter((t) => now - t < STALL_WINDOW_MS);
  if (past.length >= STALL_LIMIT) {
    if (!toldSlow.has(id)) {
      toldSlow.add(id);
      const text = id === 'host' ? "The host's connection is slow: the party keeps playing." : `${name}'s connection is slow: the party keeps playing and they catch up.`;
      system(text);
      void broadcast({ t: 'note', text });
    }
    return;
  }
  stallHistory.set(id, [...past, now]);
  stalled.set(id, name);
  const r = player.read();
  if (holding || !r || r.paused) return;
  holding = true;
  player.apply({ pos: r.pos, paused: true, rate: r.rate });
  const text = id === 'host' ? 'Waiting for the host to load…' : `Waiting for ${name} to load…`;
  system(text);
  void broadcast({ t: 'note', text });
  void hostBroadcastNow();
  clearTimeout(holdTimer);
  holdTimer = window.setTimeout(() => {
    if (!holding) return;
    stalled.clear();
    resumeTogether();
  }, HOLD_MAX_MS);
}
function hostUnstall(id: string) {
  if (!stalled.delete(id)) return;
  if (holding && !stalled.size) resumeTogether();
}
/** Ends a hold: everyone presses play at the same moment (like the start of an episode). */
function resumeTogether() {
  clearTimeout(holdTimer);
  holding = false;
  const key = curKey();
  const r = player?.read();
  if (!r || !player || !key) return;
  const startAt = Date.now() + LEAD_MS;
  void broadcastReliable({ t: 'go', key, pos: r.pos, rate: r.rate, startAt });
  window.setTimeout(() => {
    player?.apply({ pos: r.pos, paused: false, rate: r.rate });
    window.setTimeout(() => void hostBroadcastNow(), 400);
  }, LEAD_MS);
}
/** Someone pressed play or pause themselves: that decides, the hold is over. */
function endHold() {
  clearTimeout(holdTimer);
  holding = false;
  stalled.clear();
}

/**
 * Every device watches its own video: a real stall (playing, but out of video) for more than a moment is
 * reported to the host; it's over once a few seconds are loaded ahead again. A short buffer that still plays
 * isn't a stall (counting it as one paused the whole party over and over on slower connections).
 */
let stallWatch: number | undefined;
let stallSince = 0;
let stallSent = '';
const STALL_REPORT_MS = 2000;
function watchStalls() {
  clearInterval(stallWatch);
  stallSince = 0;
  stallSent = '';
  stallWatch = window.setInterval(() => {
    if (snap.status !== 'live') return clearInterval(stallWatch);
    const r = player?.read();
    const key = curKey();
    if (!player || !r || !key || gate) return;
    if (stallSent && stallSent !== key) stallSent = ''; // a new episode: the old stall is over
    if (!stallSent) {
      const stuck = !r.paused && (player.stuck ? player.stuck() : !(player.ready?.() ?? true));
      if (!stuck) return void (stallSince = 0);
      if (!stallSince) stallSince = Date.now();
      if (Date.now() - stallSince < STALL_REPORT_MS) return;
      stallSent = key;
      if (snap.role === 'host') hostStall('host', 'the host', key);
      else if (hostConn) sendReliable(hostConn, { t: 'stall', key });
    } else if (player.ready?.() ?? true) {
      const k = stallSent;
      stallSent = '';
      stallSince = 0;
      if (snap.role === 'host') hostUnstall('host');
      else if (hostConn) sendReliable(hostConn, { t: 'unstall', key: k });
    }
  }, 400);
}

/** Guests: tell the host once this episode can play smoothly. */
let readyPoll: number | undefined;
let readySent = '';
function watchReady() {
  clearInterval(readyPoll);
  readyPoll = window.setInterval(() => {
    const info = player?.info();
    if (!player || !info || snap.role !== 'guest') return clearInterval(readyPoll);
    const key = `${info.mediaId}:${info.ep}`;
    if (readySent === key || !(player.ready?.() ?? true)) return;
    readySent = key;
    if (hostConn) sendReliable(hostConn, { t: 'ready', key });
    clearInterval(readyPoll);
  }, 300);
}
/** Guests: the host said when to press play (on the host's clock). */
function onGo(m: any) {
  const info = player?.info();
  if (!player || !info || `${info.mediaId}:${info.ep}` !== str(m.key, 200)) return;
  const rate = Math.min(4, Math.max(0.25, num(m.rate, 1)));
  const wait = num(m.startAt) - hostNow();
  const pos = Math.max(0, num(m.pos));
  if (wait > 0) {
    player.apply({ pos, paused: true, rate });
    window.setTimeout(() => player?.apply({ pos, paused: false, rate }), Math.min(wait, 5000));
  } else player.apply({ pos: pos + (-wait / 1000) * rate, paused: false, rate });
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
  if (action === 'play' || action === 'pause') endHold();
  if (snap.role === 'host') {
    // Pressing play while everyone is loading: start now.
    // (The first seconds are the player starting by itself: that is held, not a press.)
    if (gate && action === 'play') {
      if (Date.now() - gate.openedAt > 4000) return startTogether(true);
      return;
    }
    void hostBroadcastNow();
  } else if (hostConn) sendReliable(hostConn, { t: 'cmd', action, pos: r.pos, paused: r.paused, rate: r.rate });
}

let rttMs = 120;
let nudgeTimer: number | undefined;
/** Direction of the speed-up / slow-down in progress (0: none). */
let nudging = 0;
/** No second jump within this long of the last one (a jump makes the video buffer, which looks like drift). */
let lastJump = 0;
const JUMP_COOLDOWN_MS = 8000;
/** Further off than this: jump. Less: catch up by playing slightly faster or slower. */
const JUMP_S = 3;
/** Closer than this counts as together (nothing is done). */
const TOGETHER_S = 0.4;
function endNudge(rate: number) {
  clearTimeout(nudgeTimer);
  nudgeTimer = undefined;
  if (!nudging) return;
  nudging = 0;
  const now = player?.read();
  if (now) player!.apply({ pos: now.pos, paused: now.paused, rate });
}
function applyToPlayer(p: PartyPlayback, travelMs = rttMs / 2) {
  const info = player?.info();
  if (!player || !info || info.mediaId !== p.mediaId || info.ep !== p.ep) return;
  // Account for the time the message spent travelling.
  const pos = p.paused ? p.pos : p.pos + (travelMs / 1000) * p.rate;
  const r = player.read();
  if (!r || p.paused || r.paused) {
    // Pause, play and the spot to start from: follow exactly.
    endNudge(p.rate);
    if (r && !p.paused && r.paused) lastJump = Date.now();
    player.apply({ pos, paused: p.paused, rate: p.rate });
    return;
  }
  const drift = pos - r.pos;
  const off = Math.abs(drift);
  // Still loading here: a jump would only make it load again (the stutter loop). Let it catch up by itself,
  // unless it's far behind.
  const loading = !(player.ready?.() ?? true);
  if (loading && off < 10) return;
  if (off <= TOGETHER_S) return endNudge(p.rate);
  if (off <= JUMP_S || Date.now() - lastJump < JUMP_COOLDOWN_MS) {
    // A little off: play 5% faster or slower until together, without jumping. A correction already running
    // the right way is left alone (restarting it every heartbeat made the sound wobble).
    const dir = drift > 0 ? 1 : -1;
    if (nudging === dir) return;
    clearTimeout(nudgeTimer);
    nudging = dir;
    // Small drift: 3% (hard to hear). Bigger: 6% to close it sooner.
    const step = off < 1.5 ? 0.03 : 0.06;
    player.apply({ pos: r.pos, paused: false, rate: p.rate * (1 + dir * step) });
    nudgeTimer = window.setTimeout(() => endNudge(p.rate), Math.min(30_000, (off / step) * 1000 + 500));
    return;
  }
  // Far off: jump once, then give the video time to settle before judging again.
  endNudge(p.rate);
  lastJump = Date.now();
  player.apply({ pos, paused: false, rate: p.rate });
}

// ───────────── Shared state ─────────────
let peer: Peer | null = null;
let hostConn: Link | null = null; // guest → host
const guests = new Map<string, { conn: Link; member: PartyMember | null; times: number[]; heard: number }>();
let relay: Relay | null = null;
let heartbeat: number | undefined;
let pinger: number | undefined;

/** This install of Lumina, the same every time (a second window or a reconnect is recognised as the same person). */
function partyUid(): string {
  let id = localStorage.getItem('lumina.partyUid');
  if (!id) localStorage.setItem('lumina.partyUid', (id = 'u' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36)));
  return id;
}
/** Guests (host side): who each connection is, to keep one seat per person. */
const guestIds = new Map<string, { uid: string; acct: number }>();
/** Guest side: when the host was last heard from, and whether a reconnect is under way. */
let lastHeard = 0;
let rejoining = false;

function me(): PartyMember {
  const u = getState().auth?.user;
  return { id: peer?.id ?? '', name: cleanName(u?.name ?? getState().settings.partyName ?? 'Guest'), avatar: safeAvatar(profilePic()) };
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
  clearInterval(stallWatch);
  stallHistory.clear();
  toldSlow.clear();
  endHold();
  stopAudio();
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
  closeGate();
  clearInterval(readyPoll);
  clearTimeout(nudgeTimer);
  for (const t of pendingAcks.values()) clearTimeout(t);
  pendingAcks.clear();
  seenSeq.clear();
  hostEpKey = '';
  guestIds.clear();
  readySent = '';
  lastStateSent = 0;
  clockOffset = 0;
  bestRtt = Infinity;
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
    watchStalls();
    watchAudio();
    system('Party started. Tell your friends the code: it works from phones, tablets and PCs, on any network.');
    heartbeat = window.setInterval(() => {
      // A guest pings every few seconds: one silent for this long has gone (closed the app, lost the network)
      // without the connection saying so. Its seat is freed; it rejoins by itself if it is still there.
      for (const g of guests.values()) if (g.member && Date.now() - g.heard > 35_000) g.conn.close();
      void hostBroadcastNow();
    }, HEARTBEAT_MS);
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
    const g = { conn, member: null as PartyMember | null, times: [] as number[], heard: Date.now() };
    guests.set(conn.peer, g);
    const helloTimer = setTimeout(() => !g.member && conn.close(), HELLO_TIMEOUT);
    conn.on('data', async (raw) => {
      // Flood guard: more than 40 messages in 5 s gets you dropped.
      const now = Date.now();
      g.times = [...g.times.filter((t) => now - t < 5000), now];
      if (g.times.length > 80) return conn.close();
      const m = await open(raw);
      if (!m) return conn.close(); // not invited (wrong key) or tampered
      g.heard = Date.now();
      if (!g.member) {
        if (m.t !== 'hello') return conn.close();
        clearTimeout(helloTimer);
        const full = snap.members.length >= PARTY_MAX;
        if (full || snap.locked) {
          await sendTo(conn, { t: 'bye', reason: full ? 'The party is full (10 people).' : 'The host has locked the party.' });
          return setTimeout(() => conn.close(), 300);
        }
        const uid = str(m.uid, 64);
        const acct = num(m.acct);
        if (uid && uid === partyUid()) {
          await sendTo(conn, { t: 'bye', reason: "You're already the host of this party on this device." });
          return setTimeout(() => conn.close(), 300);
        }
        // The same person again (a second window, the same account on another device, or a reconnect whose old
        // connection hasn't timed out yet): the new connection takes the seat, the old one is closed.
        for (const [id, who] of guestIds) {
          if (id === conn.peer) continue;
          if ((uid && who.uid === uid) || (acct && who.acct === acct)) {
            const old = guests.get(id);
            guestIds.delete(id);
            if (old) {
              const sameDevice = uid && who.uid === uid;
              if (!sameDevice) await sendTo(old.conn, { t: 'bye', reason: 'You joined this party from another device, so this one left.' });
              old.member = null; // leaves quietly: the new connection is the same person
              guests.delete(id);
              set({ members: snap.members.filter((x) => x.id !== id) });
              setTimeout(() => old.conn.close(), 300);
            }
          }
        }
        guestIds.set(conn.peer, { uid, acct });
        g.member = { id: conn.peer, name: cleanName(m.name), avatar: safeAvatar(m.avatar) };
        const back = !!m.again;
        set({ members: [...snap.members.filter((x) => x.id !== conn.peer), g.member] });
        system(back ? `${g.member.name} reconnected` : `${g.member.name} joined`);
        await sendTo(conn, { t: 'welcome', members: snap.members, chat: snap.chat.slice(-20), locked: snap.locked });
        await hostBroadcastNow();
        return broadcast({ t: 'members', members: snap.members }, conn.peer);
      }
      if (m.t === 'ack') return gotAck(conn, num(m.seq));
      if (!firstTime(conn, m)) return;
      switch (m.t) {
        case 'ready':
          if (gate && str(m.key, 200) === gate.key) gate.ready.add(conn.peer);
          return;
        case 'stall':
          return hostStall(conn.peer, g.member.name, str(m.key, 200));
        case 'unstall':
          return hostUnstall(conn.peer);
        case 'cmd': {
          if (m.action === 'audio') {
            const a = m.audio === 'dub' ? 'dub' : 'sub';
            if (a === getState().settings.audio) return;
            applyingAudio = true;
            updateSettings({ audio: a });
            applyingAudio = false;
            const text = `${g.member.name} switched everyone to ${a === 'dub' ? 'Dub' : 'Sub'}`;
            system(text);
            broadcast({ t: 'note', text }, conn.peer);
            return void hostBroadcastNow();
          }
          if (!player) return;
          if (m.action === 'play' || m.action === 'pause') endHold();
          // While everyone loads, a guest's player starting by itself is put back on hold.
          if (gate) return void hostBroadcastNow();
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
          return sendTo(conn, { t: 'pong', n: num(m.n), h: Date.now() });
      }
    });
    conn.on('close', () => {
      clearTimeout(helloTimer);
      if (guests.get(conn.peer) !== g) return; // replaced by a newer connection of the same person
      guests.delete(conn.peer);
      guestIds.delete(conn.peer);
      hostUnstall(conn.peer);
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
  const playing = info && r ? { ...info, ...r, audio: getState().settings.audio } : null;
  set({ playing });
  // `sent` is on the host's clock: guests work out exactly how long it was on the way.
  await broadcastReliable({ t: 'state', playing, sent: Date.now(), gate: !!gate });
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
export async function joinParty(code: string, again = false): Promise<void> {
  const parsed = normalizeCode(code);
  if (!parsed) throw new Error('Party codes are 6 letters and numbers, like K7M-4QP.');
  const keepChat = again ? snap.chat : [];
  // Reconnecting: the party's Sub / Dub stays (putting yours back and switching again would reload the video).
  const keepAudio = again ? audioBefore : null;
  if (again) audioBefore = null;
  leaveParty();
  if (again) audioBefore = keepAudio;
  lastHeard = Date.now();
  if (keepChat.length) set({ chat: keepChat });
  let room: string;
  if (parsed.v === 1) {
    await importKey(parsed.k);
    room = ROOM_PREFIX + parsed.room;
  } else room = await fromShortCode(parsed.code);
  set({ status: 'connecting', role: 'guest', code: parsed.v === 2 ? parsed.code : code.trim(), error: '' });
  const failText = again
    ? 'Lost the connection to the party, and the host is no longer answering. They may have ended it.'
    : 'No party found with that code. Check it, and that the host still has the party open.';
  const giveUp = setTimeout(() => snap.status === 'connecting' && snap.role === 'guest' && leaveParty(failText), again ? 30_000 : 25_000);
  const hello = () => void sendToHost({ t: 'hello', name: me().name, avatar: me().avatar, uid: partyUid(), acct: getState().auth?.user?.id ?? 0, again });
  /** The party service answered that no party has this code: if the relay doesn't find it either, say so soon. */
  let noRoom = false;
  let viaRelay = false;
  let myId = 'g' + Math.random().toString(36).slice(2, 12);

  // 1) Direct connection (fastest), when both networks allow it.
  peer = new Peer({ debug: 0, config: RTC_CONFIG });
  peer.on('error', (e: any) => {
    // The relay takes over. But "no such party" from the service means the code is most likely wrong.
    if (String(e?.type ?? '') === 'peer-unavailable') noRoom = true;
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
    let knocks = 0;
    const knock = setInterval(() => {
      if (link.open || hostConn !== link || snap.status !== 'connecting') return clearInterval(knock);
      // Nobody has answered on either path and the service said there's no such party: the code is wrong.
      if (noRoom && ++knocks >= 4 && !again) {
        clearInterval(knock);
        clearTimeout(giveUp);
        return leaveParty(failText);
      }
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
      if (hostConn === conn) lastHeard = Date.now();
      if (m.t === 'ack') return gotAck(conn, num(m.seq));
      if (!firstTime(conn, m)) return;
      switch (m.t) {
        case 'go':
          return onGo(m);
        case 'welcome':
          clearTimeout(giveUp);
          set({
            status: 'live',
            members: Array.isArray(m.members) ? m.members.slice(0, PARTY_MAX).map((x: any) => ({ id: str(x.id, 80), name: cleanName(x.name), avatar: safeAvatar(x.avatar), host: !!x.host })) : [],
            chat: Array.isArray(m.chat) ? m.chat.slice(-20).map(cleanChat) : [],
            locked: !!m.locked,
          });
          if (!rejoining) system('You joined the party. The host controls what plays; anyone can pause or skip.');
          else system('Reconnected to the party.');
          rejoining = false;
          lastHeard = Date.now();
          pinger = window.setInterval(() => {
            // The host sends something every few seconds. Silence means the connection died without saying so
            // (a network change, a sleeping laptop): join again, which puts this device back in sync.
            if (snap.status === 'live' && snap.role === 'guest' && Date.now() - lastHeard > 16_000) return void rejoinParty();
            void sendToHost({ t: 'ping', n: Date.now() });
          }, 4000);
          watchStalls();
          watchAudio();
          return;
        case 'members':
          return set({ members: Array.isArray(m.members) ? m.members.slice(0, PARTY_MAX).map((x: any) => ({ id: str(x.id, 80), name: cleanName(x.name), avatar: safeAvatar(x.avatar), host: !!x.host })) : [] });
        case 'state': {
          // A state older than one already applied (resent, or overtaken on the way) is out of date.
          const sent = num(m.sent);
          if (sent && sent < lastStateSent) return;
          if (sent) lastStateSent = sent;
          const travel = sent ? Math.min(3000, Math.max(0, hostNow() - sent)) : undefined;
          return onRemotePlayback(cleanPlayback(m.playing), travel);
        }
        case 'chat':
          return addChat(cleanChat(m.msg));
        case 'note':
          return system(str(m.text, 120));
        case 'locked':
          return set({ locked: !!m.locked });
        case 'pong':
          rttMs = Math.min(3000, Math.max(10, Date.now() - num(m.n)));
          clockSample(num(m.n), num(m.h));
          return;
        case 'bye':
          rejoining = false;
          return leaveParty(str(m.reason, 200) || 'You left the party.');
      }
    });
    conn.on('close', () => {
      // A retry replaced this connection: not the end of anything.
      if (hostConn !== conn || snap.role !== 'guest') return;
      // A dropped connection isn't the end of the party: try to get back in (it says so if the host has gone).
      if (snap.status === 'live') void rejoinParty();
    });
  }
}
/** Guests: the connection to the host dropped. Join the same party again, keeping the chat. */
async function rejoinParty() {
  if (rejoining || snap.role !== 'guest' || !snap.code) return;
  rejoining = true;
  const code = snap.code;
  system('Lost the connection to the host: reconnecting…');
  try {
    await joinParty(code, true);
  } catch (e: any) {
    rejoining = false;
    leaveParty(String(e?.message ?? e));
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
let lastStateSent = 0;
async function onRemotePlayback(p: PartyPlayback | null, travelMs?: number) {
  set({ playing: p });
  if (!p) return;
  matchAudio(p.audio);
  const info = player?.info();
  if (info && info.mediaId === p.mediaId && info.ep === p.ep) return applyToPlayer(p, travelMs);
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
    const exts = [...new Set(Object.keys(s.mappings).filter((k) => k.startsWith(`${p.mediaId}:`)).map((k) => k.split(':')[1]))];
    const order = [preferred, ...exts].filter((e): e is string => !!e && usable(e));
    for (const e of order) {
      const m = findMapping(s.mappings, p.mediaId, e) ?? findMapping(s.mappings, p.mediaId, e, s.settings.audio === 'dub' ? 'sub' : 'dub');
      if (m) {
        extId = e;
        itemId = m.itemId;
        break;
      }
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
