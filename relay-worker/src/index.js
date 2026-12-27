// Lumina's own sync relay: a tiny MQTT-over-WebSocket broker on Cloudflare Workers (free plan).
//
// Device sync and watch parties already encrypt everything end to end and use public MQTT brokers; this is one
// more broker that only Lumina uses, so sync keeps working when the public ones are slow, down, or blocked on
// your network. It speaks just the part of MQTT 3.1.1 Lumina uses: CONNECT, SUBSCRIBE / UNSUBSCRIBE to exact
// topics, PUBLISH at QoS 0, PING and DISCONNECT. A message goes to whoever is subscribed right now, then it's
// gone, except the ones marked "retain": each device's latest snapshot, kept (encrypted, one per topic) for 30
// days so a device that was off can catch up on its own.
//
// Deploy: see README.md in this folder.

const MAX_PACKET = 256 * 1024;
const MAX_TOPICS = 110;
const KEEP_MS = 30 * 24 * 3600_000;
const MAX_KEPT = 64 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response(url.pathname === '/' ? 'Lumina relay is running.' : 'Not found', { status: url.pathname === '/' ? 200 : 404 });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    server.accept();
    new Front(server, env);
    const proto = request.headers.get('Sec-WebSocket-Protocol') ?? '';
    const headers = proto.split(',').map((p) => p.trim()).includes('mqtt') ? { 'Sec-WebSocket-Protocol': 'mqtt' } : {};
    return new Response(null, { status: 101, webSocket: client, headers });
  },
};

/**
 * Which hub a topic belongs to: its first three parts (`lumina/d2/<group>`). Every group of linked devices, party
 * and pairing has a hub of its own, so no hub ever carries more than a few devices, however many people use Lumina.
 */
export const roomOf = (topic) => topic.split('/').slice(0, 3).join('/');
const MAX_ROOMS = 30;

/** One app's connection: answers what needs no hub, and passes the rest to the hubs of its topics. */
export class Front {
  constructor(ws, env) {
    this.ws = ws;
    this.env = env;
    this.rooms = new Map();
    this.connected = false;
    // One after the other: a subscription must reach its hub before what is published right after it.
    this.line = Promise.resolve();
    ws.addEventListener('message', (e) => {
      const data = typeof e.data === 'string' ? enc.encode(e.data) : new Uint8Array(e.data);
      this.line = this.line.then(() => this.take(data)).catch(() => this.end(1011));
    });
    ws.addEventListener('close', () => this.end());
    ws.addEventListener('error', () => this.end());
  }

  end(code) {
    this.ended = true;
    for (const room of this.rooms.values()) void room.then((r) => r.close(1000), () => {});
    this.rooms.clear();
    try {
      this.ws.close(code ?? 1000);
    } catch {
      /* already closed */
    }
  }

  room(name) {
    let r = this.rooms.get(name);
    if (r) return r;
    if (this.rooms.size >= MAX_ROOMS) return null;
    r = (async () => {
      const res = await this.env.HUB.get(this.env.HUB.idFromName(name)).fetch('https://hub/', { headers: { Upgrade: 'websocket' } });
      const hub = res.webSocket;
      hub.accept();
      hub.addEventListener('message', (e) => {
        const b = new Uint8Array(e.data);
        // Only messages: the hub's own acknowledgements were already given here.
        if (b[0] >> 4 === 3 && !this.ended) this.ws.send(b);
      });
      // A hub that went away: the app connects again and gets everything back.
      hub.addEventListener('close', () => this.ended || this.end(1012));
      hub.send(packet(0x10, []));
      return hub;
    })();
    this.rooms.set(name, r);
    return r;
  }

  async take(data) {
    if (data.length > MAX_PACKET) return this.end(1009);
    for (const { head, body } of packets(data)) {
      const type = head >> 4;
      if (type === 1) {
        this.connected = true;
        this.ws.send(new Uint8Array([0x20, 2, 0, 0]));
      } else if (!this.connected) return this.end(1002);
      else if (type === 12) this.ws.send(new Uint8Array([0xd0, 0]));
      else if (type === 14) return this.end(1000);
      else if (type === 3) {
        const len = (body[0] << 8) | body[1];
        const room = this.room(roomOf(dec.decode(body.subarray(2, 2 + len))));
        if (room) (await room).send(packet(head, body));
        const qos = (head >> 1) & 3;
        if (qos === 1) this.ws.send(new Uint8Array([0x40, 2, body[2 + len], body[3 + len]]));
      } else if (type === 8 || type === 10) {
        const granted = [];
        for (let i = 2; i + 2 <= body.length; ) {
          const len = (body[i] << 8) | body[i + 1];
          const topic = dec.decode(body.subarray(i + 2, i + 2 + len));
          i += 2 + len + (type === 8 ? 1 : 0);
          const ok = topic && !/[#+]/.test(topic) && topic.length <= 200;
          const room = ok ? this.room(roomOf(topic)) : null;
          granted.push(room ? 0 : 0x80);
          if (room) (await room).send(packet(head, [body[0], body[1], ...mstr(topic), ...(type === 8 ? [0] : [])]));
        }
        this.ws.send(type === 8 ? packet(0x90, [body[0], body[1], ...granted]) : new Uint8Array([0xb0, 2, body[0], body[1]]));
      }
    }
  }
}

/** The devices of one group (or party), and the last copies they left. */
export class Hub {
  constructor(state) {
    this.state = state;
  }

  /** Once a day: drops kept messages nobody renewed for 30 days. */
  async alarm() {
    const old = [];
    let start;
    for (;;) {
      const page = await this.state.storage.list({ prefix: 'r:', limit: 100, ...(start ? { startAfter: start } : {}) });
      if (!page.size) break;
      for (const [k, v] of page) {
        if (!(v?.at > Date.now() - KEEP_MS)) old.push(k);
        start = k;
      }
    }
    for (let i = 0; i < old.length; i += 100) await this.state.storage.delete(old.slice(i, i + 100));
    if (start) await this.state.storage.setAlarm(Date.now() + 24 * 3600_000);
  }

  /** Keeps a message for later subscribers; an empty one removes it. */
  async keep(topic, payload) {
    if (!payload.length) return void (await this.state.storage.delete('r:' + topic));
    if (payload.length > MAX_KEPT || topic.length > 200) return;
    await this.state.storage.put('r:' + topic, { at: Date.now(), payload: payload.slice() });
    if ((await this.state.storage.getAlarm()) === null) await this.state.storage.setAlarm(Date.now() + 24 * 3600_000);
  }

  async fetch(request) {
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // Hibernation: idle connections cost nothing while nobody is talking.
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ topics: [], connected: false });
    const proto = request.headers.get('Sec-WebSocket-Protocol') ?? '';
    const headers = proto.split(',').map((p) => p.trim()).includes('mqtt') ? { 'Sec-WebSocket-Protocol': 'mqtt' } : {};
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async webSocketMessage(ws, message) {
    const data = typeof message === 'string' ? enc.encode(message) : new Uint8Array(message);
    if (data.length > MAX_PACKET) return ws.close(1009, 'Too big');
    for (const p of packets(data)) await this.handle(ws, p.head, p.body);
  }

  webSocketClose(ws) {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }

  async handle(ws, head, body) {
    const type = head >> 4;
    const att = ws.deserializeAttachment() ?? { topics: [], connected: false };
    if (type !== 1 && !att.connected) return ws.close(1002, 'CONNECT first');
    switch (type) {
      case 1: // CONNECT → CONNACK (accepted)
        att.connected = true;
        ws.serializeAttachment(att);
        ws.send(new Uint8Array([0x20, 2, 0, 0]));
        break;
      case 8: {
        // SUBSCRIBE → SUBACK
        const id = (body[0] << 8) | body[1];
        const granted = [];
        const fresh = [];
        for (let i = 2; i + 2 <= body.length; ) {
          const len = (body[i] << 8) | body[i + 1];
          const topic = dec.decode(body.subarray(i + 2, i + 2 + len));
          i += 2 + len + 1; // + requested QoS
          if (/[#+]/.test(topic) || !topic || att.topics.length >= MAX_TOPICS) {
            granted.push(0x80); // wildcards aren't served here: refused
            continue;
          }
          if (!att.topics.includes(short(topic))) att.topics.push(short(topic));
          fresh.push(topic);
          granted.push(0);
        }
        ws.serializeAttachment(att);
        ws.send(packet(0x90, [id >> 8, id & 255, ...granted]));
        for (const topic of fresh) {
          const kept = await this.state.storage.get('r:' + topic);
          if (kept) ws.send(packet(0x31, [...mstr(topic), ...kept.payload]));
        }
        break;
      }
      case 10: {
        // UNSUBSCRIBE → UNSUBACK
        const id = (body[0] << 8) | body[1];
        for (let i = 2; i + 2 <= body.length; ) {
          const len = (body[i] << 8) | body[i + 1];
          const topic = dec.decode(body.subarray(i + 2, i + 2 + len));
          i += 2 + len;
          att.topics = att.topics.filter((t) => t !== short(topic));
        }
        ws.serializeAttachment(att);
        ws.send(new Uint8Array([0xb0, 2, id >> 8, id & 255]));
        break;
      }
      case 3: {
        // PUBLISH: to everyone subscribed to exactly this topic (the sender too, as MQTT does), as QoS 0.
        const len = (body[0] << 8) | body[1];
        const topic = dec.decode(body.subarray(2, 2 + len));
        const qos = (head >> 1) & 3;
        const payload = body.subarray(2 + len + (qos ? 2 : 0));
        if (qos === 1) ws.send(new Uint8Array([0x40, 2, body[2 + len], body[3 + len]]));
        // Kept before anyone hears of it.
        if (head & 1) await this.keep(topic, payload);
        const out = packet(0x30, [...mstr(topic), ...payload]);
        const tag = short(topic);
        for (const other of this.state.getWebSockets()) {
          const a = other.deserializeAttachment();
          if (a?.topics?.includes(tag)) {
            try {
              other.send(out);
            } catch {
              /* gone */
            }
          }
        }
        break;
      }
      case 12: // PINGREQ → PINGRESP
        ws.send(new Uint8Array([0xd0, 0]));
        break;
      case 14: // DISCONNECT
        ws.close(1000, 'Bye');
        break;
      default:
        break;
    }
  }
}

/** The MQTT packets in one WebSocket message (a client may send several at once). */
export function* packets(b) {
  let i = 0;
  while (i + 2 <= b.length) {
    let j = i + 1;
    let len = 0;
    let mul = 1;
    let byte;
    do {
      if (j >= b.length) return;
      byte = b[j++];
      len += (byte & 127) * mul;
      mul *= 128;
    } while (byte & 128 && mul < 128 ** 4);
    if (j + len > b.length) return;
    yield { head: b[i], body: b.subarray(j, j + len) };
    i = j + len;
  }
}

/** A topic as a short tag: Cloudflare allows 2 KB of notes per connection, too little for full names. */
function short(s) {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

function mstr(s) {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 255, ...b];
}

function packet(head, body) {
  const len = [];
  let n = body.length;
  do {
    let byte = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) byte |= 128;
    len.push(byte);
  } while (n > 0);
  return new Uint8Array([head, ...len, ...body]);
}
