// The subtitle layer. One box, one place: a line that follows another takes its place at once (never two texts on top
// of each other), a line after silence animates in, the last one before silence animates out. When somebody starts
// talking while another is still at it, the first line stays as it is and the second comes in below.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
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
  /** Came straight after another line. */
  swap?: boolean;
}
const words = (rows: SubRow[]) => rows.map((r) => r.text).join('\n');
const idOf = (rows: SubRow[]) => rows.map((r) => `${r.by?.name ?? ''}|${r.by?.face ?? ''}|${r.text}`).join('\n');

export function SubLines({ text, rows, lift, preview, top, lang }: { text?: string; rows?: SubRow[]; lift?: boolean; preview?: boolean; top?: boolean; /** Japanese and Chinese share letters that look different in each. */ lang?: string }) {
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
      if (live.length === 1 && words(live[0].rows) === words(latest.current)) return [{ ...live[0], text: id, rows: latest.current }];
      // Nothing said now: the line leaves. Something said: what was there makes room first, whole.
      if (!id) return dur ? live.slice(-1).map((l) => ({ ...l, out: true })) : [];
      // Part of it stays (two people talking over each other): the same box goes on.
      if (live.length && latest.current.some((r) => live[0].rows.some((o) => o.text === r.text))) return [{ ...live[0], text: id, rows: latest.current, swap: false }];
      return [{ id: next.current++, text: id, rows: latest.current, out: false, swap: live.length > 0 }];
    });
    if (!dur) return;
    const t = setTimeout(() => setLines((cur) => cur.filter((l) => !l.out)), dur + 40);
    return () => clearTimeout(t);
  }, [id, dur]);

  // A box around a wrapped line is as wide as it may be, not as its words are: taken in to fit.
  const over = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const cue = over.current?.querySelector<HTMLElement>('.sub-cue:not(.out)');
    if (!cue) return;
    const fit = () => {
      cue.style.width = '';
      // Blocks report the whole width: the words alone count.
      const words = [...cue.querySelectorAll('.sub-row')].flatMap((row) => [...row.childNodes].flatMap((n) => {
        const r = document.createRange();
        r.selectNodeContents(n);
        return [...r.getClientRects()];
      })).filter((r) => r.width > 0);
      if (!words.length) return;
      const zoom = cue.offsetWidth ? cue.getBoundingClientRect().width / cue.offsetWidth : 1;
      const wide = (Math.max(...words.map((r) => r.right)) - Math.min(...words.map((r) => r.left))) / (zoom || 1);
      const side = parseFloat(getComputedStyle(cue).paddingLeft) * 2;
      if (wide + side < cue.offsetWidth - 6) cue.style.width = `${Math.ceil(wide + side) + 2}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [lines, style]);

  if (!lines.length) return null;
  return (
    <div ref={over} lang={lang || undefined} className={cx('subs-overlay', lift && 'lift', preview && 'preview', top && 'at-top')} data-anim={anim} data-look={look} style={style}>
      {lines.map((l) => (
        <div key={l.id} className={cx('sub-cue', l.out && 'out', l.swap && 'swap')}>
          {l.rows.map((r, i) => {
            // Two lines of one person after each other need the name once.
            const by = how === 'off' ? undefined : r.by;
            const told = i > 0 && l.rows[i - 1].by?.name === r.by?.name;
            return (
              <span dir="auto" key={`${r.text}|${l.rows.slice(0, i).filter((o) => o.text === r.text).length}`} className={cx('sub-row', isSound(r.text) && 'sound')} style={by && how === 'color' ? { color: by.color } : undefined}>
                {by && how === 'name' && !told && (
                  <span className={cx('sub-who', by.teller !== undefined && !by.full && 'nobody')} style={{ color: by.color }}>
                    {by.face && <SourceImg src={by.face} wide={40} none={null} />}
                    {by.name}
                    {by.maybe && '?'}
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
