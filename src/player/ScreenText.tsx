// Foreign text in the picture that no subtitle file translates (signs, letters, phone screens): read on the device
// (src/eyes), translated (lib/translate.ts) and put where it was, in the colours it had. It stays as long as the shot does.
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
  paper: string;
  /** The sign has one even colour: it is painted over whole. */
  even: boolean;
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
function labelOf(b: Block, text: string, W: number, H: number): Label {
  const even = b.rough < 16;
  // Letters that hardly stand out from their sign would be unreadable when smaller.
  const ink = Math.abs(light(b.ink) - light(b.paper)) > 90 ? b.ink : light(b.paper) > 128 ? [20, 18, 26] : [255, 255, 255];
  return { text, x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H, angle: b.angle, down: b.down, lines: b.parts, ink: `rgb(${ink.map(Math.round).join()})`, paper: `rgba(${b.paper.map(Math.round).join()},${even ? 1 : 0.88})`, even };
}
/** Size of the letters, and the box they need, in pixels of the shown picture. */
function fitted(l: Label, W: number, H: number) {
  const [w, h] = [l.w * W, l.h * H];
  const least = Math.max(11, H * 0.026);
  const room = l.down ? Math.max(w * 1.9, W * 0.13) : w;
  const words = l.text.split(' ');
  const longest = Math.max(...words.map((x) => x.length));
  let size = Math.min(H * 0.085, l.down ? w * 0.72 : (h / l.lines) * 0.78);
  for (; size > least; size *= 0.93) {
    const per = Math.max(1, Math.floor(room / (size * 0.56)));
    if (longest <= per && Math.ceil((l.text.length * 1.08) / per) * size * 1.2 <= h * (l.down ? 1 : 1.12)) break;
  }
  size = Math.max(least, size);
  return { size, width: Math.max(room, Math.min(W * 0.34, (longest + 1) * size * 0.6)) };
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
    const key = `screen:2:${remember}`;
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
        {labels.map((l, i) => {
          const f = fitted(l, box.w, box.h);
          const wide = Math.min(0.49, Math.max(f.width, l.w * box.w) / box.w / 2);
          return (
            <span
              key={i}
              className={l.even ? 'even' : ''}
              style={{
                left: `${Math.min(1 - wide, Math.max(wide, l.x)) * 100}%`,
                top: `${l.y * 100}%`,
                transform: `translate(-50%, -50%) rotate(${l.angle}rad)`,
                width: f.width,
                minWidth: l.w * box.w * 1.05 + 4,
                minHeight: l.h * box.h * 1.1 + 4,
                fontSize: f.size,
                color: l.ink,
                background: l.paper,
              }}
            >
              {l.text}
            </span>
          );
        })}
      </div>
    </div>
  );
}
