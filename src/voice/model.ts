// The speech model of "Spoken words": downloaded once (132 MB), in pieces that stay when the connection breaks, checked
// against its checksum and kept in a store of its own on the device. Nothing you watch ever leaves the device.
import { useSyncExternalStore } from 'react';
import { playableUrl } from '../lib/extensions';

const MODEL = {
  // One fixed version of the file: what the checksum below belongs to.
  url: 'https://huggingface.co/VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8/resolve/43869f73831659dd8b0ccee617ee42474b7aa974/model.int8.onnx',
  size: 131_652_171,
  sha256: '9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a',
};
export const MODEL_MB = Math.round(MODEL.size / 1e6);
const PIECE = 4 * 1024 * 1024;
const PIECES = Math.ceil(MODEL.size / PIECE);

export interface ModelState {
  state: 'unknown' | 'none' | 'loading' | 'ready';
  /** Bytes here so far. */
  got: number;
  error?: string;
}
let now: ModelState = { state: 'unknown', got: 0 };
const watchers = new Set<() => void>();
const set = (s: ModelState) => {
  now = s;
  watchers.forEach((w) => w());
};
export const modelState = () => now;
export function watchModel(w: () => void): () => void {
  watchers.add(w);
  return () => void watchers.delete(w);
}
export const useModel = () => useSyncExternalStore(watchModel, modelState);

// ───── The store ─────
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('lumina-voice', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('model');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  dbp.catch(() => (dbp = null));
  return dbp;
}
async function store<T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const t = (await db()).transaction('model', mode);
  const r = ask(t.objectStore('model'));
  return new Promise((res, rej) => {
    t.oncomplete = () => res(r.result);
    t.onerror = t.onabort = () => rej(t.error ?? new Error('no room left on this device'));
  });
}
const keyOf = (i: number) => `${MODEL.sha256.slice(0, 12)}:${i}`;
const DONE = `${MODEL.sha256.slice(0, 12)}:ok`;

/** Is it here already? Asked once, when a player or the settings open. */
export async function checkModel(): Promise<ModelState> {
  if (now.state !== 'unknown') return now;
  try {
    const keys = await store('readonly', (s) => s.getAllKeys());
    if (now.state !== 'unknown') return now;
    set(keys.includes(DONE) ? { state: 'ready', got: MODEL.size } : { state: 'none', got: Math.min(MODEL.size, keys.length * PIECE) });
  } catch {
    set({ state: 'none', got: 0 });
  }
  return now;
}

async function fetchPiece(i: number, signal: AbortSignal): Promise<ArrayBuffer> {
  const from = i * PIECE;
  const to = Math.min(MODEL.size, from + PIECE) - 1;
  let why: unknown;
  for (let go = 0; go < 6; go++) {
    if (go) await new Promise((r) => setTimeout(r, Math.min(15_000, 1000 * 2 ** go)));
    signal.throwIfAborted();
    try {
      // Every other time by way of the app itself: some networks only let one of the two through.
      const r = await fetch(go % 2 ? await playableUrl(MODEL.url) : MODEL.url, { headers: { Range: `bytes=${from}-${to}` }, signal });
      if (r.status !== 206) throw new Error(`HTTP ${r.status}`);
      const b = await r.arrayBuffer();
      if (b.byteLength !== to - from + 1) throw new Error('the connection broke off');
      return b;
    } catch (e) {
      signal.throwIfAborted();
      why = e;
    }
  }
  throw why;
}

let stop: AbortController | null = null;
/** Downloads what is still missing. Ends with the state 'ready', or 'none' with an error. */
export async function getModel(): Promise<ModelState> {
  await checkModel();
  if (now.state !== 'none') return now;
  const ctl = (stop = new AbortController());
  let got = now.got;
  set({ state: 'loading', got });
  try {
    const have = new Set(await store('readonly', (s) => s.getAllKeys()));
    const missing = Array.from({ length: PIECES }, (_, i) => i).filter((i) => !have.has(keyOf(i)));
    got = Math.min(MODEL.size, (PIECES - missing.length) * PIECE);
    // Two at a time: more would take the line away from the video.
    await Promise.all(
      [0, 1].map(async () => {
        for (let i = missing.shift(); i !== undefined; i = missing.shift()) {
          const b = await fetchPiece(i, ctl.signal);
          await store('readwrite', (s) => s.put(b, keyOf(i!)));
          got = Math.min(MODEL.size, got + b.byteLength);
          set({ state: 'loading', got });
        }
      }),
    );
    const whole = await readModel();
    const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', whole)), (x) => x.toString(16).padStart(2, '0')).join('');
    if (sum !== MODEL.sha256) {
      await store('readwrite', (s) => s.clear());
      throw new Error('the download was damaged, please try again');
    }
    await store('readwrite', (s) => s.put(1, DONE));
    set({ state: 'ready', got: MODEL.size });
  } catch (e: any) {
    const canceled = ctl.signal.aborted;
    ctl.abort();
    set({ state: 'none', got: canceled ? now.got : got, error: canceled ? undefined : String(e?.message ?? e) });
  }
  return now;
}
/** Stops the download; what's here stays for the next time. */
export const pauseModel = () => stop?.abort();

/** The whole file, for the worker. */
export async function readModel(): Promise<Uint8Array<ArrayBuffer>> {
  const all = new Uint8Array(MODEL.size);
  for (let i = 0; i < PIECES; i++) {
    const b = await store<ArrayBuffer | undefined>('readonly', (s) => s.get(keyOf(i)));
    if (!b) throw new Error('a part of it is missing');
    all.set(new Uint8Array(b), i * PIECE);
  }
  return all;
}
/** It couldn't be read back (cleared by the system): downloaded again when wanted. */
export async function removeModel() {
  stop?.abort();
  await store('readwrite', (s) => s.clear()).catch(() => {});
  set({ state: 'none', got: 0 });
}
