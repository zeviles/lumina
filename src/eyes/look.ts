// Looks at one picture of the video and says which foreign text is in it. The worker starts when it is first needed and
// goes two minutes after the last look.
import type { Block } from './read';
import type { FromEyes, ToEyes } from './worker';
import EyesWorker from './worker?worker&inline';

let shared: Promise<Worker> | null = null;
let running: Worker | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
let turns = 0;
const waiting = new Map<number, { ok(b: { blocks: Block[]; ms: number }): void; no(e: Error): void }>();
const file = async (name: string) => {
  const r = await fetch(new URL(name, document.baseURI));
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r;
};
const unpack = (name: string) => file(name).then((r) => new Response(r.body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
function drop() {
  clearTimeout(idle);
  running?.terminate();
  running = shared = null;
  waiting.forEach((w) => w.no(new Error('stopped')));
  waiting.clear();
}
async function start(): Promise<Worker> {
  const [engine, find, read, letters] = await Promise.all([unpack('voice/ort.wasm.bin'), unpack('eyes/find.bin'), unpack('eyes/read.bin'), file('eyes/letters.txt').then((r) => r.text())]);
  const w = (running = new EyesWorker());
  await new Promise<void>((res, rej) => {
    w.onerror = (e) => rej(new Error(e.message || 'it could not start'));
    w.onmessage = (e: MessageEvent<FromEyes>) => {
      const m = e.data;
      if (m.type === 'ready') res();
      else if (m.type === 'seen') waiting.get(m.id)?.ok({ blocks: m.blocks, ms: m.ms }), waiting.delete(m.id);
      else rej(new Error(m.why)), drop();
    };
    w.postMessage({ type: 'load', engine, find, read, letters: letters.replace(/\r/g, '') } satisfies ToEyes, [engine, find, read]);
  });
  return w;
}
/** Gets ready, so the first sign doesn't wait for it. */
export function wake(): Promise<Worker> {
  clearTimeout(idle);
  shared ??= start();
  shared.catch(drop);
  return shared;
}
export async function look(pic: ImageData): Promise<{ blocks: Block[]; ms: number }> {
  const w = await wake();
  const id = ++turns;
  const data = pic.data.buffer as ArrayBuffer;
  const out = new Promise<{ blocks: Block[]; ms: number }>((ok, no) => waiting.set(id, { ok, no }));
  w.postMessage({ type: 'look', id, data, w: pic.width, h: pic.height } satisfies ToEyes, [data]);
  return out.finally(() => {
    clearTimeout(idle);
    idle = setTimeout(drop, 120_000);
  });
}
