// From sound to words to subtitle lines, for "Spoken words" (see listen.ts). Pure code without the browser, so it can
// be tested on its own. The model is NVIDIA's Parakeet 110M (CTC): it says per 80 ms which piece of a word it hears.

export const RATE = 16000;
const N = 512;
const WIN = 400;
const HOP = 160;
const BINS = N / 2 + 1;
const MEL = 80;
/** Seconds per step of the model's answer. */
const STEP = 0.08;

// ───── What the model hears: a log-mel picture of the sound, made exactly as it was trained on ─────
const hann = Float64Array.from({ length: WIN }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
const toMel = (f: number) => (f < 1000 ? f / (200 / 3) : 15 + (Math.log(f / 1000) / Math.log(6.4)) * 27);
const toHz = (m: number) => (m < 15 ? (m * 200) / 3 : 1000 * Math.exp(((m - 15) * Math.log(6.4)) / 27));
const bank: [number, number][][] = (() => {
  const top = toMel(RATE / 2);
  const f = Array.from({ length: MEL + 2 }, (_, i) => toHz((top * i) / (MEL + 1)));
  return Array.from({ length: MEL }, (_, m) => {
    const w: [number, number][] = [];
    for (let k = 0; k < BINS; k++) {
      const h = (k * RATE) / N;
      const v = Math.min((h - f[m]) / (f[m + 1] - f[m]), (f[m + 2] - h) / (f[m + 2] - f[m + 1]));
      if (v > 0) w.push([k, (v * 2) / (f[m + 2] - f[m])]);
    }
    return w;
  });
})();
const COS = Float64Array.from({ length: N / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / N));
const SIN = Float64Array.from({ length: N / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / N));
function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < N; i++) {
    let b = N >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1;
    const by = N / len;
    for (let i = 0; i < N; i += len)
      for (let k = 0, a = 0; k < half; k++, a += by) {
        const p = i + k;
        const q = p + half;
        const x = re[q] * COS[a] - im[q] * SIN[a];
        const y = re[q] * SIN[a] + im[q] * COS[a];
        re[q] = re[p] - x;
        im[q] = im[p] - y;
        re[p] += x;
        im[p] += y;
      }
  }
}
export function melOf(pcm: Float32Array): { data: Float32Array; frames: number } {
  const frames = Math.floor(pcm.length / HOP) + 1;
  const out = new Float32Array(MEL * frames);
  const x = new Float64Array(pcm.length + N);
  for (let i = 0; i < pcm.length; i++) x[i + N / 2] = pcm[i] - (i ? 0.97 * pcm[i - 1] : 0);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const pow = new Float64Array(BINS);
  const off = (N - WIN) / 2;
  for (let t = 0; t < frames; t++) {
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < WIN; i++) re[i + off] = x[t * HOP + i + off] * hann[i];
    fft(re, im);
    for (let k = 0; k < BINS; k++) pow[k] = re[k] * re[k] + im[k] * im[k];
    for (let m = 0; m < MEL; m++) {
      let s = 0;
      for (const [k, w] of bank[m]) s += pow[k] * w;
      out[m * frames + t] = Math.log(s + 2 ** -24);
    }
  }
  for (let m = 0; m < MEL; m++) {
    const row = out.subarray(m * frames, (m + 1) * frames);
    let mean = 0;
    for (const v of row) mean += v;
    mean /= frames;
    let dev = 0;
    for (const v of row) dev += (v - mean) ** 2;
    dev = Math.sqrt(dev / Math.max(1, frames - 1)) + 1e-5;
    for (let t = 0; t < frames; t++) row[t] = (row[t] - mean) / dev;
  }
  return { data: out, frames };
}

// ───── Words ─────
export interface Word {
  text: string;
  start: number;
  end: number;
  /** How sure the model is, 0 to 1. */
  sure: number;
  /** No word anyone knows, and not heard clearly either: shown as "…". */
  odd?: boolean;
}
const UNKNOWN = 16.5;
/** What a word costs: common words little, unknown ones a lot, names from this episode's own subtitles nothing. */
export type WordCost = (word: string) => number;
/**
 * `common`: words of film subtitles, the most used first. `names`: names in the episode's subtitles (lower case).
 */
export function wordCosts(common: string[], names: Iterable<string> = []): WordCost {
  const rank = new Map(common.map((w, i) => [w, i]));
  const own = new Set(names);
  const of = (w: string) => Math.log((rank.get(w) ?? 1e9) + 12);
  const unknown = UNKNOWN;
  return (word) => {
    const w = word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (!w || own.has(w) || own.has(w.replace(/'s$/, ''))) return 2.5;
    if (/^\d+$/.test(w)) return 7;
    if (/^(ca|wo|do|does|did|is|are|was|were|has|have|had|could|would|should|must|ai|need)n't$/.test(w)) return 5;
    const short = /^(.+?)'(?:s|re|ll|ve|d|m)$/.exec(w);
    const parts = w.split('-');
    const cost = short ? of(short[1]) + 0.5 : parts.length > 1 ? Math.max(...parts.map(of)) + 1 : of(w);
    return Math.min(cost, unknown);
  };
}

interface Path {
  /** The pieces so far, newest first. */
  tail: { piece: number; at: number; p: number; before: Path['tail'] } | null;
  key: string;
  last: number;
  /** Probability (log) of ending in "nothing", and in the last piece. */
  blank: number;
  piece: number;
  /** Cost of the finished words, and the word being spelled. */
  cost: number;
  word: string;
}
const plus = (a: number, b: number) => (a === -Infinity ? b : b === -Infinity ? a : Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b))));
/** How much the cost of words weighs against what was heard, and what every word gets back. */
const WEIGHT = 0.45;
const BACK = 5;
const BEAM = 14;

/**
 * The words in the model's answer (`logp`: steps × pieces, the last piece is "nothing"), timed from `from`. Follows
 * the likeliest spellings side by side: taking the best piece at every step gave "enngine" and "al right".
 */
export function wordsOf(logp: Float32Array, steps: number, pieces: string[], from: number, costOf: WordCost): Word[] {
  const size = pieces.length;
  const none = size - 1;
  const ends = (p: Path) => p.cost + (p.word ? costOf(p.word) * WEIGHT - BACK * WEIGHT : 0);
  const total = (p: Path) => plus(p.blank, p.piece) - p.cost;
  let beam: Path[] = [{ tail: null, key: '', last: -1, blank: 0, piece: -Infinity, cost: 0, word: '' }];
  for (let t = 0; t < steps; t++) {
    const row = logp.subarray(t * size, (t + 1) * size);
    const likely: number[] = [];
    for (let k = 0; k < none; k++) if (row[k] > -6.5) likely.push(k);
    if (likely.length > 12) likely.sort((a, b) => row[b] - row[a]).length = 12;
    const next = new Map<string, Path>();
    const into = (key: string, make: () => Path) => {
      let p = next.get(key);
      if (!p) next.set(key, (p = make()));
      return p;
    };
    for (const p of beam) {
      const all = plus(p.blank, p.piece);
      const same = into(p.key, () => ({ ...p, blank: -Infinity, piece: -Infinity }));
      same.blank = plus(same.blank, all + row[none]);
      if (p.last >= 0) same.piece = plus(same.piece, p.piece + row[p.last]);
      for (const k of likely) {
        const base = k === p.last ? p.blank : all;
        if (base === -Infinity) continue;
        const q = into(`${p.key},${k}`, () => {
          const fresh = pieces[k].startsWith('▁');
          return {
            tail: { piece: k, at: t, p: row[k], before: p.tail },
            key: `${p.key},${k}`,
            last: k,
            blank: -Infinity,
            piece: -Infinity,
            cost: fresh ? ends(p) : p.cost,
            word: fresh ? pieces[k].slice(1) : p.word + pieces[k],
          };
        });
        if (q.tail && q.tail.p < row[k]) q.tail.p = row[k];
        q.piece = plus(q.piece, base + row[k]);
      }
    }
    beam = [...next.values()].sort((a, b) => total(b) - total(a)).slice(0, BEAM);
  }
  const score = (p: Path) => plus(p.blank, p.piece) - ends(p);
  const best = beam.reduce((a, b) => (score(b) > score(a) ? b : a));
  const heard: { piece: number; at: number; p: number }[] = [];
  for (let n = best.tail; n; n = n.before) heard.unshift(n);
  const out: (Word & { n: number })[] = [];
  for (const h of heard) {
    const piece = pieces[h.piece];
    const at = from + h.at * STEP;
    const w = out[out.length - 1];
    if (piece.startsWith('▁') || !w) out.push({ text: piece.replace('▁', ''), start: at, end: at + STEP, sure: Math.exp(h.p), n: 1 });
    else {
      w.text += piece;
      // A full stop is often "heard" only in the pause after the word.
      if (/[\p{L}\p{N}]/u.test(piece)) w.end = at + STEP;
      w.sure = (w.sure * w.n + Math.exp(h.p)) / ++w.n;
    }
  }
  return out
    .filter((w) => w.text && w.text !== '<unk>')
    .map(({ n: _n, ...w }) => (/\p{L}[.?!,]\p{L}/u.test(w.text) || (w.sure < 0.85 && costOf(w.text) >= UNKNOWN) ? { ...w, odd: true } : w));
}

/**
 * Where to end the next stretch: the quietest moment between `min` and `max` seconds into it, so no word is cut in
 * two. `pcm` starts where the stretch does.
 */
export function quietAt(pcm: Float32Array, min: number, max: number): number {
  const block = RATE / 50;
  const from = Math.floor(min * 50);
  const to = Math.min(Math.floor(pcm.length / block), Math.floor(max * 50));
  if (to <= from) return pcm.length / RATE;
  const loud: number[] = [];
  for (let b = from; b < to; b++) {
    let s = 0;
    for (let i = b * block + 1; i < (b + 1) * block; i++) s += (pcm[i] - 0.9 * pcm[i - 1]) ** 2;
    loud.push(Math.log(s + 1e-7));
  }
  let best = loud.length - 1;
  let low = Infinity;
  for (let i = 0; i < loud.length; i++) {
    let s = 0;
    let n = 0;
    for (let k = Math.max(0, i - 7); k <= Math.min(loud.length - 1, i + 7); k++) (s += loud[k]), n++;
    if (s / n < low) (low = s / n), (best = i);
  }
  return (from + best) / 50;
}

// ───── Subtitle lines ─────
export interface SpokenLine {
  start: number;
  end: number;
  text: string;
  /** The longest sentence in it, to the last word: the next person may come right after, or even in the same line. */
  voice: [number, number];
}
/** Characters on screen at once: two rows. */
const FULL = 78;
/** Words the model isn't sure of on average are music or shouting, not words. */
const UNSURE = 0.62;

/** Two rows of about the same length, broken between words (after a comma if there's one near the middle). */
export function twoRows(text: string): string {
  if (text.length <= 42) return text;
  const mid = text.length / 2;
  let best = -1;
  let cost = Infinity;
  for (let i = text.indexOf(' '); i >= 0; i = text.indexOf(' ', i + 1)) {
    const c = Math.abs(i - mid) - (/[,;:.?!…]/.test(text[i - 1]) ? 8 : 0);
    if (c < cost) (cost = c), (best = i);
  }
  return best < 0 ? text : `${text.slice(0, best)}\n${text.slice(best + 1)}`;
}

/** Stray and doubled punctuation, as a speech model leaves it. */
const tidy = (t: string) =>
  t
    .replace(/([.?!,])['".,]*(?=\s|$)/g, '$1')
    .replace(/(^|\s)[.,'"?!]+(?=\s|$)/g, ' ')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/(\s*…)+/g, '…')
    .replace(/\s+/g, ' ')
    .trim();

export function linesOf(words: Word[]): SpokenLine[] {
  const groups: Word[][] = [];
  let cur: Word[] = [];
  const chars = (l: Word[]) => l.reduce((n, w) => n + w.text.length + 1, -1);
  const close = () => {
    if (cur.length) groups.push(cur);
    cur = [];
  };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const gap = w.start - prev.end;
      const ended = /[.?!…]["']?$/.test(prev.text);
      if (gap > 1.1 || (ended && (gap > 0.35 || chars(cur) > 24))) close();
      else if (chars(cur) + 1 + w.text.length > FULL) {
        // Too long for one go: the first part ends at a comma or the longest pause in its second half.
        let at = cur.length;
        let score = -1;
        for (let i = Math.ceil(cur.length / 2); i < cur.length; i++) {
          const s = (/[,;:]$/.test(cur[i - 1].text) ? 1 : 0) + Math.min(1, cur[i].start - cur[i - 1].end);
          if (s > score) (score = s), (at = i);
        }
        const rest = cur.slice(at);
        cur = cur.slice(0, at);
        close();
        cur = rest;
      }
    }
    cur.push(w);
  }
  close();
  const out: SpokenLine[] = [];
  for (const g of groups) {
    const sure = g.reduce((n, w) => n + w.sure * w.text.length, 0) / Math.max(1, g.reduce((n, w) => n + w.text.length, 0));
    if (sure < (g.length < 3 ? UNSURE + 0.1 : UNSURE)) continue;
    if (g.filter((w) => w.odd).length > g.length / 2) continue;
    const text = tidy(g.map((w) => (w.odd ? '…' : w.text)).join(' '));
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    const start = Math.max(0, g[0].start - 0.12);
    let voice: [number, number] = [g[0].start, g[0].end];
    for (let from = 0, k = 0; k < g.length; k++) {
      if (k < g.length - 1 && !/[.?!…]["']?$/.test(g[k].text)) continue;
      if (g[k].end - g[from].start > voice[1] - voice[0]) voice = [g[from].start, g[k].end];
      from = k + 1;
    }
    out.push({ voice, start, end: Math.max(g[g.length - 1].end + 0.55, start + 1, start + text.length * 0.045), text: twoRows(text[0].toUpperCase() + text.slice(1)) });
  }
  for (let i = 0; i + 1 < out.length; i++) out[i].end = Math.min(out[i].end, Math.max(out[i + 1].start, out[i].start + 0.3));
  return out;
}
