// Lines subtitles up with the video by itself: listens where people speak and finds the shift at which the subtitle
// lines fit that best. Files made for another cut of an episode (an intro more or less, a TV break) are early or late
// by the same amount for minutes on end, so one shift fixes them. No words are recognised and nothing leaves the device.
//
// A wrong shift is worse than none, so one only counts when it stands out clearly from every other (`SURE`). Measured
// on full episodes of 7 shows in up to 5 languages: 75 s of sound is usually enough, and no wrong answer at SURE.

/** Steps per second everything is measured in. */
const HZ = 50;
const RATE = 8000;
const HOP = RATE / HZ;
const SIZE = 256;
/** Edges of the frequency bands speech lives in, as FFT bins. */
const EDGES = [200, 300, 420, 560, 720, 920, 1180, 1500, 1900, 2400, 3100, 3800].map((f) => Math.round((f / RATE) * SIZE));
const BANDS = EDGES.length - 1;
/** The furthest a file may be off, in seconds. */
const REACH = 60;
/** How far the best shift must stand out from the next best. */
const SURE = 3;
/** The measurement itself comes out this much late (it needs a moment to notice that someone started speaking). */
const LATE = 0.17;
/** Files timed for another frame rate run away from the picture: 25 fps (PAL) against 23.976, both ways. */
const SCALES = [25 / (24000 / 1001), 24000 / 1001 / 25];

export interface Line {
  start: number;
  end: number;
}
/** A line of the file belongs at `time * scale + lag` in the video. */
export interface Shift {
  lag: number;
  scale: number;
}

const tables = new Map<number, [Float64Array, Float64Array]>();
function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  let t = tables.get(n);
  if (!t) {
    t = [new Float64Array(n / 2), new Float64Array(n / 2)];
    for (let i = 0; i < n / 2; i++) (t[0][i] = Math.cos((-2 * Math.PI * i) / n)), (t[1][i] = Math.sin((-2 * Math.PI * i) / n));
    tables.set(n, t);
  }
  const [cos, sin] = t;
  for (let i = 1, j = 0; i < n; i++) {
    let b = n >> 1;
    for (; j & b; b >>= 1) j ^= b;
    j ^= b;
    if (i < j) {
      const a = re[i];
      re[i] = re[j];
      re[j] = a;
      const c = im[i];
      im[i] = im[j];
      im[j] = c;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0, at = 0; k < half; k++, at += step) {
        const p = i + k;
        const q = p + half;
        const x = re[q] * cos[at] - im[q] * sin[at];
        const y = re[q] * sin[at] + im[q] * cos[at];
        re[q] = re[p] - x;
        im[q] = im[p] - y;
        re[p] += x;
        im[p] += y;
      }
    }
  }
}

/** How well `f` fits `g` at every position it can take inside it. */
function slide(f: Float64Array, g: Float64Array): Float64Array {
  const n = 2 ** Math.ceil(Math.log2(f.length + g.length));
  // Both at once: one as the real part, the other as the imaginary part.
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(f);
  im.set(g);
  fft(re, im);
  const cr = new Float64Array(n);
  const ci = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const j = (n - i) % n;
    const fr = (re[i] + re[j]) / 2;
    const fi = (im[i] - im[j]) / 2;
    const gr = (im[i] + im[j]) / 2;
    const gi = (re[j] - re[i]) / 2;
    cr[i] = fr * gr + fi * gi;
    ci[i] = -(fr * gi - fi * gr);
  }
  fft(cr, ci);
  const out = new Float64Array(g.length - f.length + 1);
  for (let i = 0; i < out.length; i++) out[i] = cr[i] / n;
  return out;
}

function average(x: Float32Array, r: number): Float32Array {
  const n = x.length;
  const out = new Float32Array(n);
  let sum = 0;
  let c = 0;
  for (let i = 0; i < Math.min(r, n); i++, c++) sum += x[i];
  for (let i = 0; i < n; i++) {
    if (i + r < n) (sum += x[i + r]), c++;
    if (i - r - 1 >= 0) (sum -= x[i - r - 1]), c--;
    out[i] = sum / c;
  }
  return out;
}
function level(x: Float64Array): Float64Array {
  let m = 0;
  for (const v of x) m += v;
  m /= x.length;
  let s = 0;
  for (const v of x) s += (v - m) ** 2;
  s = Math.sqrt(s / x.length) || 1;
  return x.map((v) => (v - m) / s);
}

const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));

export class SubSync {
  /** Loudness per band for every step heard so far (video time), and which steps those are. */
  private heard = new Float32Array(0);
  private have = new Uint8Array(0);
  private shift: Shift | null = null;
  private rival: { shift: Shift; upTo: number } | null = null;
  private looked = { from: -1, to: -1 };

  /** Sound (8000 samples a second, one channel) that plays from `start` in the video, at `rate` times the speed. */
  push(pcm: Float32Array, start: number, rate = 1) {
    const frames = Math.floor((pcm.length - SIZE) / HOP) + 1;
    if (frames < 1 || !Number.isFinite(start) || start < -1 || start > 6 * 3600) return;
    const first = Math.round(start * HZ);
    const count = Math.round(frames * rate);
    this.grow(first + count);
    const re = new Float64Array(SIZE);
    const im = new Float64Array(SIZE);
    for (let s = 0; s < count; s++) {
      const slot = first + s;
      const at = Math.min(frames - 1, Math.floor(s / rate)) * HOP;
      if (slot < 0) continue;
      for (let i = 0; i < SIZE; i++) re[i] = pcm[at + i] * hann[i];
      im.fill(0);
      fft(re, im);
      for (let k = 0; k < BANDS; k++) {
        let sum = 1e-7;
        for (let b = EDGES[k]; b < EDGES[k + 1]; b++) sum += re[b] * re[b] + im[b] * im[b];
        this.heard[slot * BANDS + k] = Math.log(sum);
      }
      this.have[slot] = 1;
    }
  }
  private grow(n: number) {
    if (n <= this.have.length) return;
    const size = Math.max(n, this.have.length * 2, 1800 * HZ);
    const heard = new Float32Array(size * BANDS);
    heard.set(this.heard);
    const have = new Uint8Array(size);
    have.set(this.have);
    this.heard = heard;
    this.have = have;
  }
  /** Other subtitles: what was heard stays. */
  forget() {
    this.shift = null;
    this.rival = null;
    this.looked = { from: -1, to: -1 };
  }

  /** The stretch heard without a real gap around this moment, at most 120 s back and 140 ahead (more would double the work). */
  private stretch(now: number): [number, number] {
    const at = Math.round(now * HZ);
    const walk = (step: number, most: number) => {
      let end = at;
      for (let i = at, gap = 0; Math.abs(i - at) <= most && i >= 0 && i < this.have.length; i += step) {
        if (this.have[i]) (end = i), (gap = 0);
        else if (++gap > HZ) break;
      }
      return end;
    };
    return [walk(-1, 120 * HZ), walk(1, 140 * HZ)];
  }

  /**
   * The shift for this moment of the video, or null while it isn't known. Call it now and then while watching: an
   * episode with a break cut out needs another shift after it.
   */
  look(lines: Line[], now: number): Shift | null {
    const [from, to] = this.stretch(now);
    const secs = (to - from) / HZ;
    const known = this.looked.to >= 0 && from < this.looked.to && to > this.looked.from;
    const fresh = known ? Math.abs(to - this.looked.to) / HZ : secs;
    if (secs < 45 || fresh < (this.shift ? 10 : 8)) return this.shift;
    this.looked = { from, to };
    // Once known, what comes next says more than what was: that's where a cut shows first.
    const ahead = Math.round((now - 5) * HZ);
    const part = (a: number) => this.fit(this.features(a, to), lines, a, this.shift?.scale ?? 1, SURE + (to - a < 70 * HZ ? 0.6 : 0));
    let found = this.shift && ahead > from && to - ahead >= 60 * HZ ? part(ahead) : null;
    found ??= part(from);
    if (!found && secs >= 120 && !this.shift) for (const s of SCALES) found ??= this.fit(this.features(from, to), lines, from, s, SURE + 1.5);
    if (!found) return this.shift;
    const place = (s: Shift) => now * s.scale + s.lag;
    if (!this.shift) this.shift = found;
    else if (Math.abs(place(found) - place(this.shift)) < 0.35) this.rival = null;
    else if (this.rival && Math.abs(place(found) - place(this.rival.shift)) < 0.35 && Math.abs(to - this.rival.upTo) > 8 * HZ) {
      // Seen twice, on more sound: the episode really goes on with another shift.
      this.shift = found;
      this.rival = null;
    } else this.rival = { shift: found, upTo: to };
    return this.shift;
  }

  /** Per step: how loud speech is against its surroundings, and how sharply it just began. */
  private features(from: number, to: number) {
    const n = to - from;
    const loud = new Float64Array(n);
    const starts = new Float64Array(n);
    const band = new Float32Array(n);
    for (let k = 0; k < BANDS; k++) {
      let last = 0;
      for (let t = 0; t < n; t++) band[t] = last = this.have[from + t] ? this.heard[(from + t) * BANDS + k] : last;
      const around = average(band, HZ * 4);
      const soft = average(band, 2);
      for (let t = 0; t < n; t++) {
        loud[t] += Math.max(-3, Math.min(3, band[t] - around[t]));
        if (t >= 12) starts[t] += Math.max(-2, Math.min(3, soft[t] - soft[t - 12]));
      }
    }
    return { loud: level(loud), starts: level(starts) };
  }

  private fit(sound: { loud: Float64Array; starts: Float64Array }, lines: Line[], from: number, scale: number, sure: number): Shift | null {
    const n = sound.loud.length;
    const reach = REACH * HZ;
    const size = n + 2 * reach;
    const shown = new Float64Array(size);
    const begins = new Float64Array(size);
    for (const l of lines) {
      const a = Math.round(l.start * scale * HZ) - from + reach;
      const b = Math.round(l.end * scale * HZ) - from + reach;
      if (b < 0 || a >= size || b - a > 20 * HZ) continue;
      for (let t = Math.max(0, a); t < Math.min(size, b); t++) shown[t] = 1;
      for (let d = 0; d < 14; d++) if (a + d >= 0 && a + d < size) begins[a + d] += Math.sin((Math.PI * (d + 0.5)) / 14);
    }
    const score = (f: Float64Array, g: Float64Array) => {
      const fits = slide(f, g);
      let sum = 0;
      let squares = 0;
      for (let t = 0; t < n; t++) (sum += g[t]), (squares += g[t] * g[t]);
      return fits.map((v, k) => {
        if (k) (sum += g[k + n - 1] - g[k - 1]), (squares += g[k + n - 1] ** 2 - g[k - 1] ** 2);
        return v / Math.sqrt(Math.max(squares / n - (sum / n) ** 2, 0.01));
      });
    };
    const a = score(sound.loud, shown);
    const b = score(sound.starts, begins);
    const total = a.map((v, k) => v + 2 * b[k]);
    let best = 0;
    let mean = 0;
    total.forEach((v, k) => ((mean += v / total.length), v > total[best] && (best = k)));
    let second = -Infinity;
    let spread = 0;
    total.forEach((v, k) => ((spread += (v - mean) ** 2 / total.length), Math.abs(k - best) > HZ * 1.2 && v > second && (second = v)));
    spread = Math.sqrt(spread) || 1;
    const lag = (reach - best) / HZ;
    // Too few lines under it to tell (songs, signs only).
    let under = 0;
    for (const l of lines) if (l.start * scale + lag >= from / HZ && l.start * scale + lag < (from + n) / HZ) under++;
    if (under < 10 || best < 3 || best > total.length - 4) return null;
    if ((total[best] - second) / spread < sure + (Math.abs(lag) > 20 ? 1 : 0)) return null;
    return { lag: lag - LATE, scale };
  }
}
