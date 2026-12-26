// Translated signs and menus, drawn where they are in the picture with their own size, colours and movement (assjs).
// It gets a stand-in for the video: a box exactly as big as the picture, with the video's clock corrected by the
// subtitle delay. So it fits however the picture is cropped or stretched.
import ASS from 'assjs';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';

export interface Clock {
  scale: number;
  lag: number;
}
/** Fonts the file asks for that aren't on this device get a plain one: the browser would take Times. */
function fontRules(ass: string): string {
  const names = new Set<string>();
  for (const m of ass.matchAll(/^Style:[^,]*,([^,]+)/gm)) names.add(m[1].trim());
  for (const m of ass.matchAll(/\\fn([^\\}]+)/g)) names.add(m[1].trim());
  return [...names]
    .filter((n) => n && !/["\\<>{}]/.test(n))
    .slice(0, 80)
    .map((n) => `@font-face{font-family:"${n}";src:${[n.replace(/^@/, ''), 'Segoe UI Semibold', 'Roboto Medium', 'Roboto', 'Arial'].map((x) => `local("${x}")`).join(',')}}`)
    .join('');
}

interface Props {
  ass: string;
  video: RefObject<HTMLVideoElement | null>;
  fit: 'contain' | 'cover' | 'fill';
  /** A line of the file shows at time * scale + lag. */
  clock: Clock;
}

export default function Signs({ ass, video, fit, clock }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const at = useRef(clock);
  at.current = clock;
  const [box, setBox] = useState<{ w: number; h: number; sx: number; sy: number } | null>(null);

  // The picture inside the player: black bars don't count.
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const measure = () => {
      const [cw, ch, vw, vh] = [v.clientWidth, v.clientHeight, v.videoWidth, v.videoHeight];
      if (!cw || !ch || !vw || !vh) return;
      const s = Math.min(cw / vw, ch / vh);
      const [w, h] = [vw * s, vh * s];
      const grow = Math.max(cw / w, ch / h);
      setBox({ w, h, sx: fit === 'fill' ? cw / w : fit === 'cover' ? grow : 1, sy: fit === 'fill' ? ch / h : fit === 'cover' ? grow : 1 });
    };
    measure();
    const o = new ResizeObserver(measure);
    o.observe(v);
    v.addEventListener('loadedmetadata', measure);
    v.addEventListener('resize', measure);
    return () => {
      o.disconnect();
      v.removeEventListener('loadedmetadata', measure);
      v.removeEventListener('resize', measure);
    };
  }, [video, fit]);

  const fonts = useMemo(() => fontRules(ass), [ass]);
  const ready = !!box;
  useEffect(() => {
    const v = video.current;
    const el = stage.current;
    if (!v || !el || !ready) return;
    const own = (t: number) => (t - at.current.lag) / at.current.scale;
    Object.defineProperties(el, {
      videoWidth: { get: () => v.videoWidth, configurable: true },
      videoHeight: { get: () => v.videoHeight, configurable: true },
      currentTime: { get: () => own(v.currentTime), configurable: true },
      paused: { get: () => v.paused, configurable: true },
      requestVideoFrameCallback: {
        configurable: true,
        value: (f: (now: number, m: { mediaTime: number }) => void) => v.requestVideoFrameCallback((now, m) => f(now, { mediaTime: own(m.mediaTime) })),
      },
      cancelVideoFrameCallback: { configurable: true, value: (id: number) => v.cancelVideoFrameCallback(id) },
    });
    let drawn: ASS | null = null;
    try {
      drawn = new ASS(ass, el as unknown as HTMLVideoElement, { container: el, resampling: 'video_width' });
    } catch {
      return; // a file it can't read: speech is still shown
    }
    const pass = (e: Event) => el.dispatchEvent(new Event(e.type));
    const kinds = ['play', 'pause', 'playing', 'waiting', 'seeking'];
    kinds.forEach((k) => v.addEventListener(k, pass));
    // Switched on halfway: what belongs on screen now, and on from there.
    el.dispatchEvent(new Event('seeking'));
    if (!v.paused) el.dispatchEvent(new Event('play'));
    return () => {
      kinds.forEach((k) => v.removeEventListener(k, pass));
      drawn?.destroy();
      el.replaceChildren();
    };
  }, [ass, video, ready]);

  // Moved by the delay: look again at what belongs on screen.
  useEffect(() => {
    stage.current?.dispatchEvent(new Event('seeking'));
  }, [clock.lag, clock.scale]);

  return (
    <div className="signs" aria-hidden>
      <style>{fonts}</style>
      {box && <div ref={stage} className="signs-stage" style={{ width: box.w, height: box.h, transform: `translate(-50%, -50%) scale(${box.sx}, ${box.sy})` }} />}
    </div>
  );
}
