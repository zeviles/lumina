// What a voice sounds like, as 256 numbers: two stretches of one person come out alike, whatever they say and in any
// language. The model is WeSpeaker's ResNet34 (CC BY 4.0). Pure code without the browser, so it can be tested alone.
import { RATE } from './ear';

const N = 512;
const WIN = 400;
const HOP = 160;
const BINS = N / 2;
export const MEL = 80;

// The sound picture it was trained on (Kaldi's "fbank"): another window and another mel scale than the speech model's.
const hamming = Float64Array.from({ length: WIN }, (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (WIN - 1)));
const mel = (f: number) => 1127 * Math.log(1 + f / 700);
const bank: [number, number][][] = (() => {
  const lo = mel(20);
  const step = (mel(RATE / 2) - lo) / (MEL + 1);
  return Array.from({ length: MEL }, (_, m) => {
    const w: [number, number][] = [];
    const a = lo + m * step;
    for (let k = 0; k < BINS; k++) {
      const x = mel((k * RATE) / N);
      const v = Math.min((x - a) / step, (a + 2 * step - x) / step);
      if (v > 0) w.push([k, v]);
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
    if (i < j) [re[i], re[j], im[i], im[j]] = [re[j], re[i], im[j], im[i]];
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
/** Frames × 80, frame by frame, not yet levelled. */
export function printMel(pcm: Float32Array): { data: Float32Array; frames: number } {
  const frames = Math.max(0, Math.floor((pcm.length - WIN) / HOP) + 1);
  const out = new Float32Array(frames * MEL);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let t = 0; t < frames; t++) {
    re.fill(0);
    im.fill(0);
    let mean = 0;
    for (let i = 0; i < WIN; i++) mean += pcm[t * HOP + i];
    mean /= WIN;
    for (let i = WIN - 1; i >= 0; i--) {
      const x = pcm[t * HOP + i] - mean;
      const before = i ? pcm[t * HOP + i - 1] - mean : x;
      re[i] = (x - 0.97 * before) * 32768 * hamming[i];
    }
    fft(re, im);
    for (let m = 0; m < MEL; m++) {
      let s = 0;
      for (const [k, w] of bank[m]) s += (re[k] * re[k] + im[k] * im[k]) * w;
      out[t * MEL + m] = Math.log(Math.max(s, 1.1920929e-7));
    }
  }
  return { data: out, frames };
}
/** Takes the average of every band away: the microphone and the room, not the voice. */
export function level(data: Float32Array, frames: number): Float32Array {
  const out = new Float32Array(data.length);
  for (let m = 0; m < MEL; m++) {
    let mean = 0;
    for (let t = 0; t < frames; t++) mean += data[t * MEL + m];
    mean /= Math.max(1, frames);
    for (let t = 0; t < frames; t++) out[t * MEL + m] = data[t * MEL + m] - mean;
  }
  return out;
}
