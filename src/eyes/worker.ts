// Runs the two models that read text in the picture (read.ts) away from the player, on one processor core.
import * as ort from 'onnxruntime-web/wasm';
import { unfloat } from '../voice/unfloat';
import { type Block, joinLines, type Models, readPicture } from './read';

export type ToEyes = { type: 'load'; engine: ArrayBuffer; find: ArrayBuffer; read: ArrayBuffer; letters: string } | { type: 'look'; id: number; data: ArrayBuffer; w: number; h: number };
export type FromEyes = { type: 'ready' } | { type: 'failed'; why: string } | { type: 'seen'; id: number; blocks: Block[]; ms: number };
const say = (m: FromEyes) => (self as unknown as Worker).postMessage(m);
let models: Models | null = null;

async function handle(m: ToEyes) {
  if (m.type === 'load') {
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = m.engine;
    ort.env.logLevel = 'error';
    const open = (b: ArrayBuffer) => ort.InferenceSession.create(unfloat(new Uint8Array(b)), { executionProviders: ['wasm'], logSeverityLevel: 3 });
    const [f, r] = [await open(m.find), await open(m.read)];
    models = {
      letters: ['', ...m.letters.split('\n'), ' '],
      async find(x, h, w) {
        const o = await f.run({ [f.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, h, w]) });
        return o[f.outputNames[0]].data as Float32Array;
      },
      async read(x, w) {
        const o = (await r.run({ [r.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 48, w]) }))[r.outputNames[0]];
        return { data: o.data as Float32Array, steps: o.dims[1], letters: o.dims[2] };
      },
    };
    return say({ type: 'ready' });
  }
  const t = performance.now();
  const found = await readPicture({ data: new Uint8ClampedArray(m.data), w: m.w, h: m.h }, models!);
  say({ type: 'seen', id: m.id, blocks: joinLines(found), ms: performance.now() - t });
}
let turn = Promise.resolve();
self.onmessage = (e: MessageEvent<ToEyes>) => {
  turn = turn.then(() => handle(e.data)).catch((err) => say({ type: 'failed', why: String(err?.message ?? err) }));
};
