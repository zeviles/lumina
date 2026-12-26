// The speech model as it ships in the app: its 8-bit weights rounded to 5 bits (scripts/pack-model.mjs), 132 MB made
// into less than half. Turned back here, in place, into the file the engine reads: as fast as before, and in a test it
// heard as well as the original (4 bits didn't).

/** Weights that share a scale. */
const BLOCK = 64;
/** One table of weights in the model's file: `rows` × `cols`, starting at `at`; `z` is its zero point. */
interface Table {
  at: number;
  rows: number;
  cols: number;
  /** Stored column by column. */
  turned: boolean;
  z: number;
}

/** Layout: the file with steps (0 – 30) for weights, then the scales, the head as JSON, and the head's length (4 bytes). */
export function unpackModel(b: Uint8Array): Uint8Array {
  const end = b.length - 4;
  const start = end - new DataView(b.buffer, b.byteOffset).getUint32(end, true);
  const { size, tables } = JSON.parse(new TextDecoder().decode(b.subarray(start, end))) as { size: number; tables: Table[] };
  let s = size;
  const value = new Uint8Array(32);
  for (const { at, rows, cols, turned, z } of tables)
    for (let r = 0; r < rows; r++) {
      const step = turned ? rows : 1;
      let o = turned ? at + r : at + r * cols;
      for (let c = 0; c < cols; c += BLOCK) {
        const scale = b[s++] / 16;
        for (let q = 0; q < 31; q++) value[q] = Math.max(0, Math.min(255, Math.round((q - 15) * scale) + z));
        for (let i = Math.min(BLOCK, cols - c); i > 0; i--, o += step) b[o] = value[b[o]];
      }
    }
  return b.subarray(0, size);
}
