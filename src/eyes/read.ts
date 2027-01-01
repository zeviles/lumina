// Reads text in a picture, for translating signs, letters and phone screens (see ScreenText.tsx). Two small models from
// PaddleOCR (PP-OCRv5 mobile, Apache 2.0): one marks where text is, one reads it: Japanese, Chinese and English. Pure
// code: the models come in as functions, so it can be tested alone.

export interface Picture {
  /** RGBA. */
  data: Uint8ClampedArray | Uint8Array;
  w: number;
  h: number;
}
/** A box around text, turned by `angle` (radians): middle and size in pixels of the picture. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
}
export interface Found extends Box {
  text: string;
  /** 0 to 1. */
  sure: number;
  /** Written from top to bottom. */
  down: boolean;
  /** Colours of the letters and of what's behind them, and how even that is (0: one colour). */
  ink: [number, number, number];
  paper: [number, number, number];
  rough: number;
}
export interface Models {
  /** 1×3×h×w in, h×w of probabilities out. */
  find(x: Float32Array, h: number, w: number): Promise<Float32Array>;
  /** 1×3×48×w in, steps × letters out. */
  read(x: Float32Array, w: number): Promise<{ data: Float32Array; steps: number; letters: number }>;
  letters: string[];
}

/** Scripts that someone who reads English can't read. */
export const FOREIGN = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Thai}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}\p{Script=Greek}]/u;

const MEAN = [0.485, 0.456, 0.406];
const DEV = [0.229, 0.224, 0.225];
/** The colour at a point between pixels; outside the picture its edge. */
function at(p: Picture, x: number, y: number, c: number): number {
  const x0 = Math.max(0, Math.min(p.w - 1, Math.floor(x)));
  const y0 = Math.max(0, Math.min(p.h - 1, Math.floor(y)));
  const x1 = Math.min(p.w - 1, x0 + 1);
  const y1 = Math.min(p.h - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0));
  const fy = Math.max(0, Math.min(1, y - y0));
  const d = p.data;
  const a = d[(y0 * p.w + x0) * 4 + c] * (1 - fx) + d[(y0 * p.w + x1) * 4 + c] * fx;
  const b = d[(y1 * p.w + x0) * 4 + c] * (1 - fx) + d[(y1 * p.w + x1) * 4 + c] * fx;
  return a * (1 - fy) + b * fy;
}

/** Where text is. `side`: how large the picture is looked at. */
export async function findText(p: Picture, m: Models, side = 736): Promise<Box[]> {
  const s = side / Math.max(p.w, p.h);
  const w = Math.max(32, Math.round((p.w * s) / 32) * 32);
  const h = Math.max(32, Math.round((p.h * s) / 32) * 32);
  const x = new Float32Array(3 * w * h);
  const [kx, ky] = [p.w / w, p.h / h];
  for (let i = 0; i < h; i++)
    for (let j = 0; j < w; j++)
      // Blue first: that's the order it was trained in.
      for (let c = 0; c < 3; c++) x[c * w * h + i * w + j] = (at(p, (j + 0.5) * kx - 0.5, (i + 0.5) * ky - 0.5, 2 - c) / 255 - MEAN[c]) / DEV[c];
  const map = await m.find(x, h, w);
  const seen = new Uint8Array(w * h);
  const out: Box[] = [];
  const stack: number[] = [];
  for (let k = 0; k < w * h; k++) {
    if (seen[k] || map[k] < 0.3) continue;
    stack.push(k);
    seen[k] = 1;
    let sum = 0;
    let n = 0;
    const edge: [number, number][] = [];
    while (stack.length) {
      const q = stack.pop()!;
      const [qx, qy] = [q % w, (q / w) | 0];
      sum += map[q];
      n++;
      let rim = false;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const [nx, ny] = [qx + dx, qy + dy];
        if (nx < 0 || ny < 0 || nx >= w || ny >= h || map[ny * w + nx] < 0.3) {
          rim = true;
          continue;
        }
        if (!seen[ny * w + nx]) (seen[ny * w + nx] = 1), stack.push(ny * w + nx);
      }
      if (rim) edge.push([qx, qy]);
    }
    if (n < 12 || sum / n < 0.55) continue;
    const r = tightBox(edge);
    // The map marks the middle of the letters: out again to their edges.
    const grow = (r.w * r.h * 1.6) / (2 * (r.w + r.h));
    r.w += 2 * grow;
    r.h += 2 * grow;
    if (Math.min(r.w, r.h) < 6) continue;
    out.push({ x: (r.x + 0.5) * kx, y: (r.y + 0.5) * ky, w: r.w * kx, h: r.h * ky, angle: r.angle });
  }
  return out;
}
/** The smallest box, turned any way, around these points; `w` runs along the reading direction nearest to level. */
export function tightBox(points: [number, number][]): Box {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (l: [number, number][]) => {
    const o: [number, number][] = [];
    for (const q of l) {
      while (o.length > 1 && (o[o.length - 1][0] - o[o.length - 2][0]) * (q[1] - o[o.length - 2][1]) - (o[o.length - 1][1] - o[o.length - 2][1]) * (q[0] - o[o.length - 2][0]) <= 0) o.pop();
      o.push(q);
    }
    return o.slice(0, -1);
  };
  const hull = p.length < 3 ? p : [...half(p), ...half([...p].reverse())];
  let best: Box | null = null;
  const tries = new Set([0]);
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length];
    // Anything within a few degrees of level is level: letters are drawn on a grid of pixels.
    let t = Math.atan2(b[1] - a[1], b[0] - a[0]) % (Math.PI / 2);
    if (t > Math.PI / 4) t -= Math.PI / 2;
    if (t < -Math.PI / 4) t += Math.PI / 2;
    if (Math.abs(t) > 0.06) tries.add(t);
  });
  for (const t of tries) {
    const [c, s] = [Math.cos(t), Math.sin(t)];
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of hull) {
      const u = x * c + y * s;
      const v = -x * s + y * c;
      x0 = Math.min(x0, u);
      x1 = Math.max(x1, u);
      y0 = Math.min(y0, v);
      y1 = Math.max(y1, v);
    }
    const [w, h] = [x1 - x0 + 1, y1 - y0 + 1];
    // Level wins unless turning saves a good deal.
    if (best && w * h > best.w * best.h * (best.angle === 0 ? 0.85 : 1)) continue;
    const [u, v] = [(x0 + x1) / 2, (y0 + y1) / 2];
    best = { x: u * c - v * s, y: u * s + v * c, w, h, angle: t };
  }
  return best!;
}

/** A strip 48 high cut out of the picture, straightened. `cells`: letters under each other, laid side by side. */
function strip(p: Picture, b: Box, how: 'level' | 'turned' | 'cells', cells: [number, number][] = []) {
  const [c, s] = [Math.cos(b.angle), Math.sin(b.angle)];
  const H = 48;
  const long = how === 'level' ? b.w / b.h : b.h / b.w;
  const w = Math.max(32, Math.min(1600, Math.round(how === 'cells' ? cells.reduce((n, [a, z]) => n + (Math.max(b.w * 0.8, (z - a) * b.h) / b.w) * H, 0) : long * H)));
  const x = new Float32Array(3 * H * w);
  let cell = 0;
  let from = 0;
  for (let j = 0; j < w; j++) {
    let u = (j + 0.5) / w;
    if (how === 'cells') {
      let wide = (Math.max(b.w * 0.8, (cells[cell][1] - cells[cell][0]) * b.h) / b.w) * H;
      while (j - from >= wide && cell < cells.length - 1) {
        from += wide;
        cell++;
        wide = (Math.max(b.w * 0.8, (cells[cell][1] - cells[cell][0]) * b.h) / b.w) * H;
      }
      u = (j - from + 0.5) / wide;
    }
    for (let i = 0; i < H; i++) {
      const v = (i + 0.5) / H;
      // Place inside the box, 0 to 1.
      const [bx, by] = how === 'level' ? [u, v] : how === 'turned' ? [1 - v, u] : [u, cells[cell][0] + v * (cells[cell][1] - cells[cell][0])];
      const dx = (bx - 0.5) * b.w;
      const dy = (by - 0.5) * b.h;
      const px = b.x + dx * c - dy * s;
      const py = b.y + dx * s + dy * c;
      for (let k = 0; k < 3; k++) x[k * H * w + i * w + j] = at(p, px, py, 2 - k) / 127.5 - 1;
    }
  }
  return { x, w };
}
/** The letters of a column, by the empty rows between them; even cells when there are none. */
function cellsOf(p: Picture, b: Box): [number, number][] {
  const n = Math.max(1, Math.round(b.h / b.w));
  const rows = Math.round(Math.min(600, b.h));
  const [c, s] = [Math.cos(b.angle), Math.sin(b.angle)];
  const busy = new Float32Array(rows);
  for (let i = 0; i < rows; i++) {
    let lo = 255;
    let hi = 0;
    for (let j = 2; j < 22; j++) {
      const dx = (j / 23 - 0.5) * b.w;
      const dy = ((i + 0.5) / rows - 0.5) * b.h;
      const g = at(p, b.x + dx * c - dy * s, b.y + dx * s + dy * c, 1);
      lo = Math.min(lo, g);
      hi = Math.max(hi, g);
    }
    busy[i] = hi - lo;
  }
  const size = rows / n;
  const cuts = [0];
  for (let k = 1; k < n; k++) {
    // The quietest row near where the letter should end.
    const mid = k * size;
    let best = Math.round(mid);
    let least = Infinity;
    for (let i = Math.round(mid - size * 0.3); i <= mid + size * 0.3; i++) {
      const v = busy[i] + Math.abs(i - mid) * (20 / size);
      if (v < least) (least = v), (best = i);
    }
    cuts.push(best);
  }
  cuts.push(rows);
  return cuts.slice(0, -1).map((a, i) => [a / rows, cuts[i + 1] / rows]);
}

async function readStrip(s: { x: Float32Array; w: number }, m: Models): Promise<{ text: string; sure: number }> {
  const { data, steps, letters } = await m.read(s.x, s.w);
  let text = '';
  let sum = 0;
  let n = 0;
  let last = 0;
  for (let t = 0; t < steps; t++) {
    let b = 0;
    for (let k = 1; k < letters; k++) if (data[t * letters + k] > data[t * letters + b]) b = k;
    if (b && b !== last) {
      text += m.letters[b] ?? '';
      sum += data[t * letters + b];
      n++;
    }
    last = b;
  }
  return { text: text.trim(), sure: n ? sum / n : 0 };
}

/** Letters and what they stand on: most of the box is one, what differs most from it the other. */
function colours(p: Picture, b: Box) {
  const [c, s] = [Math.cos(b.angle), Math.sin(b.angle)];
  const px: [number, number, number][] = [];
  const n = 30;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      const dx = ((j + 0.5) / n - 0.5) * b.w * 0.88;
      const dy = ((i + 0.5) / n - 0.5) * b.h * 0.88;
      px.push([0, 1, 2].map((k) => at(p, b.x + dx * c - dy * s, b.y + dx * s + dy * c, k)) as [number, number, number]);
    }
  const mid = (l: number[]) => l.sort((x, z) => x - z)[l.length >> 1];
  const mean = (l: [number, number, number][]) => [0, 1, 2].map((k) => mid(l.map((q) => q[k]))) as [number, number, number];
  const off = (q: number[], r: number[]) => Math.abs(q[0] - r[0]) + Math.abs(q[1] - r[1]) + Math.abs(q[2] - r[2]);
  // The commonest colour, in coarse steps, is the paper.
  const many = new Map<number, [number, number, number][]>();
  for (const q of px) {
    const k = ((q[0] >> 5) << 6) | ((q[1] >> 5) << 3) | (q[2] >> 5);
    many.set(k, [...(many.get(k) ?? []), q]);
  }
  const paper = mean([...many.values()].sort((x, z) => z.length - x.length)[0]);
  const by = px.map((q) => ({ q, d: off(q, paper) })).sort((x, z) => x.d - z.d);
  const ink = mean(by.slice(-Math.round(px.length * 0.08)).map((x) => x.q));
  // Bold letters can fill more than half of it: what the edge is made of is the paper.
  let edge = 0;
  px.forEach((q, i) => {
    const [r, k] = [(i / n) | 0, i % n];
    if (r < 2 || k < 2 || r >= n - 2 || k >= n - 2) edge += off(q, paper) <= off(q, ink) ? 1 : -1;
  });
  const swap = edge < 0;
  const under = swap ? ink : paper;
  const near = px.map((q) => off(q, under)).sort((x, z) => x - z).slice(0, Math.round(px.length * (swap ? 0.3 : 0.45)));
  const rough = near.reduce((m, x) => m + x, 0) / near.length / 3;
  return { ink: swap ? paper : ink, paper: under, rough };
}

/** Every piece of foreign text in the picture that is large enough to matter. */
export async function readPicture(p: Picture, m: Models, o: { side?: number; most?: number; small?: number } = {}): Promise<Found[]> {
  const boxes = (await findText(p, m, o.side)).filter((b) => Math.min(b.w, b.h) >= p.h * (o.small ?? 0.026)).sort((a, b) => b.w * b.h - a.w * a.h).slice(0, o.most ?? 14);
  const out: Found[] = [];
  for (const b of boxes) {
    const down = b.h > b.w * 1.5;
    let got = await readStrip(strip(p, b, down ? 'turned' : 'level'), m);
    if (down) {
      const other = await readStrip(strip(p, b, 'cells', cellsOf(p, b)), m);
      if (other.sure * Math.sqrt(other.text.length) > got.sure * Math.sqrt(got.text.length)) got = other;
    }
    if (!got.text || got.sure < 0.6 || !FOREIGN.test(got.text)) continue;
    out.push({ ...b, ...got, down, ...colours(p, b) });
  }
  return out;
}

export interface Block extends Found {
  parts: number;
}
/** Lines and columns that belong together become one text, in reading order. */
export function joinLines(list: Found[]): Block[] {
  const left = [...list];
  const out: Block[] = [];
  while (left.length) {
    const group = [left.shift()!];
    for (let k = 0; k < left.length; k++) {
      const b = left[k];
      const near = group.some((a) => {
        if (a.down !== b.down || Math.abs(a.angle - b.angle) > 0.15) return false;
        const size = (q: Found) => (q.down ? q.w : q.h);
        const big = Math.max(size(a), size(b));
        if (Math.min(size(a), size(b)) < big * 0.62) return false;
        const [c, s] = [Math.cos(a.angle), Math.sin(a.angle)];
        const dx = (b.x - a.x) * c + (b.y - a.y) * s;
        const dy = -(b.x - a.x) * s + (b.y - a.y) * c;
        const [across, along, la, lb] = a.down ? [Math.abs(dx), dy, a.h, b.h] : [Math.abs(dy), dx, a.w, b.w];
        // Next to each other, with starts or middles that line up.
        return across < big * 2 && across > big * 0.5 && (Math.abs(along) < big || Math.abs(along - lb / 2 + la / 2) < big || Math.abs(along + lb / 2 - la / 2) < big);
      });
      if (near) {
        group.push(...left.splice(k, 1));
        k = -1;
      }
    }
    const a = group[0];
    const [c, s] = [Math.cos(a.angle), Math.sin(a.angle)];
    const place = group.map((g) => ({ g, u: g.x * c + g.y * s, v: -g.x * s + g.y * c }));
    // Columns are read from the right, lines from the top.
    place.sort((p, q) => (a.down ? q.u - p.u : p.v - q.v));
    const u0 = Math.min(...place.map((p) => p.u - p.g.w / 2));
    const u1 = Math.max(...place.map((p) => p.u + p.g.w / 2));
    const v0 = Math.min(...place.map((p) => p.v - p.g.h / 2));
    const v1 = Math.max(...place.map((p) => p.v + p.g.h / 2));
    const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
    out.push({
      ...a,
      x: u * c - v * s,
      y: u * s + v * c,
      w: u1 - u0,
      h: v1 - v0,
      text: place.map((p) => p.g.text).join(''),
      sure: Math.min(...group.map((g) => g.sure)),
      rough: Math.max(...group.map((g) => g.rough)),
      parts: group.length,
    });
  }
  return out;
}
