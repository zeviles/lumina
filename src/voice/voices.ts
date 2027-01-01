// "Who is speaking" for subtitles that don't say it: recognises the voices of an episode while it plays (a minute or
// two ahead of the picture) and finds out whose they are (whose.ts). What was learned is kept per series, so a voice
// from episode 1 has its name in episode 2. Everything happens on the device.
import { idbGet, idbSet } from '../lib/idb';
import { RATE } from './ear';
import type { Ears } from './listen';
import { dot, groupVoices, nameVoices, type Role, type Said, telling, unit, type Voice } from './whose';
import type { FromWho, ToWho } from './whoWorker';
import WhoWorker from './whoWorker?worker&inline';

/** How alike two lines, and two voices from different episodes, must sound to be one person. */
const ALIKE = 0.24;
const SAME = 0.5;
const AHEAD = 150;
/** So many lines tell nearly all there is to know about who is who, when the telling ones come first (four plays, 22 minutes
 * each: 60 % of the lines named after 90, against 30 % in the order they are spoken; 67 % is the end of it). */
const ENOUGH = 180;
/** With fewer lines heard than this a name is too often somebody else's (35 lines: 8 of 10 right, 70: 96 to 100 of 100),
 * so none is shown yet. */
const SURE_FROM = 70;
/** Until then a line has a name when it sounds like somebody from an earlier episode, and clearly more so than like anyone
 * else (learnt from the first half of four plays, 71 % of the lines of the second are named this way, 96 of 100 right). */
const KNOWN = 0.4;
const CLEARLY = 0.12;
/** More of a line says hardly more about the voice. */
const LONGEST = 2;

// ───── The workers: started once, gone two minutes after the last episode ─────
/** Several lines at a time where there is room for it: the first names come that much sooner. */
const CORES = navigator.hardwareConcurrency || 4;
const LANES = /Android/i.test(navigator.userAgent) || CORES < 8 ? 1 : CORES < 12 ? 2 : 4;
let shared: Promise<Worker[]> | null = null;
let running: Worker[] = [];
let idle: ReturnType<typeof setTimeout> | undefined;
const unpack = async (name: string) => {
  const r = await fetch(new URL(`voice/${name}`, document.baseURI));
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
};
function drop() {
  clearTimeout(idle);
  for (const w of running) w.terminate();
  running = [];
  shared = null;
}
function borrow(): Promise<Worker[]> {
  clearTimeout(idle);
  shared ??= (async () => {
    const [engine, model] = await Promise.all([unpack('ort.wasm.bin'), unpack('who.bin')]);
    const all = (running = Array.from({ length: LANES }, () => new WhoWorker()));
    await Promise.all(all.map((w, i) => new Promise<void>((res, rej) => {
      w.onerror = (e) => rej(new Error(e.message || 'it could not start'));
      w.onmessage = (e: MessageEvent<FromWho>) => (e.data.type === 'ready' ? res() : e.data.type === 'failed' && rej(new Error(e.data.why)));
      const [e, m] = i < all.length - 1 ? [engine.slice(0), model.slice(0)] : [engine, model];
      w.postMessage({ type: 'load', engine: e, model: m } satisfies ToWho, [e, m]);
    })));
    return all;
  })();
  shared.catch(drop);
  return shared;
}

export interface Line {
  start: number;
  end: number;
  text: string;
  who?: string;
  /** The part of it to know the voice by, when that isn't all of it. */
  voice?: [number, number];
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
  /** Are those all the lines there will be? Not while "Spoken words" still writes them down. */
  whole(): boolean;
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
  /** Numbers of the people recognised from earlier episodes. */
  private named = new Map<string, number>();
  private said: Said[] = [];
  private roles: Role[] = [];
  private book: Book = { at: 0, episodes: {}, picked: [] };
  private key = '';
  private episode = '';
  private keep = false;
  private fresh = 0;
  private busy = 0;
  private taken = new Set<string>();
  private tell: { of: string; by: Float32Array } = { of: '', by: new Float32Array(0) };
  private closed = false;
  private failed = false;
  private free: Worker[] | null = null;
  private mine: Worker[] = [];
  private opening = false;
  private waiting = new Map<number, (m: FromWho & { type: 'printed' }) => void>();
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
    if (this.opening || this.busy >= LANES || this.closed || this.failed || !this.o.on()) return;
    if (!this.free) return void this.open();
    const now = this.o.now();
    // The line that is needed first; the ones behind the picture help too, when there is nothing else to do.
    const all = this.o.lines();
    const open = all.filter((l) => l.end - l.start >= 0.5 && !this.taken.has(this.id(l)) && !this.prints.has(this.id(l)));
    const here = (l: Line) => this.o.ears.has(l.start, l.end);
    const line = open.find((l) => l.end > now - 1 && l.start < now + 15 && here(l)) ?? this.tells(all, open).find(here) ?? open.find((l) => l.end > now - 1 && (l.start < now + AHEAD || this.prints.size < ENOUGH) && here(l)) ?? open.filter((l) => l.end <= now - 1 && l.start > now - 120).reverse().find(here);
    if (!line) return void (this.fresh && !this.busy && this.sort());
    const song = this.o.song(line.start);
    // Two people in one line ("- Where? - There!"), or a song: no voice to go by.
    if (song > line.start || /(?:^|\n)\s*[-–—]\s*\S[\s\S]*\n\s*[-–—]\s*\S/.test(line.text)) return void this.prints.set(this.id(line), { print: null, pitch: 0, secs: 0 });
    this.busy++;
    this.taken.add(this.id(line));
    const worker = this.free.pop()!;
    try {
      let [a, z] = line.voice ?? [line.start, line.end];
      if (z - a > LONGEST) [a, z] = [(a + z - LONGEST) / 2, (a + z + LONGEST) / 2];
      const got = await this.o.ears.sound(a, z);
      if (this.closed) return;
      if (!got || got.pcm.length < RATE * 0.4) return void this.prints.set(this.id(line), { print: null, pitch: 0, secs: 0 });
      const sound = got.pcm.slice();
      const m = await new Promise<FromWho & { type: 'printed' }>((res) => {
        const id = ++turns;
        this.waiting.set(id, res);
        worker.postMessage({ type: 'print', id, sound } satisfies ToWho, [sound.buffer]);
      });
      if (this.closed) return;
      this.prints.set(this.id(line), { print: m.print, pitch: m.pitch, secs: z - a });
      this.fresh++;
      this.slow.ms += m.ms;
      this.slow.secs += Math.max(1.5, line.end - line.start);
      // A device that takes longer than the talking itself would only fall behind and get hot.
      if (this.slow.secs > 40 && this.slow.ms / 1000 > this.slow.secs * 1.1) this.failed = true;
      // A line that is about to be read is worth a look of its own.
      if (this.fresh >= (this.prints.size < 20 || line.start < now + 3 ? 1 : 8)) this.sort();
    } catch {
      this.prints.set(this.id(line), { print: null, pitch: 0, secs: 0 });
    } finally {
      this.busy--;
      this.taken.delete(this.id(line));
      this.free?.push(worker);
    }
    if (!this.closed && !this.failed) setTimeout(() => void this.work(), line.start - now < 15 || this.prints.size < ENOUGH ? 0 : 120);
  }
  private async open() {
    this.opening = true;
    try {
      const all = await borrow();
      if (this.closed) return rest();
      this.mine = all;
      for (const w of all)
        w.onmessage = (e: MessageEvent<FromWho>) => {
          if (e.data.type === 'failed') this.failed = true;
          else if (e.data.type === 'printed') (this.waiting.get(e.data.id)?.(e.data), this.waiting.delete(e.data.id));
        };
      this.free = [...all];
    } catch {
      this.failed = true;
    } finally {
      this.opening = false;
    }
    for (let i = 0; i < LANES; i++) void this.work();
  }
  /** The lines still open that say most about who is who, best first. */
  private tells(all: Line[], open: Line[]): Line[] {
    const of = `${all.length}|${all[all.length - 1]?.text}|${this.roles.length}`;
    if (this.tell.of !== of) this.tell = { of, by: telling(all, this.roles) };
    const at = new Map(all.map((l, i) => [l, this.tell.by[i]]));
    return open.filter((l) => at.get(l)! > 0).sort((a, b) => at.get(b)! - at.get(a)! || a.start - b.start);
  }
  /** Is there more to learn from sound further on? No: everybody who speaks has a name by now, or enough was heard. */
  curious(): boolean {
    if (this.closed || this.failed || !this.o.on()) return false;
    const heard = this.voices.reduce((n, v) => n + v.lines.length, 0);
    if (heard >= 30 && this.voices.filter((v) => v.role && !v.maybe).reduce((n, v) => n + v.lines.length, 0) >= heard * 0.85) return false;
    return this.prints.size < ENOUGH;
  }

  /** Groups what was heard so far, and gives the voices their names. */
  private sort() {
    this.fresh = 0;
    const lines = this.o.lines().filter((l) => this.prints.has(this.id(l)));
    if (!lines.length) return;
    this.said = lines.map((l) => {
      const p = this.prints.get(this.id(l))!;
      return { ...l, text: l.text, ...(p.print ? { print: p.print, secs: p.secs } : {}), ...(p.pitch ? { pitch: p.pitch } : {}) };
    });
    const voices = groupVoices(this.said, ALIKE);
    const before = Object.entries(this.book.episodes).filter(([e]) => e !== this.episode).map(([, v]) => v.map((k) => ({ ...k, sound: large(k.print) })));
    // People can sound alike: a voice from before is only the one it is nearest to, seen from both sides.
    const nearest = <T extends { sound: Float32Array }>(v: Voice, from: T[], least: number): T | undefined => {
      let best: T | undefined;
      let most = least;
      for (const k of from) {
        const like = dot(k.sound, v.print);
        if (like >= most) (most = like), (best = k);
      }
      return best && voices.every((o) => o === v || dot(best!.sound, o.print) < most + 0.08) ? best : undefined;
    };
    const picked = this.book.picked.map((p) => ({ name: p.name, sound: large(p.print) }));
    this.voices = nameVoices(this.said, voices, this.roles, undefined, (v) => {
      const sum: Record<string, number> = {};
      for (const then of before) for (const [n, x] of Object.entries(nearest(v, then, SAME)?.clues ?? {})) sum[n] = (sum[n] ?? 0) + x * 0.9;
      const told = nearest(v, picked, SAME - 0.06);
      if (told) sum[told.name] = (sum[told.name] ?? 0) + 50;
      return sum;
    });
    const ids = new Set<number>();
    const heard = this.said.filter((s) => s.print).length;
    const all = this.o.lines().length;
    // A short film may never have that many: nearly all of it will do.
    const ready = heard >= SURE_FROM || (heard >= 25 && heard >= all * 0.8 && this.o.whole());
    this.tellers.clear();
    this.spans = [];
    if (!ready) {
      const met = [...before.slice(-4).flat(), ...picked].filter((k) => k.name);
      for (const s of met.length ? this.said : []) {
        if (!s.print) continue;
        const like = new Map<string, { x: number; sound: Float32Array }>();
        for (const k of met) {
          const x = dot(k.sound, s.print);
          if (x > (like.get(k.name!)?.x ?? -1)) like.set(k.name!, { x, sound: k.sound });
        }
        const [one, two] = [...like].sort((a, b) => b[1].x - a[1].x);
        const role = this.roles.find((r) => r.name === one[0]);
        if (!role || one[1].x < KNOWN || one[1].x - (two?.[1].x ?? 0) < CLEARLY) continue;
        let own = this.named.get(role.name);
        if (own === undefined) {
          this.named.set(role.name, (own = this.known.length));
          this.known.push({ id: own, print: one[1].sound });
        }
        const t: Teller = { id: own, role, maybe: true };
        this.tellers.set(this.id(s), t);
        this.spans.push({ start: s.start, end: s.end, teller: t });
      }
      return this.o.changed();
    }
    for (const v of this.voices) {
      // The same number as before, so colours don't jump.
      let best = this.known.filter((k) => !ids.has(k.id)).map((k) => ({ k, like: dot(k.print, v.print) })).sort((a, b) => b.like - a.like)[0];
      if (!best || best.like < SAME) this.known.push((best = { k: { id: this.known.length, print: v.print }, like: 1 }).k);
      best.k.print = v.print;
      ids.add(best.k.id);
      if (!v.role && v.lines.length < 2) continue;
      const t: Teller = { id: best.k.id, role: v.role, maybe: v.maybe };
      for (const i of v.lines) {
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
    // What was said about this voice before, not about somebody who sounds like it.
    this.book.picked = this.book.picked.filter((p) => {
      const like = dot(large(p.print), v.print);
      return like < SAME || this.voices.some((o) => dot(large(p.print), o.print) > like + 0.02);
    });
    if (name) this.book.picked.push({ name, print: small(v.print) });
    this.sort();
  }
  private save() {
    if (!this.keep || !this.key) return;
    const mine = this.voices.filter((v) => v.lines.length >= 3).slice(0, 14);
    if (!mine.length) return;
    this.book.at = Date.now();
    this.book.episodes[this.episode] = mine.map((v) => ({ print: small(v.print), secs: Math.round(v.secs), clues: v.clues, ...(v.role && !v.maybe ? { name: v.role.name } : {}) }));
    // The latest two seasons' worth.
    const all = Object.keys(this.book.episodes);
    for (const e of all.slice(0, Math.max(0, all.length - 26))) delete this.book.episodes[e];
    void idbSet(`voices:1:${this.key}`, this.book);
  }
  close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const w of this.mine) w.onmessage = null;
    this.free = null;
    if (this.mine.length) rest();
  }
}
let turns = 0;
function rest() {
  clearTimeout(idle);
  idle = setTimeout(drop, 120_000);
}
