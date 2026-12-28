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
//   - The host is in charge: max 10 people, can lock the room and remove people. When the host leaves or vanishes,
//     the next person to have joined leads the party; only "End party" ends it for everyone.
//   - Each person's AniList is updated by their own Lumina (their own account), as with normal watching.
import type Peer from 'peerjs';
import { profilePic, safeAvatar } from './profile';
import { useSyncExternalStore } from 'react';
import { getState, isExtOff, subscribeState, updateSettings } from '../state';
import { openPlayer, navigate } from '../nav';
import { findMapping, sourceEpisodes } from './extensions';
import { toast } from './toast';
import { hostMoved, nextMove } from './partySync';
import { Relay, RelayConn, relayTopics, wrap } from './relay';

/** A link to another person: a direct WebRTC connection, or the relay when a direct one isn't possible. */
type Link = {
  peer: string;
  open: boolean;
  send(d: unknown): void;
  close(): void;
  on(ev: 'open' | 'data' | 'close' | 'error', fn: (x?: any) => void): unknown;
};
/** How long a guest waits for a direct connection before using the relay. */
const DIRECT_WAIT_MS = 2500;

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
  /** The same person after a reconnect (a hash that only means something in this party). */
  seat?: string;
  /** Their connection dropped; their place is kept for a few minutes. */
  away?: boolean;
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
  /** This device lost the party for the moment and is getting back in. */
  lost: boolean;
  error: string;
}

const OFF: PartySnapshot = { status: 'off', role: null, code: '', myId: '', members: [], chat: [], playing: null, locked: false, lost: false, error: '' };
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
  ready?(seconds?: number): boolean;
  /** Playing but not moving: out of video to show (a real stall, not just a short buffer). */
  stuck?(): boolean;
  /** Seconds loaded after the current spot. */
  ahead?(): number;
  /** Whether that spot (and a few seconds after it) is already loaded. */
  has?(pos: number): boolean;
  /** The connection can't keep up: use a lower quality from here on. */
  ease?(): void;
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
    // The last state may be minutes old (rejoining after closing the player): count the time since it was sent.
    if (snap.playing) applyToPlayer(snap.playing, heardFrom ? Math.max(0, Date.now() - heardFrom) : undefined);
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
  gate = { key, ready: new Set(), until: Date.now() + 25_000, timer: window.setInterval(gateTick, 300), openedAt: Date.now() };
  system('Waiting for everyone to load the episode so you all start together…');
}
function gateTick() {
  if (!gate) return;
  const info = player?.info();
  const r = player?.read();
  if (!player || !info || !r || `${info.mediaId}:${info.ep}` !== gate.key) return closeGate();
  if (!r.paused) player.apply({ pos: r.pos, paused: true, rate: r.rate }); // hold at the start meanwhile
  const members = [...guests.entries()].filter(([, g]) => g.member).map(([id]) => id);
  const everyone = members.every((id) => gate!.ready.has(id)) && loadedEnough(gate.openedAt);
  if (everyone || Date.now() > gate.until) startTogether(!everyone);
}
/** A good start: ten seconds loaded, or what there is after a while. */
const loadedEnough = (since: number) => player?.ready?.(Date.now() - since > 9000 ? 4 : 10) ?? true;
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
/**
 * Longest the party waits for one person: after this it goes on, and they catch up on their own. (It was 20 s, and
 * after two waits in 10 minutes the party stopped waiting at all: one person kept buffering while the others played
 * on, and the party drifted apart. Now everyone always waits; each stall also lowers that person's quality.)
 */
const HOLD_MAX_MS = 60_000;
/** Only a connection that keeps failing this often (within STALL_WINDOW_MS) is left to catch up on its own. */
const STALL_LIMIT = 12;
const STALL_WINDOW_MS = 10 * 60_000;
const stallHistory = new Map<string, number[]>();
const toldSlow = new Set<string>();
const curKey = () => {
  const i = player?.info();
  return i ? `${i.mediaId}:${i.ep}` : '';
};
function hostStall(id: string, name: string, key: string, at?: number) {
  if (snap.role !== 'host' || gate || key !== curKey() || !player) return;
  // Only a connection that fails over and over is left to catch up by itself (the host's own stalls always wait).
  const now = Date.now();
  const past = (stallHistory.get(id) ?? []).filter((t) => now - t < STALL_WINDOW_MS);
  if (id !== 'host' && past.length >= STALL_LIMIT) {
    if (!toldSlow.has(id)) {
      toldSlow.add(id);
      const text = `${name}'s connection is slow: the party keeps playing and they catch up.`;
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
  // Wait where the person who is loading stopped, not further on: going back a few seconds costs the others nothing
  // (it's still loaded), while moving them ahead would throw away what they're loading.
  const spot = at !== undefined && at < r.pos - 1.5 && at > r.pos - 20 && player.has?.(at) ? at : r.pos;
  player.apply({ pos: spot, paused: true, rate: r.rate });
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
const STALL_REPORT_MS = 1200;
/** When this device stalled lately: each time it waits for more video before going on, so it stops happening. */
let myStalls: number[] = [];
/**
 * A guest that ran out of video stays paused, only here, until a good stretch is loaded. Going on with the first
 * second that arrives means stopping again right after.
 */
let cushion = '';
function endCushion() {
  if (!cushion) return;
  cushion = '';
  const r = player?.read();
  if (!player || !r || snap.role !== 'guest' || !snap.playing || snap.playing.paused) return;
  player.apply({ pos: r.pos, paused: false, rate: r.rate });
  applyToPlayer(snap.playing, Math.max(0, Date.now() - heardFrom));
}
const needAhead = () => Math.min(14, 4 + 4 * Math.max(1, myStalls.length));
/** After this long, enough to play at all is enough. */
const PATIENCE_MS = 12_000;
function watchStalls() {
  clearInterval(stallWatch);
  stallSince = 0;
  stallSent = '';
  stallWatch = window.setInterval(() => {
    if (snap.status !== 'live') return clearInterval(stallWatch);
    const r = player?.read();
    const key = curKey();
    if (!player || !r || !key || gate) return;
    if (stallSent && stallSent !== key) stallSent = cushion = ''; // a new episode: the old stall is over
    if (!stallSent) {
      const stuck = !r.paused && (player.stuck ? player.stuck() : !(player.ready?.() ?? true));
      if (!stuck) return void (stallSince = 0);
      if (!stallSince) stallSince = Date.now();
      // Loading right after a jump is the jump: the others only wait if it really takes long.
      if (Date.now() - stallSince < (Date.now() - lastJump < 8000 ? 5000 : STALL_REPORT_MS)) return;
      stallSent = key;
      const now = Date.now();
      myStalls = [...myStalls.filter((t) => now - t < 5 * 60_000), now];
      player.ease?.();
      if (snap.role === 'host') hostStall('host', 'the host', key);
      else if (hostConn) {
        sendReliable(hostConn, { t: 'stall', key, pos: r.pos });
        cushion = key;
        player.apply({ pos: r.pos, paused: true, rate: r.rate });
      }
    } else if (player.ready?.(Date.now() - stallSince > PATIENCE_MS ? 4 : needAhead()) ?? true) {
      const k = stallSent;
      stallSent = '';
      stallSince = 0;
      if (snap.role === 'host') hostUnstall('host');
      else {
        if (hostConn) sendReliable(hostConn, { t: 'unstall', key: k });
        endCushion();
      }
    }
  }, 400);
}

/** Guests: tell the host once this episode can play smoothly. */
let readyPoll: number | undefined;
let readySent = '';
function watchReady() {
  clearInterval(readyPoll);
  const since = Date.now();
  readyPoll = window.setInterval(() => {
    const info = player?.info();
    if (!player || !info || snap.role !== 'guest') return clearInterval(readyPoll);
    const key = `${info.mediaId}:${info.ep}`;
    if (readySent === key || !loadedEnough(since)) return;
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
  if (cushion) return; // still loading here: goes on by itself when enough is there, then catches up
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
  // The host has moved on since its last message.
  else if (snap.playing) applyToPlayer(snap.playing, heardFrom ? Math.max(0, Date.now() - heardFrom) : undefined);
}

/** This person is skipping somewhere: what the host said before it knew doesn't pull them back. */
let ownSeek = 0;
export function partySeeking() {
  ownSeek = Date.now();
}

/** The local user played/paused/seeked. Host: tell everyone. Guest: ask the host. */
export function partyLocalAction(action: 'play' | 'pause' | 'seek' | 'rate') {
  if (snap.status !== 'live' || !player) return;
  const r = player.read();
  if (!r) return;
  if (action === 'play' || action === 'pause') {
    endHold();
    cushion = '';
  }
  if (snap.role === 'host') {
    // Pressing play while everyone is loading: start now.
    // (The first seconds are the player starting by itself: that is held, not a press.)
    if (gate && action === 'play') {
      if (Date.now() - gate.openedAt > 4000) return startTogether(true);
      return;
    }
    void hostBroadcastNow();
  } else if (hostConn) sendReliable(hostConn, { t: 'cmd', action, pos: r.pos, paused: r.paused, rate: action === 'rate' ? r.rate : (snap.playing?.rate ?? r.rate) }); // not the speed used to catch up
}

let rttMs = 120;
let nudgeTimer: number | undefined;
/** Direction of the speed-up / slow-down in progress (0: none). */
let nudging = 0;
let lastJump = 0;
/** Jumps to spots that weren't loaded, lately: each makes the next one wait longer (see partySync.ts). */
let hardJumps: number[] = [];
/** When (our clock) the host was at the position in `snap.playing`. */
let heardFrom = 0;
let lastHost: { key: string; pos: number; at: number; paused: boolean; rate: number } | null = null;
/** How long this device takes to show video after a jump (measured): jumps land that much ahead. */
let jumpCost = 0.6;
let jumpPoll: number | undefined;
function timeJump() {
  const from = Date.now();
  clearInterval(jumpPoll);
  jumpPoll = window.setInterval(() => {
    const ms = Date.now() - from;
    if (ms < 250) return;
    const going = !!player && !(player.stuck?.() ?? false);
    if (!going && ms < 8000) return;
    clearInterval(jumpPoll);
    if (player) jumpCost = jumpCost * 0.5 + Math.min(6, ms / 1000) * 0.5;
  }, 60);
}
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
  if (r && ownSeek) {
    if (Date.now() - ownSeek < 4000 && Math.abs(pos - r.pos) > 3) return;
    ownSeek = 0;
  }
  const moved = hostMoved(lastHost?.key === `${p.mediaId}:${p.ep}` ? lastHost : null, p.pos, Date.now() - travelMs);
  if (cushion) {
    if (!p.paused && !moved) return void (lastHost = { key: cushion, pos: p.pos, at: Date.now() - travelMs, paused: false, rate: p.rate });
    if (moved) cushion = '';
  }
  if (!r || p.paused || r.paused) {
    // Pause, play and the spot to start from: follow exactly.
    lastHost = { key: `${p.mediaId}:${p.ep}`, pos: p.pos, at: Date.now() - travelMs, paused: p.paused, rate: p.rate };
    endNudge(p.rate);
    if (r && !p.paused && r.paused) lastJump = Date.now();
    player.apply({ pos, paused: p.paused, rate: p.rate });
    return;
  }
  const key = `${p.mediaId}:${p.ep}`;
  const at = Date.now() - travelMs;
  lastHost = { key, pos: p.pos, at, paused: p.paused, rate: p.rate };
  const now = Date.now();
  hardJumps = hardJumps.filter((t) => now - t < 5 * 60_000);
  const move = nextMove({
    drift: pos - r.pos,
    ahead: player.ahead?.() ?? ((player.ready?.() ?? true) ? 10 : 0),
    loaded: player.has?.(pos) ?? false,
    stuck: player.stuck?.() ?? false,
    moved,
    sinceJump: now - lastJump,
    jumps: hardJumps.length,
  });
  if (move.do === 'nothing') return;
  if (move.do === 'normal') return endNudge(p.rate);
  if (move.do === 'rate') {
    // A correction already running the same way is left alone (restarting it every few seconds made the sound wobble).
    if (nudging === move.by) return;
    clearTimeout(nudgeTimer);
    nudging = move.by;
    player.apply({ pos: r.pos, paused: false, rate: p.rate * (1 + move.by) });
    nudgeTimer = window.setTimeout(() => endNudge(p.rate), Math.min(60_000, (Math.abs(pos - r.pos) / Math.abs(move.by)) * 1000 + 500));
    return;
  }
  endNudge(p.rate);
  lastJump = now;
  if (move.loaded) return player.apply({ pos, paused: false, rate: p.rate });
  // It has to load there: land a bit ahead, by what loading takes on this device.
  hardJumps.push(now);
  player.apply({ pos: pos + jumpCost * p.rate, paused: false, rate: p.rate });
  timeJump();
}

// ───────────── Shared state ─────────────
// Who leads: the person who started the party, until they hand it over or disappear. Everyone keeps the order
// people joined in; when the leader is gone, the first one in that order who is still there takes over. Each
// change of leader raises `epoch`: if two devices both think they lead (the old one was only offline for a
// while), the higher epoch wins and the other becomes a guest again.
let peer: Peer | null = null;
/**
 * Only fetched for a party: the moment it loads, PeerJS tries out a WebRTC connection, and the first one of those
 * holds everything up while Windows' network and sound devices are gone through. At every start of Lumina that was
 * three quarters of the wait.
 */
const peerLib = () => import('peerjs').then((m) => m.default);
let hostConn: Link | null = null; // guest → host
interface GuestSeat {
  conn: Link;
  member: PartyMember | null;
  times: number[];
  heard: number;
  /** Said goodbye (or was removed): its place isn't kept. */
  left?: boolean;
}
const guests = new Map<string, GuestSeat>();
let relay: Relay | null = null;
let room = '';
let topics: Awaited<ReturnType<typeof relayTopics>> | null = null;
let epoch = 0;
/** This person's seat in the party: a hash, the same after every reconnect. */
let seat = '';
/** Seats in the order people joined, the leader first. */
let order: string[] = [];
/** The leader's Lumina can hand the party over (0.9.9 and newer). */
let modern = false;
/** Goes up with every connection attempt: whatever an older one still delivers is ignored. */
let linkGen = 0;
let heartbeat: number | undefined;
let guestTimer: number | undefined;

const directId = (e: number) => (e ? `${room}-e${e}` : room);

/** This install of Lumina, the same every time (a second window or a reconnect is recognised as the same person). */
function partyUid(): string {
  let id = localStorage.getItem('lumina.partyUid');
  if (!id) localStorage.setItem('lumina.partyUid', (id = 'u' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36)));
  return id;
}
const seatOf = async (uid: string) => (await sha256Hex(`lumina-party-seat:${room}:${uid}`)).slice(0, 14);
/** Guests (leader's side): who each connection is, to keep one seat per person. */
const guestIds = new Map<string, { uid: string; acct: number }>();
/** Guest side: when the leader was last heard from (on the connection, and on the shared topic). */
let lastHeard = 0;
let lastHostSign = 0;
let lastAttempt = 0;
let lostAt = 0;
/** Our own messages coming back through the relay: proof that this device is online. */
let lastEcho = 0;
let echoSince = 0;
/** Who was heard on the shared topic, by seat. */
const around = new Map<string, number>();
/** People whose connection dropped: their place is kept this long. */
const awayTimers = new Map<string, number>();
const AWAY_MS = 3 * 60_000;
/** The leader silent this long (while we're online ourselves): the next person takes over. */
const HOST_GONE_MS = 20_000;
/** Nothing heard for this long: the connection is dead, whatever it says. */
const LINK_DEAD_MS = 10_000;

function me(): PartyMember {
  const u = getState().auth?.user;
  return { id: snap.myId || peer?.id || '', name: cleanName(u?.name ?? getState().settings.partyName ?? 'Guest'), avatar: safeAvatar(profilePic()), seat };
}
function addChat(m: ChatMsg) {
  set({ chat: [...snap.chat, m].slice(-80) });
}
function system(text: string) {
  addChat({ from: '', name: '', text, at: Date.now(), system: true });
}

// ───────────── Coming back after a restart ─────────────
const LAST_KEY = 'lumina.party.last';
function remember() {
  try {
    if (snap.code) localStorage.setItem(LAST_KEY, JSON.stringify({ code: snap.code, at: Date.now() }));
  } catch {
    /* only for the offer after a restart */
  }
}
/** The party this device was in when Lumina closed unexpectedly (within the last 15 minutes), if any. */
export function lastParty(): string | null {
  try {
    const l = JSON.parse(localStorage.getItem(LAST_KEY) ?? 'null');
    localStorage.removeItem(LAST_KEY);
    return l && typeof l.code === 'string' && Date.now() - l.at < 15 * 60_000 ? l.code : null;
  } catch {
    return null;
  }
}

// ───────────── Leaving ─────────────
/** Closes every connection to people (not the relay, which is kept while the party goes on). */
function dropLinks() {
  linkGen++;
  const old = [...guests.values()].map((g) => g.conn);
  guests.clear();
  guestIds.clear();
  if (hostConn) old.push(hostConn);
  hostConn = null;
  const p = peer;
  peer = null;
  for (const c of old) {
    try {
      c.close();
    } catch {
      /* already gone */
    }
  }
  try {
    p?.destroy();
  } catch {
    /* already gone */
  }
  if (topics) relay?.unlisten(topics.host);
  for (const t of pendingAcks.values()) clearTimeout(t);
  pendingAcks.clear();
  seenSeq.clear();
}
function teardown(reason = '') {
  clearInterval(heartbeat);
  clearInterval(guestTimer);
  clearInterval(stallWatch);
  clearInterval(jumpPoll);
  stallHistory.clear();
  toldSlow.clear();
  myStalls = [];
  hardJumps = [];
  cushion = '';
  lastHost = null;
  heardFrom = 0;
  endHold();
  stopAudio();
  dropLinks();
  relay?.close();
  relay = null;
  topics = null;
  room = '';
  epoch = 0;
  seat = '';
  order = [];
  modern = false;
  key = null;
  pendingJump = null;
  closeGate();
  clearInterval(readyPoll);
  endNudge(1);
  for (const t of awayTimers.values()) clearTimeout(t);
  awayTimers.clear();
  around.clear();
  hostEpKey = '';
  readySent = '';
  lastStateSent = 0;
  clockOffset = 0;
  bestRtt = Infinity;
  lastEcho = echoSince = lastHostSign = lostAt = 0;
  localStorage.removeItem(LAST_KEY);
  set({ ...OFF, ...(reason ? { status: 'error', error: reason } : {}) });
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let leaving = false;
/** Leaves the party. The leader hands it to the next person first, so it goes on without them. */
export async function leaveParty() {
  if (leaving) return;
  if (snap.status !== 'live') return teardown();
  leaving = true;
  try {
    if (snap.role === 'host') {
      const next = successor();
      if (next) await handOver(next);
      else if (guests.size) await sayEnded();
    } else {
      await sendToHost({ t: 'leave' });
    }
    await wait(350); // let the last message out
  } finally {
    leaving = false;
    teardown();
  }
}
/** Leader: ends the party for everyone. */
export async function endParty() {
  if (snap.role !== 'host' || leaving) return;
  leaving = true;
  try {
    if (snap.status === 'live') {
      await sayEnded();
      await wait(350);
    }
  } finally {
    leaving = false;
    teardown();
  }
}
const ENDED = 'The host ended the party.';
async function sayEnded() {
  for (const g of guests.values()) g.left = true;
  await broadcast({ t: 'bye', reason: ENDED });
  const o = { t: 'ended', seat, epoch, at: Date.now() };
  await shout(o);
  // Someone who is offline right now finds it when they come back, instead of waiting for a party that's over.
  if (relay && topics && key) relay.keep(topics.end, wrap(await seal(o)));
}
/** The next leader: the first to have joined who is connected and whose Lumina can do it. */
function successor(): string | null {
  const here = new Set([...guests.values()].map((g) => g.member?.seat));
  return order.find((s) => s !== seat && here.has(s)) ?? null;
}
async function handOver(to: string) {
  const o = { t: 'handover', to, seat, epoch: epoch + 1, at: Date.now() };
  await broadcastReliable(o);
  await shout(o);
  await wait(250);
  await shout(o);
}
/** Closing the app: leave properly (a leader hands over). Waited for, briefly, by the window. */
export const partyClosing = async () => {
  if (snap.status === 'live') await leaveParty();
};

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

// ───────────── The shared topic: everyone hears everyone ─────────────
/** Sends to everybody in the party at once, whoever leads it and however they are connected. */
async function shout(o: Record<string, unknown>) {
  const r = relay;
  const t = topics;
  if (!r || !t || !key) return;
  r.send(t.all, await seal(o));
}
const beacon = () => shout({ t: 'here', seat, epoch, host: snap.role === 'host', at: Date.now() });
async function openRelay() {
  const r = (relay = new Relay());
  topics = await relayTopics(room);
  seat = await seatOf(partyUid());
  r.listen(topics.all, (m) => void onShared(m));
  r.listen(topics.end, (m) => void onShared(m));
  r.onUp = () => {
    if (relay !== r || snap.status !== 'live') return;
    void beacon();
    if (snap.role === 'guest' && snap.lost && Date.now() - lastAttempt > 3000) connectToHost();
  };
  return r;
}
async function onShared(raw: unknown) {
  const m = await open(raw);
  if (!m || typeof m.seat !== 'string') return;
  const now = Date.now();
  if (m.seat === seat) {
    if (now - lastEcho > 8000) echoSince = now;
    lastEcho = now;
    return;
  }
  around.set(str(m.seat, 20), now);
  const e = num(m.epoch);
  if (m.t === 'ended') {
    if (snap.role === 'guest' && e >= epoch) teardown(ENDED);
    // The party was ended by the person who took over while this device was offline.
    else if (snap.role === 'host' && e > epoch) teardown(ENDED);
    return;
  }
  if (snap.status !== 'live') return;
  if (m.t === 'handover') return onHandover(m);
  if (m.t !== 'here' || !m.host) return;
  if (snap.role === 'host') {
    if (e > epoch || (e === epoch && m.seat < seat)) return stepDown(e);
    return void beacon(); // let them know who leads now
  }
  if (e < epoch) return;
  lastHostSign = now;
  if (e > epoch) {
    epoch = e;
    lost(true);
    connectToHost();
  } else if (snap.lost && now - lastAttempt > 4000) connectToHost();
}
function onHandover(m: any) {
  const e = num(m.epoch);
  if (snap.role !== 'guest' || snap.status !== 'live' || e <= epoch) return;
  order = order.filter((s) => s !== m.seat);
  if (m.to === seat) return becomeHost(e);
  epoch = e;
  lastHostSign = Date.now();
  const next = snap.members.find((x) => x.seat === m.to);
  system(`The host left. ${next?.name ?? 'The next person'} leads the party now.`);
  lost(true);
  setTimeout(() => snap.role === 'guest' && epoch === e && connectToHost(), 700);
}

// ───────────── Leader ─────────────
export async function startParty(): Promise<void> {
  teardown();
  const code = makeCode();
  set({ status: 'connecting', role: 'host', code, error: '' });
  room = await fromShortCode(code);
  const r = await openRelay();
  order = [seat];
  const gen = linkGen;
  const goLive = () => {
    if (snap.status !== 'connecting' || gen !== linkGen) return;
    set({ status: 'live', myId: room, members: [{ ...me(), id: room, host: true }] });
    system('Party started. Tell your friends the code: it works from phones, tablets and PCs, on any network.');
    lead();
  };
  openDoor(goLive, async (e) => {
    // The direct-connection service is down or busy: the relay alone is enough.
    if (await r.whenReady(6000)) return goLive();
    if (gen === linkGen && snap.status === 'connecting') teardown(peerError(e));
  });
  // No answer from the direct service in a while: start on the relay anyway.
  setTimeout(() => {
    if (snap.status === 'connecting' && snap.role === 'host' && gen === linkGen) void r.whenReady(4000).then((ok) => ok && goLive());
  }, 5000);
}
/** Lets people in: directly when their network allows it, and through the relay otherwise. */
function openDoor(onOpen?: () => void, onFail?: (e: unknown) => void) {
  const gen = linkGen;
  const r = relay!;
  const t = topics!;
  const links = new Map<string, RelayConn>();
  r.listen(t.host, (m: any) => {
    const from = typeof m?.f === 'string' ? m.f.slice(0, 64) : '';
    if (!from || snap.role !== 'host' || gen !== linkGen) return;
    let link = links.get(from);
    if (m.k === 'open') {
      if (!link || !link.open) {
        link = new RelayConn(r, from, t.guest(from), room);
        links.set(from, link);
        const l = link;
        l.on('close', () => links.get(from) === l && links.delete(from));
        acceptGuest(l);
        l.markOpen();
      }
      link.sendRaw('open');
      return;
    }
    link?.receive(m);
  });
  void openPeer(gen, onOpen, onFail);
}
async function openPeer(gen: number, onOpen?: () => void, onFail?: (e: unknown) => void) {
  const Lib = await peerLib().catch((e) => void onFail?.(e));
  if (!Lib || gen !== linkGen) return;
  const p = (peer = new Lib(directId(epoch), { debug: 0, config: RTC_CONFIG }));
  p.on('open', () => onOpen?.());
  p.on('error', (e) => gen === linkGen && snap.status !== 'live' && onFail?.(e));
  // The service that introduces people dropped us: sign in again (those already here don't notice).
  p.on('disconnected', () => {
    setTimeout(() => {
      try {
        if (peer === p && !p.destroyed && p.disconnected) p.reconnect();
      } catch {
        /* tried again from the heartbeat */
      }
    }, 2000);
  });
  p.on('connection', (conn) => gen === linkGen && acceptGuest(conn as unknown as Link));
}
/** The leader's regular work: where the video is, who is still here, and a sign of life for everyone. */
function lead() {
  remember();
  watchStalls();
  watchAudio();
  clearInterval(guestTimer);
  clearInterval(heartbeat);
  let n = 0;
  let door = Date.now();
  heartbeat = window.setInterval(() => {
    // A guest pings every few seconds: one silent for this long has lost the connection without it saying so.
    // Its place is kept for a while; it comes back by itself.
    for (const g of guests.values()) if (g.member && Date.now() - g.heard > 25_000) g.conn.close();
    void hostBroadcastNow();
    void beacon();
    if (++n % 3 === 0) remember();
    if ((!peer || peer.destroyed || peer.disconnected) && Date.now() - door > 30_000 && navigator.onLine !== false) {
      door = Date.now();
      if (peer && !peer.destroyed) peer.reconnect();
      else void openPeer(linkGen);
    }
    // Offline: say so (the party waits for you, or goes on with the next person leading).
    const off = navigator.onLine === false || (!relay?.isUp() && ![...guests.values()].some((g) => g.conn.open));
    if (off !== snap.lost) set({ lost: off });
  }, HEARTBEAT_MS);
  void beacon();
}
/** Takes over as the leader (the old one left or is gone). */
function becomeHost(e: number) {
  if (e <= epoch || snap.status !== 'live') return;
  const old = snap.members.find((x) => x.host)?.seat;
  const others = snap.members.filter((x) => !x.host && x.seat !== seat).map((x) => ({ ...x, away: true }));
  epoch = e;
  dropLinks();
  endHold();
  closeGate();
  clearInterval(readyPoll);
  endNudge(player?.read()?.rate ?? 1);
  order = [seat, ...order.filter((s) => s !== seat && s !== old)];
  hostEpKey = curKey(); // the episode goes on: nobody waits at the start again
  clockOffset = 0;
  set({ role: 'host', myId: room, lost: false, members: [{ ...me(), id: room, host: true }, ...others] });
  for (const m of others) keepPlace(m);
  system("You're the party leader now.");
  toast("You're the watch party leader now", 'success');
  openDoor();
  lead();
}
/** Someone else leads by now (this device was offline): be their guest. */
function stepDown(e: number) {
  epoch = e;
  clearInterval(heartbeat);
  dropLinks();
  endHold();
  closeGate();
  for (const t of awayTimers.values()) clearTimeout(t);
  awayTimers.clear();
  hostEpKey = '';
  lastStateSent = 0;
  bestRtt = Infinity;
  lastHostSign = lostAt = Date.now();
  set({ role: 'guest', lost: true });
  system('The party went on while you were offline: rejoining…');
  guestWork();
  connectToHost();
}
/** A person whose connection dropped keeps their place for a few minutes. */
function keepPlace(m: PartyMember) {
  const s = m.seat ?? m.id;
  clearTimeout(awayTimers.get(s));
  awayTimers.set(
    s,
    window.setTimeout(() => {
      awayTimers.delete(s);
      if (snap.role !== 'host') return;
      order = order.filter((x) => x !== s);
      set({ members: snap.members.filter((x) => !(x.away && (x.seat ?? x.id) === s)) });
      system(`${m.name} didn't come back`);
      void tellMembers();
    }, AWAY_MS),
  );
}
const tellMembers = (except?: string) => broadcast({ t: 'members', members: snap.members, order, epoch }, except);

function acceptGuest(conn: Link) {
  const g: GuestSeat = { conn, member: null, times: [], heard: Date.now() };
  guests.set(conn.peer, g);
  const helloTimer = setTimeout(() => !g.member && conn.close(), HELLO_TIMEOUT);
  conn.on('data', async (raw) => {
    // Flood guard: far more messages than a party needs gets you dropped.
    const now = Date.now();
    g.times = [...g.times.filter((t) => now - t < 5000), now];
    if (g.times.length > 80) return conn.close();
    const m = await open(raw);
    if (!m) return conn.close(); // not invited (wrong key) or tampered
    g.heard = Date.now();
    if (!g.member) {
      if (m.t !== 'hello') return conn.close();
      clearTimeout(helloTimer);
      const uid = str(m.uid, 64);
      const acct = num(m.acct);
      if (uid && uid === partyUid()) {
        await sendTo(conn, { t: 'bye', reason: "You're already the host of this party on this device." });
        return setTimeout(() => conn.close(), 300);
      }
      const theirSeat = uid ? await seatOf(uid) : '';
      // Someone who was here a moment ago always gets back in, also when the party is locked or full.
      const known = !!theirSeat && (order.includes(theirSeat) || snap.members.some((x) => x.seat === theirSeat));
      const full = snap.members.filter((x) => !x.away).length >= PARTY_MAX;
      if (!known && (full || snap.locked)) {
        await sendTo(conn, { t: 'bye', reason: full ? 'The party is full (10 people).' : 'The host has locked the party.' });
        return setTimeout(() => conn.close(), 300);
      }
      // The same person again (a second window, the same account on another device, or a reconnect whose old
      // connection hasn't timed out yet): the new connection takes the seat, the old one is closed.
      for (const [id, who] of [...guestIds]) {
        if (id === conn.peer) continue;
        if ((uid && who.uid === uid) || (acct && who.acct === acct)) {
          const old = guests.get(id);
          guestIds.delete(id);
          if (old) {
            const sameDevice = uid && who.uid === uid;
            if (!sameDevice) {
              await sendTo(old.conn, { t: 'bye', reason: 'You joined this party from another device, so this one left.' });
              order = order.filter((s) => s !== old.member?.seat);
            }
            old.member = null; // leaves quietly: the new connection is the same person
            guests.delete(id);
            set({ members: snap.members.filter((x) => x.id !== id) });
            hostUnstall(id);
            setTimeout(() => old.conn.close(), 300);
          }
        }
      }
      if (!conn.open || snap.role !== 'host') return;
      guestIds.set(conn.peer, { uid, acct });
      g.member = { id: conn.peer, name: cleanName(m.name), avatar: safeAvatar(m.avatar), seat: theirSeat || undefined };
      clearTimeout(awayTimers.get(theirSeat));
      awayTimers.delete(theirSeat);
      // Only a Lumina that can lead stands in line for it.
      if (theirSeat && num(m.v) >= 2 && !order.includes(theirSeat)) order.push(theirSeat);
      set({ members: [...snap.members.filter((x) => x.id !== conn.peer && !(theirSeat && x.seat === theirSeat)), g.member] });
      system(m.again || known ? `${g.member.name} reconnected` : `${g.member.name} joined`);
      await sendTo(conn, {
        t: 'welcome',
        v: 2,
        you: conn.peer,
        members: snap.members,
        order,
        epoch,
        chat: snap.chat.filter((c) => !c.system).slice(-20),
        locked: snap.locked,
        n: num(m.n),
        h: Date.now(),
      });
      await hostBroadcastNow();
      return tellMembers(conn.peer);
    }
    if (m.t === 'ack') return gotAck(conn, num(m.seq));
    if (!firstTime(conn, m)) return;
    switch (m.t) {
      case 'ready':
        if (gate && str(m.key, 200) === gate.key) gate.ready.add(conn.peer);
        return;
      case 'stall':
        return hostStall(conn.peer, g.member.name, str(m.key, 200), typeof m.pos === 'number' && Number.isFinite(m.pos) ? Math.max(0, m.pos) : undefined);
      case 'unstall':
        return hostUnstall(conn.peer);
      case 'leave':
        g.left = true;
        return conn.close();
      case 'cmd': {
        if (m.action === 'audio') {
          const a = m.audio === 'dub' ? 'dub' : 'sub';
          if (a === getState().settings.audio) return;
          applyingAudio = true;
          updateSettings({ audio: a });
          applyingAudio = false;
          const text = `${g.member.name} switched everyone to ${a === 'dub' ? 'Dub' : 'Sub'}`;
          system(text);
          void broadcast({ t: 'note', text }, conn.peer);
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
        void broadcast({ t: 'note', text: `${g.member.name} ${verb}` }, conn.peer);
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
    const who = g.member;
    if (!who || snap.role !== 'host') return;
    if (g.left || !who.seat || !order.includes(who.seat)) {
      order = order.filter((s) => s !== who.seat);
      set({ members: snap.members.filter((x) => x.id !== conn.peer) });
      system(`${who.name} left`);
    } else {
      set({ members: snap.members.map((x) => (x.id === conn.peer ? { ...x, away: true } : x)) });
      system(`${who.name} lost the connection. Keeping their place…`);
      keepPlace(who);
    }
    void tellMembers();
  });
  conn.on('error', () => conn.close());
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
  for (const [id, g] of guests) {
    if (!g.member || id === except || !g.conn.open) continue;
    try {
      g.conn.send(sealed);
    } catch {
      /* closing: its 'close' handles it */
    }
  }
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
  const m = snap.members.find((x) => x.id === id);
  if (m?.seat) order = order.filter((s) => s !== m.seat);
  if (!g) {
    // Their connection is gone already: just give up the place.
    if (m?.seat) {
      clearTimeout(awayTimers.get(m.seat));
      awayTimers.delete(m.seat);
    }
    set({ members: snap.members.filter((x) => x.id !== id) });
    return void tellMembers();
  }
  g.left = true;
  void sendTo(g.conn, { t: 'bye', reason: 'The host removed you from the party.' }).then(() => setTimeout(() => g.conn.close(), 300));
}
export function setPartyLocked(locked: boolean) {
  if (snap.role !== 'host') return;
  set({ locked });
  system(locked ? 'Party locked: no one new can join.' : 'Party unlocked.');
  void broadcast({ t: 'locked', locked });
}

// ───────────── Guest ─────────────
const NOT_FOUND = 'No party found with that code. Check it, and that the host still has the party open.';
let giveUp: ReturnType<typeof setTimeout> | undefined;
/** `patient`: coming back after a restart, when the party may be between two leaders. */
export async function joinParty(code: string, patient = false): Promise<void> {
  const parsed = normalizeCode(code);
  if (!parsed) throw new Error('Party codes are 6 letters and numbers, like K7M-4QP.');
  teardown();
  lastHeard = Date.now();
  set({ status: 'connecting', role: 'guest', code: parsed.v === 2 ? parsed.code : code.trim(), error: '' });
  clearTimeout(giveUp);
  giveUp = setTimeout(() => snap.status === 'connecting' && snap.role === 'guest' && teardown(NOT_FOUND), patient ? 50_000 : 25_000);
  if (parsed.v === 1) {
    await importKey(parsed.k);
    room = ROOM_PREFIX + parsed.room;
  } else room = await fromShortCode(parsed.code);
  await openRelay();
  connectToHost(patient);
}
/**
 * Opens a connection to the leader: directly, and through the relay if that isn't there in a moment. Used to join,
 * after a dropped connection, and when someone else starts leading. Whichever answers first is used.
 */
function connectToHost(patient = false) {
  if (snap.role !== 'guest' || !relay || !topics) return;
  const gen = ++linkGen;
  const first = snap.status === 'connecting';
  lastAttempt = Date.now();
  const before = hostConn;
  const oldPeer = peer;
  hostConn = null;
  peer = null;
  try {
    before?.close();
    oldPeer?.destroy();
  } catch {
    /* already gone */
  }
  const r = relay;
  const t = topics;
  const current = () => gen === linkGen && snap.role === 'guest' && relay === r;
  const take = (link: Link, id: string) => {
    if (!current() || hostConn) return link.close();
    hostConn = link;
    lastHeard = Date.now();
    set({ myId: id });
    wireGuest(link, gen);
    const m = me();
    void sendToHost({ t: 'hello', v: 2, name: m.name, avatar: m.avatar, uid: partyUid(), acct: getState().auth?.user?.id ?? 0, again: !first, n: Date.now() });
  };
  /** The party service answered that no party has this code: if the relay doesn't find it either, say so soon. */
  let noRoom = false;
  let started = false;
  // 2) The relay (different networks, phone data, strict routers).
  const viaRelay = async () => {
    if (started || !current() || hostConn) return;
    started = true;
    await r.whenReady(10_000);
    if (!current() || hostConn) return;
    const myId = 'g' + Math.random().toString(36).slice(2, 12);
    const link = new RelayConn(r, 'host', t.host, myId);
    r.listen(t.guest(myId), (m: any) => link.receive(m));
    link.on('open', () => take(link as unknown as Link, myId));
    link.on('close', () => r.unlisten(t.guest(myId)));
    // Knock until the host answers (it may still be connecting to the brokers).
    let knocks = 0;
    const knock = setInterval(() => {
      if (link.open) return clearInterval(knock);
      if (!current() || hostConn) {
        clearInterval(knock);
        return link.close();
      }
      // Nobody has answered on either path and the service said there's no such party: the code is wrong.
      if (noRoom && ++knocks >= 5 && snap.status === 'connecting' && !patient) {
        clearInterval(knock);
        link.close();
        return teardown(NOT_FOUND);
      }
      link.sendRaw('open');
    }, 1500);
    link.sendRaw('open');
  };
  // 1) Direct connection (fastest), when both networks allow it.
  void peerLib().then((Lib) => {
    if (!current() || hostConn) return;
    const p = (peer = new Lib({ debug: 0, config: RTC_CONFIG }));
    p.on('error', (e: any) => {
      if (String(e?.type ?? '') === 'peer-unavailable') noRoom = true;
      void viaRelay(); // no use waiting for it
    });
    p.on('open', (id) => {
      if (!current() || hostConn) return;
      const conn = p.connect(directId(epoch), { reliable: true, serialization: 'json' });
      conn.on('open', () => take(conn as unknown as Link, id));
    });
  }).catch(() => void viaRelay());
  setTimeout(() => void viaRelay(), first ? DIRECT_WAIT_MS : 1500);
}

/** The connection to the leader is gone. The party stays open here, and Lumina gets back in by itself. */
function lost(quiet = false) {
  if (snap.lost || snap.status !== 'live' || snap.role !== 'guest') return;
  lostAt = Date.now();
  set({ lost: true });
  if (!quiet) system('Lost the connection to the party: reconnecting…');
}
/** Guests, every two seconds: ping, notice a dead connection, reconnect, or take over when the leader is gone. */
function guestWork() {
  clearInterval(guestTimer);
  let n = 0;
  guestTimer = window.setInterval(() => {
    if (snap.role !== 'guest' || snap.status !== 'live') return;
    const now = Date.now();
    if (++n % 2 === 0) void sendToHost({ t: 'ping', n: now });
    if (n % 5 === 0) remember();
    if (!snap.lost) {
      // The host sends something every few seconds. Silence means the connection died without saying so
      // (a network change, a sleeping laptop).
      if (now - lastHeard > LINK_DEAD_MS) {
        lost();
        connectToHost();
      }
      return;
    }
    void beacon();
    if (navigator.onLine === false) return;
    if (mayLead(now)) return becomeHost(epoch + 1);
    if (now - lastAttempt > 9000) connectToHost();
    // Online, but nobody has been found for a long time: it's over.
    if (now - lastEcho < 6000 && now - Math.max(lastHeard, lastHostSign, lostAt, echoSince) > 4 * 60_000) teardown('The party is over: the host is no longer there.');
  }, 2000);
}
/** The leader is gone, this device is online for sure, and nobody ahead of it in line is here. */
function mayLead(now: number) {
  if (!modern || !order.includes(seat)) return false;
  const leader = snap.members.find((m) => m.host)?.seat;
  const line = order.filter((s) => s !== leader);
  const rank = Math.max(0, line.indexOf(seat));
  if (now - Math.max(lastHeard, lastHostSign) < HOST_GONE_MS + rank * 3000) return false;
  if (now - lastEcho > 5000 || now - echoSince < 9000 + rank * 3000) return false;
  return !line.slice(0, rank).some((s) => now - (around.get(s) ?? 0) < 9000);
}
if (typeof window !== 'undefined') {
  // Network back, or the app back in front: look at once instead of at the next round.
  const wake = () => {
    if (snap.status !== 'live') return;
    relay?.check();
    if (snap.role !== 'guest' || (!snap.lost && Date.now() - lastHeard < LINK_DEAD_MS)) return;
    lost();
    if (Date.now() - lastAttempt > 2500) connectToHost();
  };
  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && wake());
}
const cleanMembers = (l: unknown): PartyMember[] =>
  Array.isArray(l)
    ? l.slice(0, PARTY_MAX + 5).map((x: any) => ({ id: str(x?.id, 80), name: cleanName(x?.name), avatar: safeAvatar(x?.avatar), host: !!x?.host, seat: str(x?.seat, 20) || undefined, away: !!x?.away }))
    : [];
const cleanOrder = (l: unknown) => (Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string' && /^[0-9a-f]{14}$/.test(x)).slice(0, 30) : []);

function wireGuest(conn: Link, gen: number) {
  conn.on('data', async (raw) => {
    const m = await open(raw);
    if (!m || hostConn !== conn || gen !== linkGen) return;
    lastHeard = Date.now();
    if (m.t === 'ack') return gotAck(conn, num(m.seq));
    if (!firstTime(conn, m)) return;
    switch (m.t) {
      case 'go':
        return onGo(m);
      case 'welcome': {
        clearTimeout(giveUp);
        const back = snap.status === 'live';
        modern = num(m.v) >= 2;
        epoch = Math.max(epoch, num(m.epoch));
        order = cleanOrder(m.order);
        lostAt = 0;
        // The clock is measured afresh for every connection (another leader is another clock).
        bestRtt = Infinity;
        lastStateSent = 0;
        if (num(m.n)) clockSample(num(m.n), num(m.h));
        for (const ms of [100, 400, 900, 1600]) setTimeout(() => hostConn === conn && void sendToHost({ t: 'ping', n: Date.now() }), ms);
        // What was said meanwhile is added to what's already here.
        const id = (c: ChatMsg) => `${c.name}|${c.at}|${c.text}`;
        const has = new Set(snap.chat.map(id));
        const news = (Array.isArray(m.chat) ? m.chat.slice(-20).map(cleanChat) : []).filter((c: ChatMsg) => !c.system && !has.has(id(c)));
        set({ status: 'live', lost: false, myId: str(m.you, 80) || snap.myId, members: cleanMembers(m.members), chat: [...snap.chat, ...news].slice(-80), locked: !!m.locked });
        system(back ? 'Back in the party.' : 'You joined the party. The host controls what plays; anyone can pause or skip.');
        remember();
        if (!back) {
          watchStalls();
          watchAudio();
          guestWork();
        }
        readySent = '';
        if (player) watchReady();
        return;
      }
      case 'members':
        if (m.order) order = cleanOrder(m.order);
        return set({ members: cleanMembers(m.members) });
      case 'handover':
        return onHandover(m);
      case 'state': {
        // A state older than one already applied (resent, or overtaken on the way) is out of date.
        const sent = num(m.sent);
        if (sent && sent < lastStateSent) return;
        if (sent) lastStateSent = sent;
        const travel = sent ? Math.min(8000, Math.max(0, hostNow() - sent)) : undefined;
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
        return teardown(str(m.reason, 200) || 'You left the party.');
    }
  });
  conn.on('close', () => {
    // Replaced by a newer connection: not the end of anything.
    if (hostConn !== conn || snap.role !== 'guest') return;
    hostConn = null;
    if (snap.status !== 'live') return;
    // A dropped connection isn't the end of the party: get back in.
    lost();
    setTimeout(() => snap.lost && !hostConn && Date.now() - lastAttempt > 1500 && connectToHost(), 600);
  });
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
  heardFrom = Date.now() - (travelMs ?? rttMs / 2);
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

/**
 * Back into the party's episode after closing the player (Esc, the back button). The host only sends its state when
 * something changes, so nothing else would reopen it while the episode just plays on.
 */
export function backToScreening(): boolean {
  const p = snap.playing;
  if (snap.status !== 'live' || !p) return false;
  opening = `${p.mediaId}:${p.ep}`;
  void openForGuest(p).finally(() => setTimeout(() => (opening = ''), 4000));
  return true;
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
  const usable = (id?: string) => !!id && !!s.installed[id] && !isExtOff(s, id);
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
