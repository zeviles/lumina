// The subtitle layer. A new line animates in with an ease-out curve; the line it replaces stays a moment and
// animates out with an ease-in curve, so lines never just blink on and off.
import { useEffect, useRef, useState } from 'react';
import { useAppState } from '../state';
import { cx } from '../lib/util';
import { subLayer } from '../lib/subStyle';

interface Line {
  id: number;
  text: string;
  out: boolean;
}

export function SubLines({ text, lift, preview, top }: { text: string; lift?: boolean; preview?: boolean; top?: boolean }) {
  const settings = useAppState((s) => s.settings);
  const { style, anim, look } = subLayer(settings);
  const dur = anim === 'none' ? 0 : settings.subAnimMs ?? 220;
  const [lines, setLines] = useState<Line[]>(() => (text ? [{ id: 0, text, out: false }] : []));
  const next = useRef(1);

  useEffect(() => {
    setLines((cur) => {
      const live = cur.filter((l) => !l.out);
      if (live.length === 1 && live[0].text === text) return cur;
      const leaving = live.map((l) => ({ ...l, out: true }));
      const kept = dur ? [...cur.filter((l) => l.out), ...leaving] : [];
      return text ? [...kept, { id: next.current++, text, out: false }] : kept;
    });
    if (!dur) return;
    const t = setTimeout(() => setLines((cur) => cur.filter((l) => !l.out)), dur + 40);
    return () => clearTimeout(t);
  }, [text, dur]);

  if (!lines.length) return null;
  return (
    <div className={cx('subs-overlay', lift && 'lift', preview && 'preview', top && 'at-top')} data-anim={anim} data-look={look} style={style}>
      {lines.map((l) => (
        <div key={l.id} className={cx('sub-cue', l.out && 'out')}>
          {l.text}
        </div>
      ))}
    </div>
  );
}
