import { logNote } from './diagnostics';
import { getState } from '../state';
// Fallback path for watch parties and device sync when two devices can't connect directly (phone data, strict
// routers, different networks). Messages go through public MQTT brokers over secure WebSockets, which works on
// any network that can open a web page.
//
// Nothing readable passes through: every payload is already sealed with AES-GCM by the caller, and topics are
// hashes. Messages are sent through every broker that is up and de-duplicated on arrival, so one broker being
// down or slow doesn't matter.
//
// The MQTT 3.1.1 subset used here (connect, subscribe, publish QoS 0, ping) is small enough to write out.

/**
 * Public relays. Some networks (routers, internet providers, DNS filters) block the well-known names
 * broker.emqx.io and broker.hivemq.com while letting other names for the very same servers through:
 * broker-cn.emqx.io is the same EMQX cluster, mqtt-dashboard.com the same HiveMQ broker. Every device
 * connects to all of them, so a device that can only reach one name still meets the others there.
 */
const PUBLIC_BROKERS = [
  'wss://mqtt-dashboard.com:8884/mqtt',
  'wss://broker-cn.emqx.io:8084/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
/** Tests only: localStorage "lumina.dev.brokers" = JSON list of broker URLs (e.g. a local test broker). */
function brokers(): string[] {
  try {
    const dev = JSON.parse(localStorage.getItem('lumina.dev.brokers') || 'null');
    if (Array.isArray(dev) && dev.length && dev.every((u) => typeof u === 'string' && /^wss?:\/\//.test(u))) return dev;
  } catch {
    /* not set */
  }
  // Your own relay first (Settings → Sync with another device), or the one built into this release, then the
  // list from GitHub (or, until it has been read once, the one built into the app).
  const own = (getState()?.settings?.ownRelay || BUILT_IN_RELAY).trim();
  const list = remoteList() ?? PUBLIC_BROKERS;
  return own && /^wss?:\/\//.test(own) ? [own, ...list.filter((u) => u !== own)] : list;
}
/** Lumina's own relay (relay-worker/), once it is online; empty until then. */
const BUILT_IN_RELAY = '';

// ───── The relay list on GitHub ─────
// relays.json in the repository says which relays to use. Every copy of Lumina reads it at start, every hour and
// when it comes back to the front, so a relay that shuts down is replaced for everyone without a new app version.
// Read from GitHub, else through jsDelivr's mirror of it; the last good copy is kept for offline starts.
const LIST_URLS = ['https://raw.githubusercontent.com/zeviles/lumina/main/relays.json', 'https://cdn.jsdelivr.net/gh/zeviles/lumina@main/relays.json'];
const LIST_KEY = 'lumina.relayList.v1';
const MAX_RELAYS = 10;

function remoteList(): string[] | null {
  try {
    const c = JSON.parse(localStorage.getItem(LIST_KEY) ?? 'null');
    return Array.isArray(c?.relays) && c.relays.length ? c.relays : null;
  } catch {
    return null;
  }
}
/** Only secure WebSocket addresses, no duplicates, at most 10. Anything else in the file is ignored. */
export function cleanRelayList(data: any): string[] | null {
  const raw: unknown[] = Array.isArray(data?.relays) ? data.relays : [];
  const out = [...new Set(raw.filter((u): u is string => typeof u === 'string' && /^wss:\/\/[a-z0-9.-]+(:\d+)?(\/[\w./-]*)?$/i.test(u.trim())).map((u) => u.trim()))];
  return out.length ? out.slice(0, MAX_RELAYS) : null;
}

let listAt = 0;
let listRun: Promise<void> | null = null;
/** Reads relays.json (at most every ~55 minutes unless forced) and updates every open relay connection live. */
export function refreshRelayList(force = false): Promise<void> {
  if (!force && Date.now() - listAt < 55 * 60_000) return Promise.resolve();
  listRun ??= (async () => {
    try {
      for (const url of LIST_URLS) {
        try {
          const ctl = new AbortController();
          const t = setTimeout(() => ctl.abort(), 8000);
          const r = await fetch(`${url}?t=${Math.floor(Date.now() / 600_000)}`, { cache: 'no-store', signal: ctl.signal });
          clearTimeout(t);
          if (!r.ok) continue;
          const list = cleanRelayList(await r.json());
          if (!list) continue;
          listAt = Date.now();
          const before = JSON.stringify(remoteList());
          localStorage.setItem(LIST_KEY, JSON.stringify({ at: listAt, relays: list }));
          if (before !== JSON.stringify(list)) {
            logNote('info', `Relay list updated: ${list.length} relays`);
            for (const r of live) r.useBrokers(brokers());
          }
          return;
        } catch {
          /* try the mirror */
        }
      }
    } finally {
      listRun = null;
    }
  })();
  return listRun;
}
let listTimer: ReturnType<typeof setInterval> | undefined;
/** Keeps the relay list current while the app runs (start, hourly, back in front, back online). */
export function startRelayList() {
  if (listTimer) return;
  void refreshRelayList(true);
  listTimer = setInterval(() => void refreshRelayList(), 60 * 60_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void refreshRelayList());
  window.addEventListener('online', () => void refreshRelayList());
}
/** Every open Relay, so a new list reaches all of them (device sync, parties, pairing). */
const live = new Set<Relay>();

type Handler = (payload: any) => void;

const enc = new TextEncoder();
const dec = new TextDecoder();
const u16 = (n: number) => [n >> 8, n & 255];
const mstr = (s: string) => {
  const b = enc.encode(s);
  return [...u16(b.length), ...b];
};
function varLen(n: number) {
  const out: number[] = [];
  do {
    let d = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) d |= 128;
    out.push(d);
  } while (n > 0);
  return out;
}
/** One MQTT packet. The pieces are copied in as they are: sync sends tens of kilobytes at a time. */
function packet(head: number, ...body: (number[] | Uint8Array)[]) {
  const start = [head, ...varLen(body.reduce((n, b) => n + b.length, 0))];
  const out = new Uint8Array(start.length + body.reduce((n, b) => n + b.length, 0));
  let i = 0;
  for (const b of [start, ...body]) {
    out.set(b, i);
    i += b.length;
  }
  return out;
}

/** When each relay was last reported as down (once an hour is enough). */
const saidDown = new Map<string, number>();
/**
 * Lumina is in the tray, minimised or behind the lock screen: the relays are asked for a sign of life every 90 s instead of
 * every 10, and two connections do instead of all of them (Relay.rest). What is sent still arrives at once.
 */
let resting = false;
const pingEvery = () => (resting ? 90_000 : 10_000);
class Broker {
  ws: WebSocket | null = null;
  ready = false;
  private buf = new Uint8Array(0);
  private pid = 1;
  private ping: number | undefined;
  private closed = false;
  private retry = 0;
  private noted = false;
  /** When anything last arrived from the broker (its ping answers included). */
  private lastRx = 0;
  constructor(
    readonly url: string,
    private topics: () => string[],
    private onPublish: (topic: string, payload: Uint8Array, kept: boolean) => void,
    private onReady: () => void = () => {},
    /** Whether another relay is working: if none is, it's this device's connection, not this relay. */
    private othersUp: () => boolean = () => true,
  ) {
    this.connect();
  }
  private noteTimer: number | undefined;
  private connect() {
    if (this.closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url, 'mqtt');
    } catch {
      return this.later();
    }
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      const id = 'lm' + Math.random().toString(36).slice(2, 14);
      ws.send(packet(0x10, [...mstr('MQTT'), 4, 0x02, ...u16(150), ...mstr(id)]));
    };
    ws.onmessage = (e) => {
      this.lastRx = Date.now();
      this.feed(new Uint8Array(e.data as ArrayBuffer));
    };
    ws.onclose = ws.onerror = () => {
      if (this.ws !== ws) return;
      // Said once per outage, and only when this relay is still down 20 s later while another one works. Right after
      // the computer wakes, every relay fails at once while the network comes back: that is not worth a line each.
      if (!this.ready && !this.noted && navigator.onLine !== false && this.noteTimer === undefined) {
        this.noteTimer = window.setTimeout(() => {
          this.noteTimer = undefined;
          if (this.closed || this.ready || this.noted || navigator.onLine === false || !this.othersUp()) return;
          this.noted = true;
          if (Date.now() - (saidDown.get(this.url) ?? 0) < 3600_000) return;
          saidDown.set(this.url, Date.now());
          logNote('warn', `Relay unreachable: ${this.url}`);
        }, 20_000);
      }
      this.ready = false;
      this.ws = null;
      clearInterval(this.ping);
      this.later();
    };
  }
  private later() {
    if (this.closed) return;
    const ws = this.ws;
    // Offline: no use knocking. The 'online' event (see Relay) reconnects at once.
    if (navigator.onLine === false) return;
    setTimeout(() => this.ws === ws && !this.ws && this.connect(), Math.min(this.retry > 6 ? 60_000 : 15_000, 1000 * 2 ** this.retry++));
  }
  private feed(chunk: Uint8Array) {
    let b = chunk;
    if (this.buf.length) {
      b = new Uint8Array(this.buf.length + chunk.length);
      b.set(this.buf);
      b.set(chunk, this.buf.length);
    }
    let i = 0;
    while (i + 2 <= b.length) {
      let len = 0;
      let mul = 1;
      let j = i + 1;
      let byte: number;
      do {
        if (j >= b.length) {
          this.buf = b.slice(i);
          return;
        }
        byte = b[j++];
        len += (byte & 127) * mul;
        mul *= 128;
      } while (byte & 128);
      if (j + len > b.length) break;
      this.handle(b[i], b.subarray(j, j + len));
      i = j + len;
    }
    this.buf = b.slice(i);
  }
  private handle(head: number, body: Uint8Array) {
    const type = head >> 4;
    if (type === 2) {
      // CONNACK
      if (body[1] !== 0) return this.ws?.close();
      this.ready = true;
      this.noted = false;
      this.retry = 0;
      for (const t of this.topics()) this.subscribe(t);
      this.lastRx = Date.now();
      this.onReady();
      // Ping every 10 s. The broker always answers, so 25 s of silence means the connection died without
      // saying so (Wi-Fi change, sleep, a router dropping it): reconnect instead of sending into nothing.
      this.pace();
    } else if (type === 3) {
      // PUBLISH
      const tl = (body[0] << 8) | body[1];
      const topic = dec.decode(body.subarray(2, 2 + tl));
      const qos = (head >> 1) & 3;
      const start = 2 + tl + (qos ? 2 : 0);
      // The last bit says it's one the relay had kept, not one that was just sent.
      this.onPublish(topic, body.subarray(start), (head & 1) === 1);
    }
  }
  /** Starts asking for a sign of life, as often as it takes now. */
  pace() {
    clearInterval(this.ping);
    if (!this.ready) return;
    this.ping = window.setInterval(() => {
      if (this.stale()) return this.reconnect();
      if (this.ws?.readyState === 1) this.ws.send(new Uint8Array([0xc0, 0]));
    }, pingEvery());
  }
  /** Connected on paper, but two and a half pings in a row weren't answered. */
  stale() {
    return this.ready && Date.now() - this.lastRx > pingEvery() * 2.5;
  }
  /** Drops the current connection (if any) and connects again right away. */
  reconnect() {
    if (this.closed) return;
    const old = this.ws;
    this.ws = null;
    this.ready = false;
    clearInterval(this.ping);
    try {
      old?.close();
    } catch {
      /* already gone */
    }
    this.retry = 0;
    this.connect();
  }
  /** Back online or back in front: reconnect now if this link is down or silent. */
  check() {
    if (this.closed) return;
    if (this.stale()) this.reconnect();
    else if (!this.ws) {
      this.retry = 0;
      this.connect();
    } else if (this.ws.readyState === 1 && this.ready) this.ws.send(new Uint8Array([0xc0, 0]));
  }
  subscribe(topic: string) {
    if (!this.ready || !this.ws) return;
    const id = this.pid++ & 0xffff || 1;
    this.ws.send(packet(0x82, [...u16(id), ...mstr(topic), 0]));
  }
  unsubscribe(topic: string) {
    if (!this.ready || this.ws?.readyState !== 1) return;
    const id = this.pid++ & 0xffff || 1;
    this.ws.send(packet(0xa2, [...u16(id), ...mstr(topic)]));
  }
  /** `keep`: the relay holds on to it (one per topic) and gives it to whoever subscribes later. */
  publish(topic: string, payload: Uint8Array, keep = false) {
    if (!this.ready || this.ws?.readyState !== 1 || this.stale()) return false;
    this.ws.send(packet(keep ? 0x31 : 0x30, mstr(topic), payload));
    return true;
  }
  close() {
    this.closed = true;
    clearInterval(this.ping);
    clearTimeout(this.noteTimer);
    try {
      this.ws?.send(new Uint8Array([0xe0, 0]));
      this.ws?.close();
    } catch {
      /* already closed */
    }
  }
}

/** A connection to the relay brokers, listening on a set of topics. */
export class Relay {
  private brokers: Broker[] = [];
  private handlers = new Map<string, Handler>();
  /** The latest of each message to keep, for relays that connect later. */
  private kept = new Map<string, Uint8Array>();
  private checks = new Set<{ topic: string; id: string; yes: () => void }>();
  private seen = new Map<string, number>();
  /** Messages sent through each broker on a topic we listen to, waiting for it to bring them back. */
  private waiting = new Map<Broker, Map<string, number>>();
  /** When each relay was last reported as slow. */
  private saidSlow = new Map<string, number>();
  private watchdog: ReturnType<typeof setInterval> | undefined;
  /** Every relay in use, also while only two are connected. */
  private all: string[] = [];
  /** Called when a broker (re)connects and has subscribed: messages sent while all were down were lost. */
  onUp: (() => void) | null = null;
  constructor() {
    this.useBrokers(brokers());
    live.add(this);
    // A broker that takes messages but doesn't pass them on (it happens: overloaded, half-broken) is caught by
    // its own copy not coming back, and reconnected; the others carried the message meanwhile.
    this.watch();
    window.addEventListener('online', this.onOnline);
  }
  private watch() {
    clearInterval(this.watchdog);
    let lastLook = Date.now();
    this.watchdog = setInterval(() => {
      const now = Date.now();
      const gap = now - lastLook;
      lastLook = now;
      // The device slept (or froze the app): every answer looks late, and it isn't the relays' fault.
      if (gap > 12_000 || navigator.onLine === false) {
        for (const ids of this.waiting.values()) ids.clear();
        if (gap > 12_000) this.check();
        return;
      }
      const slow: Broker[] = [];
      for (const [b, ids] of this.waiting) {
        let late = false;
        for (const [id, at] of ids) {
          if (now - at > 8000) (late = true), ids.delete(id);
        }
        if (late && b.ready) {
          slow.push(b);
          b.reconnect();
        }
      }
      // All of them at once is this device's connection, not the relays.
      // Once an hour per relay is enough to know: every time filled the whole log and pushed out what matters.
      if (slow.length && slow.length * 2 <= this.brokers.length)
        for (const b of slow) {
          if (now - (this.saidSlow.get(b.url) ?? 0) < 3600_000) continue;
          this.saidSlow.set(b.url, now);
          logNote('warn', `Relay not delivering, reconnecting: ${b.url}`);
        }
    }, 4000);
  }
  /** Away from the screen: two relays are enough, always the first ones of the list, so two resting devices still meet. */
  rest(on: boolean) {
    if (this.calm === on) return;
    this.calm = resting = on;
    clearInterval(this.narrowing);
    if (on) {
      clearInterval(this.watchdog);
      this.waiting.clear();
      this.narrow();
      this.narrowing = window.setInterval(() => this.narrow(), 60_000);
    } else {
      this.connectTo(this.all);
      this.watch();
    }
    for (const b of this.brokers) b.pace();
  }
  private calm = false;
  private narrowing: number | undefined;
  /** Down to two as soon as two are up; back to all of them when neither answers any more. */
  private narrow() {
    const up = this.brokers.filter((b) => b.ready && !b.stale()).map((b) => b.url);
    if (up.length >= 2 && this.brokers.length > 2) this.connectTo(up.slice(0, 2));
    else if (!up.length && this.brokers.length < this.all.length) this.connectTo(this.all);
  }
  private onOnline = () => this.check();
  /** Uses this list of relays from now on: new ones connect, ones no longer listed are closed. Live, no restart. */
  useBrokers(urls: string[]) {
    this.all = urls;
    if (!this.calm) this.connectTo(urls);
  }
  private connectTo(urls: string[]) {
    const keep = this.brokers.filter((b) => urls.includes(b.url));
    for (const b of this.brokers) if (!urls.includes(b.url)) (b.close(), this.waiting.delete(b));
    const have = new Set(keep.map((b) => b.url));
    const added = urls
      .filter((u) => !have.has(u))
      .map((u) => {
        const b: Broker = new Broker(
          u,
          () => [...this.handlers.keys()],
          (t, p, kept) => this.deliver(t, p, b, kept),
          () => {
            // It connected after these were left on the others: it gets them too.
            for (const [topic, bytes] of this.kept) b.publish(topic, bytes, true);
            setTimeout(() => this.onUp?.(), 300);
          },
          () => this.brokers.some((o) => o !== b && o.ready && !o.stale()),
        );
        return b;
      });
    this.brokers = urls.map((u) => keep.find((b) => b.url === u) ?? added.find((b) => b.url === u)!);
  }
  /** How many brokers there are. */
  size() {
    return this.brokers.length;
  }
  /** How many brokers are connected and answering. */
  upCount() {
    return this.brokers.filter((b) => b.ready && !b.stale()).length;
  }
  /** Resolves once at least one broker is connected (or after `ms`). `min`: how many to hope for; true if any is up. */
  whenReady(ms = 8000, min = 1) {
    return new Promise<boolean>((res) => {
      const t0 = Date.now();
      const tick = () => {
        const up = this.brokers.filter((b) => b.ready).length;
        if (up >= Math.min(min, this.brokers.length)) return res(true);
        if (Date.now() - t0 > ms) return res(up > 0);
        setTimeout(tick, 100);
      };
      tick();
    });
  }
  /** At least one broker is connected and answering. */
  isUp() {
    return this.brokers.some((b) => b.ready && !b.stale());
  }
  /** Reconnects any broker that is down or silent (after the network comes back, or the app returns). */
  check() {
    for (const b of this.brokers) b.check();
  }
  /** Stops handling a topic (its messages are then ignored here). */
  unlisten(topic: string) {
    this.handlers.delete(topic);
  }
  /** Stops handling every topic, keeping the connections open for reuse. */
  unlistenAll() {
    this.handlers.clear();
  }
  listen(topic: string, h: Handler) {
    this.handlers.set(topic, h);
    for (const b of this.brokers) b.subscribe(topic);
  }
  send(topic: string, payload: unknown) {
    const id = Math.random().toString(36).slice(2, 12);
    const bytes = enc.encode(JSON.stringify({ i: id, p: payload }));
    if (bytes.length > 60_000) return false;
    let any = false;
    const track = !resting && this.handlers.has(topic);
    for (const b of this.brokers) {
      const sent = b.publish(topic, bytes);
      any = sent || any;
      if (sent && track) {
        let w = this.waiting.get(b);
        if (!w) this.waiting.set(b, (w = new Map()));
        if (w.size < 200) w.set(id, Date.now());
      }
    }
    return any;
  }
  /** Leaves a ready-made message (see `wrap`) on every relay, for devices that come online later. */
  keep(topic: string, text: string): boolean {
    const bytes = enc.encode(text);
    if (bytes.length > 60_000) return false;
    this.kept.set(topic, bytes);
    let any = false;
    for (const b of this.brokers) any = b.publish(topic, bytes, true) || any;
    return any;
  }
  /**
   * Whether a relay really holds a message left with `keep`. Some take it, say nothing and forget it (the EMQX ones do),
   * and then a device that comes later finds nothing. So it's asked for again, like that device would.
   * True as soon as one relay has given it back; relays that connect within `ms` count too.
   */
  isKept(topic: string, text: string, ms = 8000): Promise<boolean> {
    const id = String(JSON.parse(text).i);
    const asked = new Map<Broker, number>();
    return new Promise((res) => {
      const t0 = Date.now();
      const end = (ok: boolean) => {
        clearInterval(timer);
        this.checks.delete(check);
        if (!this.handlers.has(topic)) for (const b of asked.keys()) b.unsubscribe(topic);
        res(ok);
      };
      const check = { topic, id, yes: () => end(true) };
      this.checks.add(check);
      const ask = () => {
        if (Date.now() - t0 > ms) return end(false);
        for (const b of this.brokers) {
          // Again after a while: it may have connected, or the first answer got lost.
          if (!b.ready || Date.now() - (asked.get(b) ?? 0) < 4000) continue;
          asked.set(b, Date.now());
          b.subscribe(topic);
        }
      };
      const timer = setInterval(ask, 200);
      ask();
    });
  }
  /** Takes a kept message off the relays. */
  clear(topic: string) {
    const none = new Uint8Array(0);
    this.kept.set(topic, none);
    for (const b of this.brokers) b.publish(topic, none, true);
  }
  /** Hands in a message that came another way (Android fetches them while the app is closed). */
  feed(topic: string, text: string) {
    this.deliver(topic, enc.encode(text));
  }
  urls() {
    return [...this.all];
  }
  private deliver(topic: string, payload: Uint8Array, from?: Broker, kept = false) {
    if (kept && this.checks.size) {
      // The envelope starts with the message's id (see `wrap`).
      const head = dec.decode(payload.subarray(0, 40));
      for (const c of [...this.checks]) if (c.topic === topic && head.startsWith(`{"i":"${c.id}"`)) c.yes();
    }
    const h = this.handlers.get(topic);
    if (!h) return;
    let m: any;
    try {
      m = JSON.parse(dec.decode(payload));
    } catch {
      return;
    }
    if (typeof m?.i !== 'string') return;
    // Our own message came back through this broker: it delivers.
    if (from) this.waiting.get(from)?.delete(m.i);
    // The same message arrives once per broker: handle the first copy only.
    const now = Date.now();
    if (this.seen.has(m.i)) return;
    this.seen.set(m.i, now);
    if (this.seen.size > 500) for (const [k, t] of this.seen) if (now - t > 60_000) this.seen.delete(k);
    h(m.p);
  }
  close() {
    for (const b of this.brokers) b.close();
    this.handlers.clear();
    clearInterval(this.watchdog);
    clearInterval(this.narrowing);
    if (this.calm) resting = false;
    window.removeEventListener('online', this.onOnline);
    live.delete(this);
  }
}

/** A payload in the envelope every relay message uses. */
export const wrap = (payload: unknown) => JSON.stringify({ i: Math.random().toString(36).slice(2, 12), p: payload });

type Ev = 'open' | 'data' | 'close' | 'error';

/**
 * Looks like a PeerJS DataConnection (open, peer, send, close, on/once), so the party code can use a relay
 * link and a direct link the same way.
 */
export class RelayConn {
  open = false;
  private ls: Record<Ev, ((x?: any) => void)[]> = { open: [], data: [], close: [], error: [] };
  private lastSeen = Date.now();
  private watchdog: number;
  private ended = false;
  constructor(
    private relay: Relay,
    public peer: string,
    private outTopic: string,
    private myId: string,
  ) {
    // Nothing heard for 25 s (the party sends something every few seconds): the other side is gone.
    this.watchdog = window.setInterval(() => this.open && Date.now() - this.lastSeen > 25_000 && this.close(), 5000);
  }
  on(ev: Ev, fn: (x?: any) => void) {
    this.ls[ev].push(fn);
    return this;
  }
  once(ev: Ev, fn: (x?: any) => void) {
    const w = (x?: any) => {
      this.ls[ev] = this.ls[ev].filter((f) => f !== w);
      fn(x);
    };
    return this.on(ev, w);
  }
  private emit(ev: Ev, x?: any) {
    for (const f of [...this.ls[ev]]) f(x);
  }
  /** Called with each message the relay delivers for this link. */
  receive(m: { k: string; d?: unknown }) {
    if (this.ended) return;
    this.lastSeen = Date.now();
    if (m.k === 'open' && !this.open) {
      this.open = true;
      this.emit('open');
    } else if (m.k === 'data' && this.open) this.emit('data', m.d);
    else if (m.k === 'close') this.end();
  }
  markOpen() {
    if (this.open) return;
    this.open = true;
    this.lastSeen = Date.now();
    this.emit('open');
  }
  sendRaw(k: string, d?: unknown) {
    this.relay.send(this.outTopic, { f: this.myId, k, d });
  }
  send(d: unknown) {
    if (this.open) this.sendRaw('data', d);
  }
  private end() {
    if (this.ended) return;
    this.ended = true;
    this.open = false;
    clearInterval(this.watchdog);
    this.emit('close');
  }
  close() {
    if (this.ended) return;
    this.sendRaw('close');
    this.end();
  }
}

/** Topic names for a room: hashed again, so even the room name isn't visible to the brokers. */
export async function relayTopics(room: string) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode('lumina-relay:' + room));
  const h = [...new Uint8Array(d)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  return { host: `lumina/r1/${h}/h`, all: `lumina/r1/${h}/a`, end: `lumina/r1/${h}/e`, guest: (id: string) => `lumina/r1/${h}/g/${id}` };
}
