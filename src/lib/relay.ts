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
  // Your own relay first (Settings → Sync with another device), or the one built into this release.
  const own = (getState().settings.ownRelay || BUILT_IN_RELAY).trim();
  return own && /^wss?:\/\//.test(own) ? [own, ...PUBLIC_BROKERS.filter((u) => u !== own)] : PUBLIC_BROKERS;
}
/** Lumina's own relay (relay-worker/), once it is online; empty until then. */
const BUILT_IN_RELAY = '';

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
const packet = (head: number, body: number[] | Uint8Array) => new Uint8Array([head, ...varLen(body.length), ...body]);

class Broker {
  ws: WebSocket | null = null;
  ready = false;
  private buf = new Uint8Array(0);
  private pid = 1;
  private ping: number | undefined;
  private closed = false;
  private retry = 0;
  /** When anything last arrived from the broker (its ping answers included). */
  private lastRx = 0;
  constructor(
    private url: string,
    private topics: () => string[],
    private onPublish: (topic: string, payload: Uint8Array) => void,
    private onReady: () => void = () => {},
  ) {
    this.connect();
  }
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
      ws.send(packet(0x10, [...mstr('MQTT'), 4, 0x02, ...u16(45), ...mstr(id)]));
    };
    ws.onmessage = (e) => {
      this.lastRx = Date.now();
      this.feed(new Uint8Array(e.data as ArrayBuffer));
    };
    ws.onclose = ws.onerror = () => {
      if (this.ws !== ws) return;
      if (!this.ready) logNote('warn', `Relay unreachable: ${this.url}`);
      this.ready = false;
      this.ws = null;
      clearInterval(this.ping);
      this.later();
    };
  }
  private later() {
    if (this.closed) return;
    const ws = this.ws;
    setTimeout(() => this.ws === ws && !this.ws && this.connect(), Math.min(this.retry > 6 ? 60_000 : 15_000, 1000 * 2 ** this.retry++));
  }
  private feed(chunk: Uint8Array) {
    const b = new Uint8Array(this.buf.length + chunk.length);
    b.set(this.buf);
    b.set(chunk, this.buf.length);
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
      this.retry = 0;
      for (const t of this.topics()) this.subscribe(t);
      this.lastRx = Date.now();
      this.onReady();
      // Ping every 20 s. The broker always answers, so a minute of silence means the connection died without
      // saying so (Wi-Fi change, sleep, a router dropping it): reconnect instead of sending into nothing.
      clearInterval(this.ping);
      this.ping = window.setInterval(() => {
        if (this.stale()) return this.reconnect();
        if (this.ws?.readyState === 1) this.ws.send(new Uint8Array([0xc0, 0]));
      }, 20_000);
    } else if (type === 3) {
      // PUBLISH
      const tl = (body[0] << 8) | body[1];
      const topic = dec.decode(body.subarray(2, 2 + tl));
      const qos = (head >> 1) & 3;
      const start = 2 + tl + (qos ? 2 : 0);
      this.onPublish(topic, body.subarray(start));
    }
  }
  /** Connected on paper, but nothing heard for a minute. */
  stale() {
    return this.ready && Date.now() - this.lastRx > 60_000;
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
  publish(topic: string, payload: Uint8Array) {
    if (!this.ready || this.ws?.readyState !== 1) return false;
    this.ws.send(packet(0x30, [...mstr(topic), ...payload]));
    return true;
  }
  close() {
    this.closed = true;
    clearInterval(this.ping);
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
  private brokers: Broker[];
  private handlers = new Map<string, Handler>();
  private seen = new Map<string, number>();
  /** Called when a broker (re)connects and has subscribed: messages sent while all were down were lost. */
  onUp: (() => void) | null = null;
  constructor() {
    this.brokers = brokers().map(
      (u) =>
        new Broker(
          u,
          () => [...this.handlers.keys()],
          (t, p) => this.deliver(t, p),
          () => setTimeout(() => this.onUp?.(), 300),
        ),
    );
  }
  /** How many brokers there are. */
  size() {
    return this.brokers.length;
  }
  /** How many brokers are connected and answering. */
  upCount() {
    return this.brokers.filter((b) => b.ready && !b.stale()).length;
  }
  /** Resolves once at least one broker is connected (or after `ms`). */
  whenReady(ms = 8000) {
    return new Promise<boolean>((res) => {
      const t0 = Date.now();
      const tick = () => {
        if (this.brokers.some((b) => b.ready)) return res(true);
        if (Date.now() - t0 > ms) return res(false);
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
  listen(topic: string, h: Handler) {
    this.handlers.set(topic, h);
    for (const b of this.brokers) b.subscribe(topic);
  }
  send(topic: string, payload: unknown) {
    const id = Math.random().toString(36).slice(2, 12);
    const bytes = enc.encode(JSON.stringify({ i: id, p: payload }));
    if (bytes.length > 60_000) return false;
    let any = false;
    for (const b of this.brokers) any = b.publish(topic, bytes) || any;
    return any;
  }
  private deliver(topic: string, payload: Uint8Array) {
    const h = this.handlers.get(topic);
    if (!h) return;
    let m: any;
    try {
      m = JSON.parse(dec.decode(payload));
    } catch {
      return;
    }
    if (typeof m?.i !== 'string') return;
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
  }
}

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
  return { host: `lumina/r1/${h}/h`, guest: (id: string) => `lumina/r1/${h}/g/${id}` };
}
