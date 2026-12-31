// The subtitle layer. A new line animates in with an ease-out curve; the line it replaces stays a moment and
// animates out with an ease-in curve, so lines never just blink on and off.
import { useEffect, useRef, useState } from 'react';
import { SourceImg } from '../components/Cover';
import { isSound, type Speaker } from '../lib/speakers';
import { useAppState } from '../state';
import { cx } from '../lib/util';
import { subLayer } from '../lib/subStyle';

/** One person's words, with who it is when the file says so. */
export interface SubRow {
  text: string;
  by?: Speaker;
}
interface Line {
  id: number;
  text: string;
  rows: SubRow[];
  out: boolean;
}
const idOf = (rows: SubRow[]) => rows.map((r) => `${r.by?.name ?? ''}|${r.by?.face ?? ''}|${r.text}`).join('\n');

export function SubLines({ text, rows, lift, preview, top }: { text?: string; rows?: SubRow[]; lift?: boolean; preview?: boolean; top?: boolean }) {
  const settings = useAppState((s) => s.settings);
  const { style, anim, look } = subLayer(settings);
  const how = settings.subWho ?? 'name';
  const dur = anim === 'none' ? 0 : 220;
  const now = rows ?? (text ? [{ text }] : []);
  const id = idOf(now);
  const latest = useRef(now);
  latest.current = now;
  const [lines, setLines] = useState<Line[]>(() => (now.length ? [{ id: 0, text: id, rows: now, out: false }] : []));
  const next = useRef(1);

  useEffect(() => {
    setLines((cur) => {
      const live = cur.filter((l) => !l.out);
      if (live.length === 1 && live[0].text === id) return cur;
      // The same words, only the face arrived: no new line.
      if (live.length === 1 && live[0].rows.map((r) => r.text).join('\n') === latest.current.map((r) => r.text).join('\n')) return cur.map((l) => (l.out ? l : { ...l, text: id, rows: latest.current }));
      const leaving = live.map((l) => ({ ...l, out: true }));
      const kept = dur ? [...cur.filter((l) => l.out), ...leaving] : [];
      return id ? [...kept, { id: next.current++, text: id, rows: latest.current, out: false }] : kept;
    });
    if (!dur) return;
    const t = setTimeout(() => setLines((cur) => cur.filter((l) => !l.out)), dur + 40);
    return () => clearTimeout(t);
  }, [id, dur]);

  if (!lines.length) return null;
  return (
    <div className={cx('subs-overlay', lift && 'lift', preview && 'preview', top && 'at-top')} data-anim={anim} data-look={look} style={style}>
      {lines.map((l) => (
        <div key={l.id} className={cx('sub-cue', l.out && 'out')}>
          {l.rows.map((r, i) => {
            // Two lines of one person after each other need the name once.
            const by = how === 'off' ? undefined : r.by;
            const told = i > 0 && l.rows[i - 1].by?.name === r.by?.name;
            return (
              <span key={i} className={cx('sub-row', isSound(r.text) && 'sound')} style={by && how === 'color' ? { color: by.color } : undefined}>
                {by && how === 'name' && !told && (
                  <span className="sub-who" style={{ color: by.color }}>
                    {by.face && <SourceImg src={by.face} wide={40} none={null} />}
                    {by.name}
                  </span>
                )}
                {r.text}
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}
