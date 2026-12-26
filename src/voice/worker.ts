// Runs the speech model away from the picture, on one processor core, so the video stays smooth.
import * as ort from 'onnxruntime-web/wasm';
import { unpackModel } from './unpack';
import { melOf, type WordCost, wordCosts, type Word, wordsOf } from './ear';

export type ToWorker =
  | { type: 'load'; engine: ArrayBuffer; model: ArrayBuffer; pieces: string[]; common: string[] }
  | { type: 'names'; names: string[] }
  | { type: 'hear'; id: number; sound: Float32Array; from: number };
export type FromWorker = { type: 'ready' } | { type: 'failed'; why: string } | { type: 'heard'; id: number; words: Word[]; ms: number };

let session: ort.InferenceSession | null = null;
let pieces: string[] = [];
let common: string[] = [];
let cost: WordCost = () => 0;
const say = (m: FromWorker) => (self as unknown as Worker).postMessage(m);

async function handle(m: ToWorker) {
  if (m.type === 'load') {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = m.engine;
    ort.env.logLevel = 'error';
    ({ pieces, common } = m);
    cost = wordCosts(common);
    session = await ort.InferenceSession.create(unpackModel(new Uint8Array(m.model)), { executionProviders: ['wasm'] });
    say({ type: 'ready' });
  } else if (m.type === 'names') cost = wordCosts(common, m.names);
  else {
    const t = performance.now();
    const { data, frames } = melOf(m.sound);
    const out = await session!.run({
      audio_signal: new ort.Tensor('float32', data, [1, 80, frames]),
      length: new ort.Tensor('int64', BigInt64Array.of(BigInt(frames)), [1]),
    });
    const p = out.logprobs;
    const words = wordsOf(p.data as Float32Array, p.dims[1], pieces, m.from, cost);
    p.dispose();
    say({ type: 'heard', id: m.id, words, ms: performance.now() - t });
  }
}
let turn = Promise.resolve();
self.onmessage = (e: MessageEvent<ToWorker>) => {
  turn = turn.then(() => handle(e.data)).catch((err) => say({ type: 'failed', why: String(err?.message ?? err) }));
};
