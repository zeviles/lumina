// Foreign text in the picture that no subtitle file translates (signs, letters, phone screens): read on the device
// (src/eyes), translated (lib/translate.ts) and written right beside it: only the words, no box. They stay as long as the shot does.
import { type RefObject, useEffect, useRef, useState } from 'react';
import { look, wake } from '../eyes/look';
import type { Block } from '../eyes/read';
import { idbGet, idbSet } from '../lib/idb';
import { toEnglish } from '../lib/translate';
import { usePicture } from './picture';

/** A translated text; places and sizes as shares of the picture. */
export interface Label {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
  angle: number;
  down: boolean;
  lines: number;
  ink: string;
}
interface Shot {
  from: number;
  to: number;
  labels: Label[];
  /** What the picture looked like, 16 × 9 colours: after a cut the same second can be another shot. */
  sign: number[];
}
/** The small picture, smaller still. */
function signOf(d: Uint8ClampedArray): number[] {
  const out = new Array<number>(16 * 9 * 3).fill(0);
  for (let y = 0; y < 27; y++) for (let x = 0; x < 48; x++) for (let c = 0; c < 3; c++) out[(((y / 3) | 0) * 16 + ((x / 3) | 0)) * 3 + c] += d[(y * 48 + x) * 4 + c] / 9;
  return out.map(Math.round);
}
const alike = (a: number[], b: number[]) => a.length === b.length && a.reduce((n, x, i) => n + Math.abs(x - b[i]), 0) / a.length < 11;

const light = (c: number[]) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
// Black letters need the sign behind them; beside it, white ones read better.
function labelOf(b: Block, text: string, W: number, H: number): Label {
  return { text, x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H, angle: b.angle, down: b.down, lines: b.parts, ink: `rgb(${(light(b.ink) < 128 && Math.max(...b.ink) - Math.min(...b.ink) < 60 ? [255, 255, 255] : b.ink).map(Math.round).join()})` };
}

interface Spot {
  x: number;
  y: number;
  w: number;
  h: number;
}
const over = (a: Spot, b: Spot) => Math.max(0, (a.w + b.w) / 2 - Math.abs(a.x - b.x)) * Math.max(0, (a.h + b.h) / 2 - Math.abs(a.y - b.y));
let ruler: OffscreenCanvasRenderingContext2D | null = null;
/** How wide the words are at a letter size of 1. */
function widths(text: string): { words: number[]; space: number } {
  ruler ??= new OffscreenCanvas(1, 1).getContext('2d')!;
  ruler.font = `700 100px ${getComputedStyle(document.body).fontFamily}`;
  return { words: text.split(' ').map((w) => ruler!.measureText(w).width / 100), space: ruler.measureText(' ').width / 100 };
}
/** Where each translation goes, in pixels of the shown picture (the middle of it), and how large its letters are. */
export function placed(labels: Label[], W: number, H: number): (Spot & { size: number })[] {
  // The writing itself, tilted or not.
  const signs = labels.map((l): Spot => {
    const [w, h, c, n] = [l.w * W, l.h * H, Math.abs(Math.cos(l.angle)), Math.abs(Math.sin(l.angle))];
    return { x: l.x * W, y: l.y * H, w: w * c + h * n, h: w * n + h * c };
  });
  const done: (Spot & { size: number })[] = [];
  labels.forEach((l, i) => {
    const s = signs[i];
    // As large as the sign's own letters, within what reads well: a shop front doesn't shout, small print isn't lost.
    const letters = l.down ? l.w * W : (l.h * H) / Math.max(1, l.lines);
    let size = Math.min(H * 0.06, Math.max(H * 0.032, 12, letters * 0.62));
    const { words, space } = widths(l.text);
    const most = Math.min(W * 0.9, Math.max(s.w * 1.25, W * 0.26));
    size = Math.min(size, (W * 0.9) / Math.max(...words));
    let rows = 1;
    let row = 0;
    let wide = 0;
    for (const w of words) {
      if (row && (row + space + w) * size > most) (rows++, (row = 0));
      row += (row ? space : 0) + w;
      wide = Math.max(wide, row * size);
    }
    const [w, h, gap] = [wide + size * 0.3, rows * size * 1.16, size * 0.18];
    const [below, above, right, left] = [
      [s.x, s.y + (s.h + h) / 2 + gap],
      [s.x, s.y - (s.h + h) / 2 - gap],
      [s.x + (s.w + w) / 2 + gap * 2, s.y],
      [s.x - (s.w + w) / 2 - gap * 2, s.y],
    ];
    let best: (Spot & { size: number }) | null = null;
    let least = Infinity;
    (l.down ? [right, left, below, above] : [below, above, right, left]).forEach(([x, y], k) => {
      const at = { x: Math.min(W - w / 2 - 4, Math.max(w / 2 + 4, x)), y: Math.min(H - h / 2 - 4, Math.max(h / 2 + 4, y)), w, h, size };
      // Off other writing and other translations first, then off the place of the subtitles, then the usual side.
      const cost = (signs.reduce((n, o) => n + over(at, o), 0) * 2 + done.reduce((n, o) => n + over(at, o), 0) * 4) / (w * h) + (at.y + h / 2 > H * 0.84 ? 0.3 : 0) + k * 0.03;
      if (cost < least) (least = cost), (best = at);
    });
    done.push(best!);
  });
  return done;
}

const SMALL = 48;
export default function ScreenText({ video, fit, mode, from, skip, remember, keep }: {
  video: RefObject<HTMLVideoElement | null>;
  fit: 'contain' | 'cover' | 'fill';
  mode: 'always' | 'paused';
  /** What kanji alone are read as. */
  from: 'ja' | 'zh-CN';
  /** Nothing to do here: an opening, or the file has the signs of this moment. */
  skip: (t: number) => boolean;
  /** The episode, so a second look has it at once. */
  remember: string;
  keep: boolean;
}) {
  const box = usePicture(video, fit);
  const [labels, setLabels] = useState<Label[]>([]);
  const skipNow = useRef(skip);
  skipNow.current = skip;

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let alive = true;
    let busy = false;
    let bad = 0;
    let shots: Shot[] = [];
    let current: Shot | null = null;
    let seen: Uint8ClampedArray | null = null; // the picture last read, small
    let before: Uint8ClampedArray | null = null;
    let rest = 0;
    let began = 0; // where in the video this shot starts
    let last = 0;
    if (mode === 'always') void wake().catch(() => {});
    const key = `screen:3:${remember}`;
    void idbGet<{ shots: Shot[] }>(key).then((o) => alive && o?.shots && (shots = [...o.shots, ...shots]));
    const small = new OffscreenCanvas(SMALL, 27).getContext('2d', { willReadFrequently: true })!;
    const thumb = () => {
      small.drawImage(v, 0, 0, SMALL, 27);
      return small.getImageData(0, 0, SMALL, 27).data;
    };
    const apart = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let n = 0;
      for (let i = 0; i < a.length; i += 4) n += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      return n / (a.length * 0.75);
    };
    const show = (s: Shot | null) => {
      if (s === current) return;
      current = s;
      setLabels(s?.labels ?? []);
    };
    const step = async () => {
      if (!alive || v.readyState < 2 || !v.videoWidth || v.seeking) return;
      const t = v.currentTime;
      if (skipNow.current(t)) return show(null);
      let now: Uint8ClampedArray;
      try {
        now = thumb();
      } catch {
        alive = false; // this source doesn't let its pictures be looked at
        return;
      }
      const jump = Math.abs(t - last) > 1.5;
      last = t;
      const moved = before ? apart(now, before) : 99;
      if (jump || moved > 14) began = t;
      const still = moved < 5;
      before = now;
      if (current && seen && apart(now, seen) < 11) current.to = Math.max(current.to, t);
      else {
        // Another shot: what was read belongs to the old one.
        const sign = signOf(now);
        const known = shots.find((s) => t >= s.from - 0.2 && t <= s.to + 0.3 && alike(s.sign, sign));
        show(known ?? null);
        if (known) return void (seen = now);
        if (seen && apart(now, seen) < 8) return; // read already, nothing there
      }
      if (busy || !still || (mode === 'paused' && !v.paused) || performance.now() < rest || current) return;
      busy = true;
      try {
        const k = Math.min(1, 1280 / v.videoWidth);
        const [W, H] = [Math.round(v.videoWidth * k), Math.round(v.videoHeight * k)];
        const c = new OffscreenCanvas(W, H).getContext('2d', { willReadFrequently: true })!;
        c.drawImage(v, 0, 0, W, H);
        const start = began;
        const seenNow = await look(c.getImageData(0, 0, W, H));
        const blocks = seenNow.blocks.filter((b) => b.sure >= 0.78).sort((a, b) => b.w * b.h - a.w * a.h);
        // A page full of text (credits, a newspaper): the largest say what it is.
        const some = blocks.slice(0, blocks.length > 7 ? 4 : 7);
        seen = now;
        // A slow device gets longer breaks.
        rest = performance.now() + Math.min(4000, Math.max(300, seenNow.ms * (seenNow.ms > 1500 ? 1.6 : 0.5)));
        const got = await Promise.all(
          some.map(async (b) => {
            const lang = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(b.text) ? 'ja' : from;
            const en = await toEnglish(b.text, lang);
            return en ? labelOf(b, en, W, H) : null;
          }),
        );
        const good = got.filter((l): l is Label => !!l);
        if (!alive || !good.length) return;
        const shot: Shot = { from: Math.min(start, t), to: Math.max(t, v.currentTime < t + 12 && v.currentTime >= t && apart(thumb(), now) < 11 ? v.currentTime : t), labels: good, sign: signOf(now) };
        shots.push(shot);
        // Still the same shot? Then it is shown; otherwise it is there the next time.
        if (apart(thumb(), now) < 11) show(shot);
        bad = 0;
      } catch {
        if (++bad > 3) alive = false;
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void step(), 220);
    return () => {
      alive = false;
      clearInterval(timer);
      if (keep && shots.length) void idbSet(key, { at: Date.now(), shots: shots.slice(-400) });
      setLabels([]);
    };
  }, [video, mode, from, remember, keep]);

  if (!box || !labels.length) return null;
  return (
    <div className="signs screen-text" aria-live="off">
      <div className="signs-stage" style={{ width: box.w, height: box.h, transform: `translate(-50%, -50%) scale(${box.sx}, ${box.sy})` }}>
        {placed(labels, box.w, box.h).map((p, i) => {
          const dark = light(labels[i].ink.match(/\d+/g)!.map(Number)) < 128;
          return (
            <span
              key={i}
              className={dark ? 'dark' : ''}
              // A little room over what was measured, so no word slips onto another row.
              style={{ left: p.x, top: p.y, width: p.w + 2, fontSize: p.size, color: labels[i].ink }}
            >
              {labels[i].text}
            </span>
          );
        })}
      </div>
    </div>
  );
}
