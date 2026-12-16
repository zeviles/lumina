import { useMemo, useState } from 'react';
import { cx } from '../lib/util';
import { IChevronL, IChevronR } from './icons';

/** A day as a key that doesn't depend on the time of day: "2026-12-16". */
export const dayKey = (d: Date | number) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

/** First day of the week where the user lives (0 = Sunday). */
function weekStart(): number {
  try {
    const l = new Intl.Locale(navigator.language) as any;
    return ((l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 1) % 7;
  } catch {
    return 1;
  }
}

/** A month to pick a day from. `marks` puts a count under a day (dayKey → number). */
export function Calendar({ value, onPick, marks, futureOnly }: { value: Date; onPick: (d: Date) => void; marks?: Map<string, number>; futureOnly?: boolean }) {
  const [month, setMonth] = useState(() => new Date(value.getFullYear(), value.getMonth(), 1));
  const first = useMemo(weekStart, []);
  const today = new Date();
  const todayKey = dayKey(today);
  const lead = (month.getDay() - first + 7) % 7;
  // Always six weeks, so the panel doesn't change height from month to month.
  const days = Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1 - lead));
  const go = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1));
  const atStart = futureOnly && month.getFullYear() === today.getFullYear() && month.getMonth() === today.getMonth();
  return (
    <div className="cal">
      <div className="cal-head">
        <button className="icon-btn" onClick={() => go(-1)} disabled={atStart} aria-label="Previous month">
          <IChevronL size={18} />
        </button>
        <b aria-live="polite">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b>
        <button className="icon-btn" onClick={() => go(1)} aria-label="Next month">
          <IChevronR size={18} />
        </button>
      </div>
      <div className="cal-grid cal-names" aria-hidden="true">
        {days.slice(0, 7).map((d) => (
          <span key={d.getDay()}>{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
        ))}
      </div>
      <div className="cal-grid">
        {days.map((d) => {
          const k = dayKey(d);
          const n = marks?.get(k) ?? 0;
          return (
            <button
              key={k}
              className={cx('cal-day', d.getMonth() !== month.getMonth() && 'out', k === todayKey && 'today', k === dayKey(value) && 'on', n > 0 && 'marked')}
              disabled={futureOnly && k < todayKey}
              aria-pressed={k === dayKey(value)}
              aria-label={d.toLocaleDateString(undefined, { dateStyle: 'full' }) + (n ? `, ${n} to delete` : '')}
              onClick={() => {
                onPick(d);
                if (d.getMonth() !== month.getMonth()) setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
              }}
            >
              {d.getDate()}
              {n > 0 && <em>{n}</em>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
