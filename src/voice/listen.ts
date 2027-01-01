// "Spoken words": subtitles written down from the English voices themselves. A dub has a script of its own, so subtitles
// translated from the Japanese never say what the actors say. This listens to the sound the player has already loaded
// (minutes ahead of the picture), so a line is there before it is spoken. Everything happens on the device.
import { idbGet, idbSet } from '../lib/idb';
import { linesOf, quietAt, RATE, type SpokenLine, type Word } from './ear';
import type { FromWorker, ToWorker } from './worker';
import VoiceWorker from './worker?worker&inline';

/** A piece of the stream as it was loaded: still packed, so minutes of it take little memory. */
interface Packed {
  start: number;
  end: number;
  init: Uint8Array | null;
  data: Uint8Array[];
  size: number;
}
/** Sound around a stretch that is listened to as well, so words at its edges are heard whole. */
const SIDE = 0.8;
/** Kept in memory at most, packed. */
const ROOM = 48 * 1024 * 1024;
/** Seconds of sound kept of a plain video file (it isn't packed: 240 take 15 MB). */
const LIVE = 240;
/** Listens no further ahead than this. */
const AHEAD = 240;

const file = async (name: string) => {
  const r = await fetch(new URL(`voice/${name}`, document.baseURI));
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r;
};

const packed = (name: string) => file(name).then((r) => new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
/** Until 1.0.18 the model was downloaded, and kept here: 132 MB that nothing reads any more. */
if (typeof indexedDB !== 'undefined') setTimeout(() => indexedDB.deleteDatabase('lumina-voice'), 5000);

// ───── The worker: started once, kept for the next episode, gone two minutes after the last ─────
let turns = 0;
let shared: Promise<Worker> | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let running: Worker | null = null;
async function start(): Promise<Worker> {
  const [engine, pieces, common, model] = await Promise.all([
    packed('ort.wasm.bin'),
    file('pieces.txt').then((r) => r.text()),
    file('words.txt').then((r) => r.text()),
    packed('model.bin'),
  ]);
  const w = (running = new VoiceWorker());
  await new Promise<void>((res, rej) => {
    w.onerror = (e) => rej(new Error(e.message || 'it could not start'));
    w.onmessage = (e: MessageEvent<FromWorker>) => (e.data.type === 'ready' ? res() : e.data.type === 'failed' && rej(new Error(e.data.why)));
    w.postMessage({ type: 'load', engine, model, pieces: pieces.split(/\r?\n/), common: common.split(/\r?\n/) } satisfies ToWorker, [engine, model]);
  });
  return w;
}
function borrow(): Promise<Worker> {
  clearTimeout(idle);
  shared ??= start();
  shared.catch(dropWorker);
  return shared;
}
function dropWorker() {
  clearTimeout(idle);
  running?.terminate();
  running = shared = null;
}
function giveBack() {
  clearTimeout(idle);
  idle = setTimeout(dropWorker, 120_000);
}

export interface EarsOptions {
  /** Where the picture is. */
  now(): number;
  length(): number;
  /** Is it wanted right now? The sound is kept either way, so switching it on works at once. */
  on(): boolean;
  /** The end of an opening or ending at `t` (songs aren't written down), or 0. */
  song(t: number): number;
  changed(): void;
  failed(why: string): void;
}

export class Ears {
  lines: SpokenLine[] = [];
  /** Stretches listened to already, in order. */
  done: [number, number][] = [];
  words: Word[] = [];
  private packed: Packed[] = [];
  private live: { start: number; pcm: Float32Array }[] = [];
  private worker: Worker | null = null;
  private state: 'off' | 'loading' | 'ready' | 'failed' = 'off';
  private busy = false;
  private closed = false;
  private waiting: ((m: FromWorker & { type: 'heard' }) => void) | null = null;
  private names: string[] = [];
  private keep = '';
  private dirty = false;
  private slow = { ms: 0, secs: 0 };
  private misses = 0;
  private turn = 0;
  private timer: ReturnType<typeof setInterval>;

  constructor(private o: EarsOptions) {
    this.timer = setInterval(() => void this.work(), 500);
  }

  // ───── Sound comes in ─────
  /** A loaded piece of the stream. */
  addPacked(start: number, secs: number, init: Uint8Array | null, data: Uint8Array[]) {
    const p: Packed = { start, end: start + secs, init, data, size: data.reduce((n, d) => n + d.length, 0) };
    // The same stretch again (another quality, a jump back): the newer one counts.
    this.packed = this.packed.filter((q) => Math.min(q.end, p.end) - Math.max(q.start, p.start) < 0.3);
    this.packed.push(p);
    this.packed.sort((a, b) => a.start - b.start);
    let room = this.packed.reduce((n, q) => n + q.size, 0);
    while (room > ROOM && this.packed.length > 2) {
      // The piece furthest from the picture goes; behind it counts double.
      const t = this.o.now();
      const far = (q: Packed) => (q.end < t ? (t - q.end) * 2 : q.start - t);
      const out = this.packed.reduce((a, b) => (far(b) > far(a) ? b : a));
      this.packed.splice(this.packed.indexOf(out), 1);
      room -= out.size;
    }
  }
  /** Sound of a plain video file, as it comes along. */
  addSound(pcm: Float32Array, start: number) {
    const last = this.live[this.live.length - 1];
    if (last && Math.abs(last.start + last.pcm.length / RATE - start) < 0.25 && last.pcm.length < RATE * 20) {
      const both = new Float32Array(last.pcm.length + pcm.length);
      both.set(last.pcm);
      both.set(pcm, last.pcm.length);
      last.pcm = both;
    } else this.live.push({ start, pcm });
    // What the picture has passed goes first, never what nobody has listened to yet.
    const t = this.o.now();
    const end = (l: { start: number; pcm: Float32Array }) => l.start + l.pcm.length / RATE;
    this.live = this.live.filter((l) => end(l) > t - 60);
    let room = this.live.reduce((n, l) => n + l.pcm.length, 0) - LIVE * RATE;
    while (room > 0 && this.live.length > 1) {
      const far = this.live.reduce((a, b) => (end(b) < t - 5 ? t - end(b) + 1000 : b.start - t) > (end(a) < t - 5 ? t - end(a) + 1000 : a.start - t) ? b : a);
      this.live = this.live.filter((l) => l !== far);
      room -= far.pcm.length;
    }
  }

  /** Sound without a gap from `t` on: until when? */
  private until(t: number): number {
    let end = t;
    for (const p of this.packed) if (p.start <= end + 0.12 && p.end > end) end = p.end;
    if (end > t) return end;
    for (const l of this.live) if (l.start <= end + 0.3 && l.start + l.pcm.length / RATE > end) end = l.start + l.pcm.length / RATE;
    return end;
  }
  /** Is the sound from here to there loaded? */
  has(from: number, to: number): boolean {
    return this.until(from) >= to - 0.05;
  }
  async sound(from: number, to: number): Promise<{ pcm: Float32Array; from: number } | null> {
    const parts = this.packed.filter((p) => p.end > from + 0.05 && p.start < to - 0.05);
    if (parts.length) {
      // Pieces in the same format are unpacked together, as one file: one by one, every seam would crackle. After a
      // change of quality the format is another one, and that is a file of its own.
      const begin = Math.max(from, parts[0].start);
      const pcm = new Float32Array(Math.max(0, Math.round((Math.min(to, parts[parts.length - 1].end) - begin) * RATE)));
      if (pcm.length < RATE / 4) return null;
      for (let i = 0; i < parts.length; ) {
        let j = i + 1;
        while (j < parts.length && parts[j].init === parts[i].init) j++;
        const run = parts.slice(i, j);
        const init = run[0].init;
        const list = [...(init ? [init] : []), ...run.flatMap((p) => p.data)];
        const whole = new Uint8Array(list.reduce((n, d) => n + d.length, 0));
        let at = 0;
        for (const d of list) whole.set(d, at), (at += d.length);
        const b = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(whole.buffer);
        const put = Math.round((run[0].start - begin) * RATE);
        const a = Math.max(0, -put);
        const z = Math.min(b.length, pcm.length - put, Math.round((run[run.length - 1].end - run[0].start) * RATE) + 1);
        for (let c = 0; c < b.numberOfChannels; c++) {
          const d = b.getChannelData(c);
          for (let k = a; k < z; k++) pcm[put + k] = (c ? pcm[put + k] : 0) + d[k] / b.numberOfChannels;
        }
        i = j;
      }
      return { pcm, from: begin };
    }
    // Joined across the seams: a scrap at the end of a piece takes the model as long as a whole stretch, and says nothing.
    const near = this.live.filter((x) => x.start < to && x.start + x.pcm.length / RATE > from).sort((a, b) => a.start - b.start);
    const first = near.find((x) => x.start <= from + 0.35 && x.start + x.pcm.length / RATE > from + 0.05);
    if (!first) return null;
    const begin = Math.max(from, first.start);
    const pcm = new Float32Array(Math.max(0, Math.round((to - begin) * RATE)));
    let end = 0;
    for (const l of near.slice(near.indexOf(first))) {
      const put = Math.round((l.start - begin) * RATE);
      if (put > end + RATE * 0.35) break;
      const part = l.pcm.subarray(Math.max(0, -put), Math.max(0, pcm.length - put));
      if (!part.length) continue;
      pcm.set(part, Math.max(0, put));
      end = Math.max(end, Math.max(0, put) + part.length);
    }
    return end < RATE / 4 ? null : { pcm: pcm.slice(0, end), from: begin };
  }

  // ───── Words come out ─────
  /** The first moment from `t` on that hasn't been listened to. */
  private open(t: number): number {
    for (const [a, b] of this.done) if (a <= t + 0.05 && b > t) t = b;
    return t;
  }
  private mark(a: number, b: number) {
    const all = [...this.done, [a, b] as [number, number]].sort((x, y) => x[0] - y[0]);
    this.done = [];
    for (const [x, y] of all) {
      const last = this.done[this.done.length - 1];
      if (last && x <= last[1] + 0.05) last[1] = Math.max(last[1], y);
      else this.done.push([x, y]);
    }
  }
  /** Is everything from here to `t` listened to? */
  covers(t: number) {
    return this.done.some(([a, b]) => a <= t && b > t);
  }

  private async load() {
    this.state = 'loading';
    try {
      const w = await borrow();
      if (this.closed) return giveBack();
      this.worker = w;
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'failed') this.fail(m.why);
        // An answer the episode before was still waiting for doesn't count.
        else if (m.type === 'heard' && m.id === this.turn) this.waiting?.(m);
      };
      w.postMessage({ type: 'names', names: this.names } satisfies ToWorker);
      this.state = 'ready';
    } catch (e: any) {
      this.fail(String(e?.message ?? e));
    }
  }
  private fail(why: string) {
    if (this.closed || this.state === 'failed') return;
    this.state = 'failed';
    this.worker = null;
    dropWorker();
    this.o.failed(why);
  }

  private async work() {
    if (this.busy || this.closed || !this.o.on() || this.state === 'failed') return;
    const now = this.o.now();
    let at = this.open(Math.max(0, now - 1));
    const length = this.o.length();
    if (length && at >= length - 0.3) return;
    if (this.state === 'off') {
      // Before there is any sound: it takes some seconds, and the video needs those to start as well.
      this.busy = true;
      await this.load();
      this.busy = false;
      return;
    }
    if (this.state !== 'ready' || at - now > AHEAD) return;
    const song = this.o.song(at + 0.1);
    if (song > at) return this.mark(at, song);
    let end = this.until(at);
    if (end <= at) {
      // A hole in the stream's sound: on to where it goes on.
      const next = this.packed.find((p) => p.start > at && p.start < at + 2) ?? this.live.filter((l) => l.start > at && l.start < at + 30).sort((a, b) => a.start - b.start)[0];
      if (!next) return;
      this.mark(at, next.start);
      at = next.start;
      end = this.until(at);
    }
    const urgent = at - now < 4;
    const last = !!length && end > length - 0.6;
    // Not enough to go by yet: a little more sound first, unless the picture is about to get there.
    if (end - at < (urgent ? 3 : 7) + SIDE && !last) return;
    this.busy = true;
    try {
      const got = await this.sound(Math.max(0, at - SIDE), Math.min(end, at + (urgent ? 7 : 14) + SIDE));
      if (!got) throw new Error('no sound');
      const lead = Math.max(0, Math.round((at - got.from) * RATE));
      const body = got.pcm.subarray(lead);
      const room = body.length / RATE;
      const until = last && room < 14 ? room : quietAt(body.subarray(0, Math.max(0, Math.round((room - SIDE) * RATE))), urgent ? 2.2 : 6, urgent ? 7 : 14);
      const stop = at + until;
      const sound = got.pcm.slice(0, lead + Math.round((until + SIDE) * RATE));
      const heard = await new Promise<FromWorker & { type: 'heard' }>((res) => {
        this.waiting = res;
        this.turn = ++turns;
        this.worker!.postMessage({ type: 'hear', id: this.turn, sound, from: got.from } satisfies ToWorker, [sound.buffer]);
      });
      if (this.closed) return;
      this.misses = 0;
      const fresh = heard.words.filter((w) => w.start >= at && w.start < stop);
      this.words = [...this.words.filter((w) => w.start < at || w.start >= stop), ...fresh].sort((a, b) => a.start - b.start);
      this.lines = linesOf(this.words);
      this.mark(at, stop);
      this.dirty = true;
      this.slow.ms += heard.ms;
      this.slow.secs += until;
      // Slower than the video itself: the lines would only fall behind.
      if (this.slow.secs > 40 && this.slow.ms / 1000 > this.slow.secs * 0.9) return this.fail('slow');
      this.o.changed();
      if (this.dirty && this.keep) this.save();
    } catch {
      // Once more, then a broken piece is left out. Sound this device can't unpack at all: given up on.
      if (++this.misses % 2 === 0) this.mark(at, Math.min(end, at + 4));
      if (this.misses >= 10) this.fail('sound');
    } finally {
      this.busy = false;
    }
    // More to do: straight on, but let the player breathe in between.
    if (!this.closed) setTimeout(() => void this.work(), urgent ? 0 : 60);
  }

  // ───── Around it ─────
  /** Names in the episode's subtitles, so they are spelled right. */
  setNames(names: string[]) {
    this.names = names;
    if (this.state === 'ready') this.worker?.postMessage({ type: 'names', names } satisfies ToWorker);
  }
  /** Kept under this name on the device: an episode seen again has its lines at once. */
  async remember(key: string) {
    if (this.keep === key) return;
    this.keep = key;
    const old = await idbGet<{ words: [string, number, number, number, 1?][]; done: [number, number][] }>(`voice:2:${key}`);
    if (!old?.words || this.closed || this.keep !== key) return;
    for (const [text, start, end, sure, odd] of old.words) if (!this.covers(start)) this.words.push({ text, start, end, sure, ...(odd ? { odd: true } : {}) });
    this.words.sort((a, b) => a.start - b.start);
    for (const [a, b] of old.done) this.mark(a, b);
    this.lines = linesOf(this.words);
    this.o.changed();
  }
  private save() {
    this.dirty = false;
    const r = (n: number) => Math.round(n * 100) / 100;
    void idbSet(`voice:2:${this.keep}`, { at: Date.now(), words: this.words.map((w) => [w.text, r(w.start), r(w.end), r(w.sure), ...(w.odd ? [1] : [])]), done: this.done });
  }
  /** The line at this moment. */
  at(t: number): SpokenLine | undefined {
    return this.lines.find((l) => l.start <= t && l.end > t);
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker = null;
      giveBack();
    }
    this.packed = [];
    this.live = [];
  }
}

// ───── What the subtitle files are good for ─────
interface Cue {
  start: number;
  end: number;
  text: string;
}
const plain = (t: string) =>
  t
    .toLowerCase()
    .replace(/\[[^\]]*\]|\([^)]*\)|♪[^♪]*♪?/g, ' ')
    .replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

/** Names in subtitle lines: words written with a capital where no sentence starts, and never without one. */
export function namesIn(cues: Cue[]): string[] {
  const big = new Map<string, number>();
  const small = new Set<string>();
  for (const c of cues) {
    const text = c.text.replace(/\n/g, ' ');
    for (const m of text.matchAll(/(^|[^\p{L}'’]+)([\p{L}][\p{L}'’-]*)/gu)) {
      const w = m[2].replace(/['’]s$/, '');
      if (w.length < 3 || /^i['’]/i.test(w)) continue;
      if (w[0] === w[0].toLowerCase()) small.add(w.toLowerCase());
      else if (!/(^|[.?!…"“\-–—:♪]\s*)$/.test(text.slice(0, m.index) + m[1]) && w !== w.toUpperCase()) big.set(w.toLowerCase(), (big.get(w.toLowerCase()) ?? 0) + 1);
    }
  }
  return [...big.keys()].filter((w) => !small.has(w));
}

/**
 * How much of a subtitle file is really said, 0 to 1, or null while too little has been heard. The dub's own captions
 * come out near 0.8, a translation of the Japanese near 0.4.
 */
export function saidShare(cues: Cue[], words: Word[], covered: (t: number) => boolean): number | null {
  let total = 0;
  let same = 0;
  for (const c of cues) {
    if (!covered(c.start) || !covered(c.end)) continue;
    const a = plain(c.text);
    if (a.length < 3) continue;
    const b = words.filter((w) => w.sure > 0.5 && w.start > c.start - 1.2 && w.start < c.end + 1.2).flatMap((w) => plain(w.text));
    if (!b.length) continue; // a sign, or nobody was understood
    let row = new Array<number>(b.length + 1).fill(0);
    for (const x of a) {
      const next = [0];
      for (let j = 1; j <= b.length; j++) next.push(x === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]));
      row = next;
    }
    total += a.length;
    same += row[b.length];
  }
  return total >= 90 ? same / total : null;
}
