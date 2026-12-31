// The pieces of a recap that other pages show too: its emblem, the squares of the days, and the card that opens it.
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { openRecap } from '../nav';
import { getState, useAppState } from '../state';
import { dateOf, idsIn, loadTitles, recapOf, spellTime, type Recap as Data } from '../lib/recap';
import { emblem } from '../lib/recapArt';
import { dueRecap, markRecapSeen } from '../lib/recapNews';
import { cx } from '../lib/util';
import '../recap.css';
import { SourceImg } from './Cover';
import { IPlay } from './icons';

export const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** The streak's flame. */
export const FLAME = <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 3c.6 3.4 5.5 5.4 5.5 10.4a5.5 5.5 0 0 1-11 0c0-2 .9-3.3 2-4.4.3 1.5 1 2.3 1.9 2.6C10 8.5 10.5 5.5 12 3z" /></svg>;
export const i = (n: number) => ({ '--i': n }) as CSSProperties;
export const nice = (day: string) => dateOf(day).toLocaleDateString('en', { month: 'long', day: 'numeric' });

export function Emblem({ r, className }: { r: Pick<Data, 'hours' | 'parts' | 'id'>; className?: string }) {
  const e = useMemo(() => emblem(r), [r]);
  const id = `em${r.id}`;
  return (
    <svg className={cx('rc-emblem', className)} viewBox="-102 -102 204 204" aria-hidden>
      <defs>
        <radialGradient id={id} gradientUnits="userSpaceOnUse" cx="0" cy="0" r="100">
          <stop offset="0.35" stopColor="var(--primary-2)" />
          <stop offset="1" stopColor="var(--primary-3)" />
        </radialGradient>
      </defs>
      <g className="rc-petals">{e.petals.map((d, n) => <path key={n} d={d} fill={`url(#${id})`} style={i(n)} />)}</g>
      <g className="rc-ring">{e.ring.map((p, n) => <path key={n} d={p.d} fill="#fff" opacity={p.on * 0.9} />)}</g>
    </svg>
  );
}

/** A square for every day, the brighter the more there was. */
export function DayGrid({ cells, from }: { cells: { day: string; value: number }[]; from: string }) {
  const most = [...cells.map((c) => c.value)].sort((a, b) => b - a)[Math.floor(cells.length * 0.02)] || 1;
  // Weeks start on Monday.
  const lead = (dateOf(from).getDay() + 6) % 7;
  return (
    <div className={cx('rc-grid', cells.length < 40 && 'month')} style={{ '--weeks': Math.ceil((lead + cells.length) / 7) } as CSSProperties}>
      {Array.from({ length: lead }, (_, n) => <i key={`l${n}`} className="none" />)}
      {cells.map((c, n) => (
        <i
          key={c.day}
          title={`${nice(c.day)}${c.value ? `: ${spellTime(c.value).n} ${spellTime(c.value).unit}` : ''}`}
          style={{ '--v': c.value ? Math.min(1, 0.25 + 0.75 * Math.sqrt(c.value / most)) : 0, '--i': Math.floor((lead + n) / 7) } as CSSProperties}
        />
      ))}
    </div>
  );
}

/** The way into a recap: its emblem and its favourite. */
export function RecapCard({ id, known = 0, running, wide, onClose }: { id: string; known?: number; running?: boolean; wide?: boolean; onClose?: () => void }) {
  const watch = useAppState((s) => s.watch);
  const read = useAppState((s) => s.readPos);
  const r = useMemo(() => recapOf(getState(), id, Date.now(), true), [id, known, watch, read]);
  const top = r.anime[0] ?? r.manga[0];
  const time = spellTime(r.seconds);
  return (
    <div className={cx('rcard', r.month === undefined && 'year', wide && 'wide')}>
      <button className="rcard-in" onClick={() => openRecap(id)}>
        <span className="rcard-art" aria-hidden>{top?.cover && <SourceImg src={top.cover} wide={wide ? 300 : 200} />}</span>
        <Emblem r={r} />
        <span className="rcard-text">
          <small>{running ? 'So far' : wide ? (r.month === undefined ? 'Your year is ready' : 'Your month is ready') : 'Recap'}</small>
          <b>{r.month === undefined ? r.year : r.label.split(' ')[0]}</b>
          <span>{r.seconds >= 1800 ? `${time.n.toLocaleString('en')} ${time.unit}` : `${r.chapters} chapters`}{wide && top ? `, and a lot of ${top.name}` : r.month !== undefined ? ` · ${r.year}` : ''}</span>
        </span>
        {wide && <span className="btn primary sm rcard-go"><IPlay size={14} /> Play</span>}
      </button>
      {onClose && <button className="icon-btn rcard-x" onClick={onClose} aria-label="Not now">✕</button>}
    </div>
  );
}

/** On Home while a recap is new: the year around New Year, a month in the first week after it. */
export function RecapDue() {
  const [due, setDue] = useState(() => dueRecap());
  const [known, setKnown] = useState(0);
  useEffect(() => {
    if (due) void loadTitles(idsIn(getState(), due.id).slice(0, 50)).then(() => setKnown(1));
  }, [due]);
  return due && <RecapCard id={due.id} known={known} wide onClose={() => (markRecapSeen(due.id), setDue(null))} />;
}
