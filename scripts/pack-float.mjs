// Packs the small models whose weights are plain 32-bit numbers: the one that tells voices apart (WeSpeaker ResNet34,
// CC BY 4.0) and the two that read text in the picture (PaddleOCR PP-OCRv5 mobile, Apache 2.0). Every weight becomes a
// step of 63, with a scale for every 64 of them; src/voice/unfloat.ts turns that back. 48 MB become about 8.
import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

const HF = 'https://huggingface.co/';
const MODELS = [
  { url: `${HF}Wespeaker/wespeaker-voxceleb-resnet34-LM/resolve/f0c48c298fd835726c27956a5d617bad7115627e/voxceleb_resnet34_LM.onnx`, sha: '7bb2f06e9df17cdf1ef14ee8a15ab08ed28e8d0ef5054ee135741560df2ec068', from: 'build/voice/who.onnx', to: 'public/voice/who.bin' },
  { url: `${HF}PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/inference.onnx`, sha: 'a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d', from: 'build/eyes/det.onnx', to: 'public/eyes/find.bin' },
  { url: `${HF}PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/ed152b8b495f84de93cda5709d768548a9127622/inference.onnx`, sha: 'da72dc72ca4dc220df0dfde68c1dedc31c58d3e76a25871122e5056227d50092', from: 'build/eyes/rec.onnx', to: 'public/eyes/read.bin' },
];
const LETTERS = { url: `${HF}PaddlePaddle/PP-OCRv5_mobile_rec_onnx/resolve/ed152b8b495f84de93cda5709d768548a9127622/inference.yml`, from: 'build/eyes/rec.yml', to: 'public/eyes/letters.txt' };
const here = (p) => new URL(`../${p}`, import.meta.url);
const BLOCK = 64;
const L = 31;

async function original(m) {
  if (!fs.existsSync(here(m.from))) {
    console.log(`Fetching ${m.from} (once)…`);
    const r = await fetch(m.url);
    if (!r.ok) throw new Error(`${m.from}: HTTP ${r.status}`);
    fs.mkdirSync(new URL('.', here(m.from)), { recursive: true });
    fs.writeFileSync(here(m.from), Buffer.from(await r.arrayBuffer()));
  }
  const b = fs.readFileSync(here(m.from));
  if (m.sha && crypto.createHash('sha256').update(b).digest('hex') !== m.sha) throw new Error(`${m.from} is damaged: delete it and build again`);
  return b;
}
export async function packFloats() {
  for (const m of MODELS) {
    if (fs.existsSync(here(m.to))) continue;
    fs.mkdirSync(new URL('.', here(m.to)), { recursive: true });
    fs.writeFileSync(here(m.to), pack(await original(m)));
    console.log(`${m.to}: ${(fs.statSync(here(m.to)).size / 1e6).toFixed(1)} MB`);
  }
  if (!fs.existsSync(here(LETTERS.to))) {
    const yml = (await original(LETTERS)).toString('utf8').replace(/\r/g, '');
    const list = yml.split('character_dict:\n')[1].split('\n').filter((l) => /^ {2}- /.test(l)).map((l) => {
      const t = l.slice(4);
      return /^'.*'$/.test(t) ? t.slice(1, -1).replace(/''/g, "'") : /^".*"$/.test(t) ? JSON.parse(t) : t;
    });
    if (list.length !== 18383) throw new Error(`letters.txt: ${list.length} letters`);
    fs.writeFileSync(here(LETTERS.to), list.join('\n'));
  }
}

// ───── Just enough of the ONNX format (protobuf) to find the weights ─────
function* fields(b, p, to) {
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
    if (kind === 0) yield { no: Math.floor(tag / 8), value: varint() };
    else {
      const size = kind === 2 ? varint() : kind === 1 ? 8 : 4;
      yield { no: Math.floor(tag / 8), at: p, end: p + size };
      p += size;
    }
  }
}
export function pack(b) {
  const tensors = [];
  const tensor = (f) => {
    const t = { dims: [], type: 0, at: 0, size: 0 };
    for (const x of fields(b, f.at, f.end)) {
      if (x.no === 1 && x.value !== undefined) t.dims.push(x.value);
      else if (x.no === 1) for (let p = x.at; p < x.end; ) { let v = 0, s = 1; for (;;) { const c = b[p++]; v += (c & 127) * s; s *= 128; if (c < 128) break; } t.dims.push(v); }
      else if (x.no === 2) t.type = x.value;
      else if (x.no === 9) (t.at = x.at), (t.size = x.end - x.at);
    }
    if (t.type === 1 && t.size >= 4096 && t.dims.length > 1) tensors.push(t);
  };
  const graph = [...fields(b, 0, b.length)].find((f) => f.no === 7);
  for (const f of fields(b, graph.at, graph.end)) {
    if (f.no === 5) tensor(f);
    else if (f.no === 1) for (const x of fields(b, f.at, f.end)) if (x.no === 5) for (const y of fields(b, x.at, x.end)) if (y.no === 5 && y.at !== undefined) tensor(y);
  }
  const out = Buffer.from(b);
  const scales = [];
  const steps = [];
  const v = new Float64Array(BLOCK);
  for (const t of tensors) {
    const n = t.size / 4;
    const cols = n / t.dims[0];
    const q = Buffer.alloc(n);
    for (let r = 0; r < t.dims[0]; r++)
      for (let c = 0; c < cols; c += BLOCK) {
        const len = Math.min(BLOCK, cols - c);
        let top = 0;
        for (let i = 0; i < len; i++) top = Math.max(top, Math.abs((v[i] = b.readFloatLE(t.at + (r * cols + c + i) * 4))));
        let least = Infinity;
        let scale = 0;
        for (const f of [1, 0.94, 0.88, 0.8]) {
          const u = (top * f) / L || 1e-12;
          let miss = 0;
          for (let i = 0; i < len; i++) miss += (v[i] - Math.max(-L, Math.min(L, Math.round(v[i] / u))) * u) ** 2;
          if (miss < least) (least = miss), (scale = Math.fround(u));
        }
        scales.push(scale);
        for (let i = 0; i < len; i++) q[r * cols + c + i] = Math.max(-L, Math.min(L, Math.round(v[i] / scale))) + L;
      }
    out.fill(0, t.at, t.at + t.size);
    steps.push(q);
  }
  const head = Buffer.from(JSON.stringify({ size: b.length, scales: scales.length, tables: tensors.map((t) => [t.at, t.dims[0], t.size / 4 / t.dims[0]]) }));
  const len = Buffer.alloc(4);
  len.writeUInt32LE(head.length);
  return zlib.gzipSync(Buffer.concat([out, Buffer.from(Float32Array.from(scales).buffer), ...steps, head, len]), { level: 9 });
}
if (process.argv[1]?.endsWith('pack-float.mjs')) await packFloats();
