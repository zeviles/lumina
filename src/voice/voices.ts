// "Who is speaking" for subtitles that don't say it: recognises the voices of an episode while it plays (a minute or
// two ahead of the picture) and finds out whose they are (whose.ts). What was learned is kept per series, so a voice
// from episode 1 has its name in episode 2. Everything happens on the device.
import { idbGet, idbSet } from '../lib/idb';
import { RATE } from './ear';
import type { Ears } from './listen';
import { dot, groupVoices, nameVoices, type Role, type Said, unit, type Voice } from './whose';
import type { FromWho, ToWho } from './whoWorker';
import WhoWorker from './whoWorker?worker&inline';

/** How alike two lines, and two voices from different episodes, must sound to be one person. */
const ALIKE = 0.32;
const SAME = 0.58;
const AHEAD = 150;
/** More of a line says hardly more about the voice. */
const LONGEST = 2;

// ───── The worker: started once, gone two minutes after the last episode ─────
let shared: Promise<Worker> | null = null;
let running: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
const unpack = async (name: string) => {
  const r = await fetch(new URL(`voice/${name}`, document.baseURI));
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
};
function drop() {
  clearTimeout(idle);
  running?.terminate();
  running = shared = null;
}
function borrow(): Promise<Worker> {
  clearTimeout(idle);
  shared ??= (async () => {
    const [engine, model] = await Promise.all([unpack('ort.wasm.bin'), unpack('who.bin')]);
    const w = (running = new WhoWorker());
    await new Promise<void>((res, rej) => {
      w.onerror = (e) => rej(new Error(e.message || 'it could not start'));
      w.onmessage = (e: MessageEvent<FromWho>) => (e.data.type === 'ready' ? res() : e.data.type === 'failed' && rej(new Error(e.data.why)));
      w.postMessage({ type: 'load', engine, model } satisfies ToWho, [engine, model]);
    });
    return w;
  })();
  shared.catch(drop);
  return shared;
}

export interface Line {
  start: number;
  end: number;
  text: string;
  who?: string;
}
/** A voice as it is kept for the next episodes. */
interface Kept {
  print: Int8Array;
  secs: number;
  clues: Record<string, number>;
  name?: string;
}
interface Book {
  at: number;
  episodes: Record<string, Kept[]>;
  /** Picked by the viewer: the name, and how that voice sounds. */
  picked: { name: string; print: Int8Array }[];
}
const small = (p: Float32Array) => Int8Array.from(p, (x) => Math.max(-127, Math.min(127, Math.round(x * 400))));
const large = (p: Int8Array) => unit(Float32Array.from(p));

export interface Teller {
  /** Stays the same for one voice through the episode. */
  id: number;
  role?: Role;
  /** Named, but not beyond doubt. */
  maybe: boolean;
}
export interface VoicesOptions {
  ears: Ears;
  lines(): Line[];
  now(): number;
  on(): boolean;
  song(t: number): number;
  changed(): void;
}

export class Voices {
  private prints = new Map<string, { print: Float32Array | null; pitch: number; secs: number }>();
  private tellers = new Map<string, Teller>();
  private spans: { start: number; end: number; teller: Teller }[] = [];
  private known: { id: number; print: Float32Array }[] = [];
  private voices: Voice[] = [];
  private said: Said[] = [];
  private roles: Role[] = [];
  private book: Book = { at: 0, episodes: {}, picked: [] };
  private key = '';
  private episode = '';
  private keep = false;
  private fresh = 0;
  private busy = false;
  private closed = false;
  private failed = false;
  private worker: Worker | null = null;
  private waiting: ((m: FromWho & { type: 'printed' }) => void) | null = null;
  private turn = 0;
  private slow = { ms: 0, secs: 0 };
  private timer: ReturnType<typeof setInterval>;

  constructor(private o: VoicesOptions) {
    this.timer = setInterval(() => void this.work(), 600);
  }

  setRoles(roles: Role[]) {
    this.roles = roles;
    this.sort();
  }
  /** `keep`: false leaves nothing behind (Incognito). */
  async remember(key: string, episode: string, keep: boolean) {
    this.keep = keep;
    if (this.key === key && this.episode === episode) return;
    this.key = key;
    this.episode = episode;
    const old = await idbGet<Book>(`voices:1:${key}`);
    if (this.closed || this.key !== key || !old?.episodes) return;
    this.book = old;
    this.sort();
  }

  private id = (l: { start: number; text: string }) => `${Math.round(l.start * 2)}|${l.text}`;
  at(l: { start: number; end: number; text: string }): Teller | undefined {
    const own = this.tellers.get(this.id(l));
    if (own) return own;
    // "Spoken words" still grow while they are written down: the same moment is the same voice.
    let best: Teller | undefined;
    let most = 0.5;
    for (const s of this.spans) {
      const both = (Math.min(s.end, l.end) - Math.max(s.start, l.start)) / Math.min(s.end - s.start, l.end - l.start);
      if (both > most && !this.prints.has(this.id(l))) (most = both), (best = s.teller);
    }
    return best;
  }

  private async work() {
    if (this.busy || this.closed || this.failed || !this.o.on()) return;
    const now = this.o.now();
    // The line that is needed first; the ones behind the picture help too, when there is nothing else to do.
    const open = this.o.lines().filter((l) => l.end - l.start >= 0.5 && l.start < now + AHEAD && l.start > now - 120 && !this.prints.has(this.id(l)));
    const due = open.filter((l) => l.end > now - 1);
    const line = due.find((l) => this.o.ears.has(l.start, l.end)) ?? open.reverse().find((l) => this.o.ears.has(l.start, l.end));
    if (!line) return void (this.fresh && this.sort());
    const song = this.o.song(line.start);
    // Two people in one line ("- Where? - There!"), or a song: no voice to go by.
    if (song > line.start || /(?:^|\n)\s*[-–—]\s*\S[\s\S]*\n\s*[-–—]\s*\S/.test(line.text)) return void this.prints.set(this.id(line), { print: null, pitch: 0, secs: 0 });
    this.busy = true;
    try {
      if (!this.worker) {
        const w = await borrow();
        if (this.closed) return rest();
        this.worker = w;
        w.onmessage = (e: MessageEvent<FromWho>) => {
          if (e.data.type === 'failed') this.failed = true;
          else if (e.data.type === 'printed' && e.data.id === this.turn) this.waiting?.(e.data);
        };
      }
      let [a, z] = [line.start, line.end];
      if (z - a > LONGEST) [a, z] = [(a + z - LONGEST) / 2, (a + z + LONGEST) / 2];
      const got = await this.o.ears.sound(a, z);
      if (this.closed) return;
      if (!got || got.pcm.length < RATE * 0.4) return void this.prints.set(this.id(line), { print: null, pitch: 0, secs: 0 });
      const sound = got.pcm.slice();
      const m = await new Promise<FromWho & { type: 'printed' }>((res) => {
        this.waiting = res;
        this.turn = ++turns;
        this.worker!.postMessage({ type: 'print', id: this.turn, sound } satisfies ToWho, [sound.buffer]);
      });
      if (this.closed) return;
      this.prints.set(this.id(line), { print: m.print, pitch: m.pitch, secs: z - a });
      this.fresh++;
      this.slow.ms += m.ms;
      this.slow.secs += Math.max(1.5, line.end - line.start);
      // A device that takes longer than the talking itself would only fall behind and get hot.
      if (this.slow.secs > 40 && this.slow.ms / 1000 > this.slow.secs * 1.1) this.failed = true;
      if (this.fresh >= (this.prints.size < 20 ? 3 : 8)) this.sort();
    } catch {
      this.prints.set(this.id(line), { print: null, pitch: 0, secs: 0 });
      if (!this.worker) this.failed = true;
    } finally {
      this.busy = false;
    }
    if (!this.closed && !this.failed) setTimeout(() => void this.work(), line.start - now < 6 ? 0 : 120);
  }

  /** Groups what was heard so far, and gives the voices their names. */
  private sort() {
    this.fresh = 0;
    const lines = this.o.lines().filter((l) => this.prints.has(this.id(l)));
    if (lines.length < 2) return;
    this.said = lines.map((l) => {
      const p = this.prints.get(this.id(l))!;
      return { ...l, text: l.text, ...(p.print ? { print: p.print, secs: p.secs } : {}), ...(p.pitch ? { pitch: p.pitch } : {}) };
    });
    const voices = groupVoices(this.said, ALIKE);
    const before = Object.entries(this.book.episodes).filter(([e]) => e !== this.episode).flatMap(([, v]) => v).map((k) => ({ ...k, sound: large(k.print) }));
    const picked = this.book.picked.map((p) => ({ name: p.name, sound: large(p.print) }));
    this.voices = nameVoices(this.said, voices, this.roles, undefined, (v) => {
      const sum: Record<string, number> = {};
      for (const k of before) {
        const like = dot(k.sound, v.print);
        if (like < SAME) continue;
        for (const [n, x] of Object.entries(k.clues)) sum[n] = (sum[n] ?? 0) + x * 0.9;
      }
      for (const k of picked) if (dot(k.sound, v.print) >= SAME - 0.06) sum[k.name] = (sum[k.name] ?? 0) + 50;
      return sum;
    });
    const ids = new Set<number>();
    this.tellers.clear();
    this.spans = [];
    for (const v of this.voices) {
      // The same number as before, so colours don't jump.
      let best = this.known.filter((k) => !ids.has(k.id)).map((k) => ({ k, like: dot(k.print, v.print) })).sort((a, b) => b.like - a.like)[0];
      if (!best || best.like < SAME) this.known.push((best = { k: { id: this.known.length, print: v.print }, like: 1 }).k);
      best.k.print = v.print;
      ids.add(best.k.id);
      if (!v.role && v.lines.length < 2) continue;
      const t: Teller = { id: best.k.id, role: v.role, maybe: v.maybe };
      for (const i of v.lines) if (v.lines.length < 3 || dot(this.said[i].print!, v.print) > 0.3) {
        this.tellers.set(this.id(this.said[i]), t);
        this.spans.push({ start: this.said[i].start, end: this.said[i].end, teller: t });
      }
    }
    this.save();
    this.o.changed();
  }
  /** The viewer says who it is. */
  pick(teller: number, name: string | null) {
    const v = this.known.find((k) => k.id === teller);
    if (!v) return;
    this.book.picked = this.book.picked.filter((p) => dot(large(p.print), v.print) < SAME);
    if (name) this.book.picked.push({ name, print: small(v.print) });
    this.sort();
  }
  private save() {
    if (!this.keep || !this.key) return;
    const mine = this.voices.filter((v) => v.lines.length >= 3).slice(0, 14);
    if (!mine.length) return;
    this.book.at = Date.now();
    this.book.episodes[this.episode] = mine.map((v) => ({ print: small(v.print), secs: Math.round(v.secs), clues: v.clues }));
    // The latest two seasons' worth.
    const all = Object.keys(this.book.episodes);
    for (const e of all.slice(0, Math.max(0, all.length - 26))) delete this.book.episodes[e];
    void idbSet(`voices:1:${this.key}`, this.book);
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    if (this.worker) this.worker.onmessage = null;
    this.worker = null;
    rest();
  }
}
let turns = 0;
function rest() {
  clearTimeout(idle);
  idle = setTimeout(drop, 120_000);
}
