// The small models as they ship in the app (scripts/pack-float.mjs), turned back into the files the engine reads.
const BLOCK = 64;
const L = 31;

/** Layout: the file with nothing where the weights go, the scales, the steps (0 – 62), the head, its length (4 bytes). */
export function unfloat(b: Uint8Array): Uint8Array {
  const end = b.length - 4;
  const start = end - new DataView(b.buffer, b.byteOffset).getUint32(end, true);
  const { size, scales, tables } = JSON.parse(new TextDecoder().decode(b.subarray(start, end))) as { size: number; scales: number; tables: [number, number, number][] };
  const out = b.slice(0, size);
  const scale = new Float32Array(b.slice(size, size + scales * 4).buffer);
  let s = 0;
  let q = size + scales * 4;
  for (const [at, rows, cols] of tables) {
    const v = new Float32Array(rows * cols);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c += BLOCK) {
        const u = scale[s++];
        for (let i = r * cols + c, z = Math.min(i + BLOCK, (r + 1) * cols); i < z; i++) v[i] = (b[q++] - L) * u;
      }
    out.set(new Uint8Array(v.buffer), at);
  }
  return out;
}
