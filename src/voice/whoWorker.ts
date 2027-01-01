// Runs the model that tells voices apart (voiceprint.ts) away from the picture, on one processor core.
import * as ort from 'onnxruntime-web/wasm';
import { unfloat } from './unfloat';
import { level, MEL, printMel } from './voiceprint';
import { unit } from './whose';

export type ToWho = { type: 'load'; engine: ArrayBuffer; model: ArrayBuffer } | { type: 'print'; id: number; sound: Float32Array };
export type FromWho = { type: 'ready' } | { type: 'failed'; why: string } | { type: 'printed'; id: number; print: Float32Array | null; pitch: number; ms: number };
const say = (m: FromWho) => (self as unknown as Worker).postMessage(m);
let session: ort.InferenceSession | null = null;

/** How high a voice is (Hz): the distance at which the sound repeats itself, over its clear moments. 0: can't be told. */
export function pitchOf(pcm: Float32Array): number {
  // Every fourth sample is enough: 4000 a second.
  const x = new Float32Array(pcm.length >> 2);
  for (let i = 0; i < x.length; i++) x[i] = (pcm[i * 4] + pcm[i * 4 + 1] + pcm[i * 4 + 2] + pcm[i * 4 + 3]) / 4;
  const out: number[] = [];
  for (let at = 0; at + 320 <= x.length; at += 120) {
    let e = 0;
    for (let i = 0; i < 200; i++) e += x[at + i] ** 2;
    if (e < 0.02) continue;
    let best = 0;
    let lag = 0;
    for (let l = 10; l <= 57; l++) {
      let c = 0;
      let n = 0;
      for (let i = 0; i < 200; i++) (c += x[at + i] * x[at + i + l]), (n += x[at + i + l] ** 2);
      const r = c / Math.sqrt(e * n + 1e-9);
      if (r > best + 0.02) (best = r), (lag = l);
    }
    if (best > 0.72) out.push(4000 / lag);
  }
  return out.length < 4 ? 0 : out.sort((a, b) => a - b)[out.length >> 1];
}

async function handle(m: ToWho) {
  if (m.type === 'load') {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = m.engine;
    ort.env.logLevel = 'error';
    session = await ort.InferenceSession.create(unfloat(new Uint8Array(m.model)), { executionProviders: ['wasm'] });
    return say({ type: 'ready' });
  }
  const t = performance.now();
  const { data, frames } = printMel(m.sound);
  if (frames < 40) return say({ type: 'printed', id: m.id, print: null, pitch: 0, ms: 0 });
  const o = await session!.run({ feats: new ort.Tensor('float32', level(data, frames), [1, frames, MEL]) });
  const print = unit(Float32Array.from(o.embs.data as Float32Array));
  o.embs.dispose();
  say({ type: 'printed', id: m.id, print, pitch: pitchOf(m.sound), ms: performance.now() - t });
}
let turn = Promise.resolve();
self.onmessage = (e: MessageEvent<ToWho>) => {
  turn = turn.then(() => handle(e.data)).catch((err) => say({ type: 'failed', why: String(err?.message ?? err) }));
};
