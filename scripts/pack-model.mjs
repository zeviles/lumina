// Makes public/voice/model.bin, the speech model that ships in the app, from NVIDIA's Parakeet 110M (CC BY 4.0). The
// original (132 MB) is fetched once into build/voice and checked. Its 8-bit weights become 5 bits, with a scale for every
// 64 of them; src/voice/unpack.ts turns that back into the file the engine reads.
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const URL_ = 'https://huggingface.co/VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8/resolve/43869f73831659dd8b0ccee617ee42474b7aa974/model.int8.onnx';
const SHA = '9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a';
const BLOCK = 64;
const L = 15;
const here = (p) => new URL(`../${p}`, import.meta.url);
const original = here('build/voice/model.int8.onnx');
const target = here('public/voice/model.bin');

export async function packModel() {
  if (fs.existsSync(target)) return;
  if (!fs.existsSync(original)) {
    console.log('Fetching the speech model (132 MB, once)…');
    const r = await fetch(URL_);
    if (!r.ok) throw new Error(`The speech model: HTTP ${r.status}`);
    fs.mkdirSync(new URL('.', original), { recursive: true });
    fs.writeFileSync(original, Buffer.from(await r.arrayBuffer()));
  }
  const file = fs.readFileSync(original);
  if (crypto.createHash('sha256').update(file).digest('hex') !== SHA) throw new Error('build/voice/model.int8.onnx is damaged: delete it and build again');
  fs.writeFileSync(target, pack(file));
  console.log(`Speech model: ${(fs.statSync(target).size / 1e6).toFixed(1)} MB`);
}

// ───── Just enough of the ONNX format (protobuf) to find the tables ─────
function* fields(b, from, to) {
  let p = from;
  const varint = () => {
    let v = 0;
    for (let s = 1; ; s *= 128) {
      const x = b[p++];
      v += (x & 127) * s;
      if (x < 128) return v;
    }
  };
  while (p < to) {
    const tag = varint();
    const kind = tag & 7;
    if (kind === 0) yield { no: tag >> 3, value: varint(), at: p, end: p };
    else {
      const size = kind === 2 ? varint() : kind === 1 ? 8 : 4;
      yield { no: tag >> 3, at: p, end: p + size };
      p += size;
    }
  }
}
const text = (b, f) => b.toString('utf8', f.at, f.end);
function tensor(b, f) {
  const t = { dims: [], name: '', type: 0, at: 0, size: 0, small: undefined };
  for (const x of fields(b, f.at, f.end)) {
    if (x.no === 1 && x.value !== undefined) t.dims.push(x.value);
    else if (x.no === 1) for (let p = x.at; p < x.end; ) { let v = 0, s = 1; for (;;) { const c = b[p++]; v += (c & 127) * s; s *= 128; if (c < 128) break; } t.dims.push(v); }
    else if (x.no === 2) t.type = x.value;
    else if (x.no === 5) t.small = x.value ?? b[x.at];
    else if (x.no === 8) t.name = text(b, x);
    else if (x.no === 9) (t.at = x.at), (t.size = x.end - x.at);
  }
  return t;
}

export function pack(b) {
  const graph = [...fields(b, 0, b.length)].find((f) => f.no === 7);
  const weights = new Map();
  const zeros = new Map();
  const blank = [];
  for (const f of fields(b, graph.at, graph.end)) {
    if (f.no === 5) {
      const t = tensor(b, f);
      weights.set(t.name, t);
    } else if (f.no === 1) {
      const inputs = [];
      let op = '';
      const found = [];
      for (const x of fields(b, f.at, f.end)) {
        if (x.no === 1) inputs.push(text(b, x));
        else if (x.no === 4) op = text(b, x);
        else if (x.no === 5) for (const y of fields(b, x.at, x.end)) if (y.no === 5 && y.end - y.at > 1e6) found.push(tensor(b, y));
      }
      if (op === 'MatMulInteger' || op === 'ConvInteger') zeros.set(inputs[1], inputs[3]);
      // The table of positions reaches 400 s to both sides. Lumina listens to 16 s at a time: the far ends stay empty.
      for (const t of found) {
        const [, rows, cols] = t.dims;
        const near = 400;
        const mid = (rows - 1) / 2;
        blank.push([t.at, (mid - near) * cols * 4], [t.at + (mid + near + 1) * cols * 4, (mid - near) * cols * 4]);
      }
    }
  }
  const tables = [];
  for (const [name, zero] of zeros) {
    const t = weights.get(name);
    if (!t || t.size < 20_000) continue;
    const z = weights.get(zero);
    const flat = t.dims.length === 2;
    const cols = flat ? t.dims[0] : t.size / t.dims[0];
    tables.push({ at: t.at, rows: flat ? t.dims[1] : t.dims[0], cols, turned: flat, z: z.size ? b[z.at] : (z.small ?? 0), plain: t.type === 2 });
  }
  if (!tables.length || tables.some((t) => !t.plain)) throw new Error('This is not the model it was made for');
  tables.sort((x, y) => x.at - y.at);
  const out = Buffer.from(b);
  for (const [at, size] of blank) out.fill(0, at, at + size);
  const scales = tables.map((t) => packTable(b, out, t));
  const head = Buffer.from(JSON.stringify({ size: b.length, tables: tables.map(({ plain: _, ...t }) => t) }));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  return zlib.gzipSync(Buffer.concat([out, ...scales, head, len]), { level: 9, strategy: zlib.constants.Z_HUFFMAN_ONLY });
}

/** Writes the steps where the weights were, and returns the scales. */
function packTable(b, to, { at, rows, cols, turned, z }) {
  const blocks = Math.ceil(cols / BLOCK);
  const out = Buffer.alloc(rows * blocks);
  let s = 0;
  const v = new Float64Array(BLOCK);
  const q = new Int8Array(BLOCK);
  const best = new Int8Array(BLOCK);
  const where = (r, k, i) => (turned ? at + (k * BLOCK + i) * rows + r : at + r * cols + k * BLOCK + i);
  for (let r = 0; r < rows; r++)
    for (let k = 0; k < blocks; k++) {
      const len = Math.min(BLOCK, cols - k * BLOCK);
      let top = 0;
      for (let i = 0; i < len; i++) {
        v[i] = b[where(r, k, i)] - z;
        top = Math.max(top, Math.abs(v[i]));
      }
      // A little less than the largest weight often fits the others better.
      let least = Infinity;
      let scale = 1;
      let before = 0;
      for (const f of [1, 0.92, 0.84, 0.76, 0.68]) {
        const u = Math.max(1, Math.min(255, Math.round((top * f * 16) / L)));
        if (u === before) continue;
        before = u;
        let miss = 0;
        for (let i = 0; i < len; i++) {
          q[i] = Math.max(-L, Math.min(L, Math.round((v[i] * 16) / u)));
          miss += (v[i] - (q[i] * u) / 16) ** 2;
        }
        if (miss < least) (least = miss), (scale = u), best.set(q);
      }
      out[s++] = scale;
      for (let i = 0; i < len; i++) to[where(r, k, i)] = best[i] + L;
    }
  return out;
}
