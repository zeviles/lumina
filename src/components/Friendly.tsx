// The greeting on Home, the goal of the week, and confetti. All of it can be turned off (Settings → Appearance).
import { useMemo, type CSSProperties } from 'react';
import { navigate } from '../nav';
import { updateSettings, useAppState } from '../state';
import { useHello, type Goal } from '../lib/friendly';
import { useProfileName, useProfilePic } from '../lib/profile';
import { cx } from '../lib/util';
import { calm, FLAME } from './RecapParts';
import { Segmented } from './ui';

/** A ring that fills up. */
export function Ring({ part, children, size = 46 }: { part: number; children?: React.ReactNode; size?: number }) {
  const r = 20;
  const all = 2 * Math.PI * r;
  return (
    <span className={cx('ring', part >= 1 && 'full')} style={{ width: size, height: size }}>
      <svg viewBox="0 0 46 46" aria-hidden>
        <circle cx="23" cy="23" r={r} />
        {part > 0 && <circle className="on" cx="23" cy="23" r={r} strokeDasharray={`${Math.min(1, part) * all} ${all}`} />}
      </svg>
      <em>{children}</em>
    </span>
  );
}

export function HomeHello() {
  const h = useHello();
  const name = useProfileName();
  const pic = useProfilePic();
  if (!h) return null;
  const about = h.about;
  return (
    <section className="hello">
      {pic && <img className="hello-pic" src={pic} alt="" referrerPolicy="no-referrer" />}
      <div className="hello-text">
        <h2>{h.hello}{name === 'You' ? '' : `, ${name}`}{h.hello === 'Still up' ? '?' : ''}</h2>
        {about && about > 0 ? <button className="hello-line" onClick={() => navigate({ name: 'anime', id: about })}>{h.line}</button> : <p className="hello-line">{h.line}</p>}
      </div>
      <div className="hello-side">
        {h.goal && (
          <button className="hello-chip" onClick={() => navigate({ name: 'stats' })} title="Your goal for this week">
            <Ring part={h.goal.done / h.goal.goal.n} size={30} />
            <span>{h.goal.done} / {h.goal.goal.n} {h.goal.goal.what === 'hours' ? 'h' : h.goal.goal.what}</span>
          </button>
        )}
        {h.streak >= 2 && (
          <button className={cx('hello-chip flame', h.today && 'on')} onClick={() => navigate({ name: 'stats' })} title={h.today ? `${h.streak} days in a row` : 'Watch or read today to keep it going'}>
            {FLAME}<span>{h.streak} days</span>
          </button>
        )}
      </div>
    </section>
  );
}

const STEPS: Record<Goal['what'], number[]> = { hours: [1, 2, 3, 5, 7, 10, 14, 20], episodes: [2, 4, 6, 8, 12, 16, 24, 36], chapters: [3, 5, 10, 15, 25, 40, 60, 100] };
/** Setting the goal of the week, and how far it is. */
export function GoalCard({ done }: { done: number }) {
  const goal = useAppState((s) => s.settings.weekGoal);
  const set = (g?: Goal) => updateSettings({ weekGoal: g });
  if (!goal)
    return (
      <section className="glass goal">
        <Ring part={0} size={66}>0</Ring>
        <div className="goal-text">
          <h3>A goal for the week</h3>
          <p className="muted small">Something small to look forward to. It starts again every Monday, and nothing happens if you miss it.</p>
        </div>
        <button className="btn sm primary" onClick={() => set({ what: 'episodes', n: 6 })}>Set a goal</button>
      </section>
    );
  const steps = STEPS[goal.what];
  const at = steps.findIndex((n) => n >= goal.n);
  return (
    <section className="glass goal">
      <Ring part={done / goal.n} size={66}>{done >= goal.n ? '✓' : `${Math.floor((done / goal.n) * 100)}%`}</Ring>
      <div className="goal-text">
        <h3>{done >= goal.n ? 'Goal reached!' : 'Goal for this week'}</h3>
        <p className="muted small">{done} of {goal.n} {goal.what}. It starts again on Monday.</p>
      </div>
      <div className="goal-set">
        <Segmented size="sm" value={goal.what} onChange={(what) => set({ what, n: STEPS[what][3] })} options={[{ value: 'episodes', label: 'Episodes' }, { value: 'chapters', label: 'Chapters' }, { value: 'hours', label: 'Hours' }]} />
        <div className="goal-step">
          <button className="icon-btn" disabled={at <= 0} onClick={() => set({ ...goal, n: steps[at - 1] })} aria-label="Less">−</button>
          <b>{goal.n}</b>
          <button className="icon-btn" disabled={at < 0 || at >= steps.length - 1} onClick={() => set({ ...goal, n: steps[at + 1] })} aria-label="More">+</button>
          <button className="btn-link" onClick={() => set(undefined)}>Remove</button>
        </div>
      </div>
    </section>
  );
}

/** A short rain of confetti in the colours of the theme. Falls once and is gone. */
export function Confetti() {
  const on = useAppState((s) => s.settings.friendly !== false);
  const bits = useMemo(() => Array.from({ length: 44 }, (_, i) => ({ x: (i * 37 + Math.random() * 30) % 100, d: Math.random() * 0.9, t: 2.4 + Math.random() * 1.8, r: Math.random() * 720 - 360, s: 7 + Math.random() * 7, c: i % 4 })), []);
  if (!on || calm()) return null;
  return (
    <div className="confetti" aria-hidden>
      {bits.map((b, i) => <i key={i} className={`c${b.c}`} style={{ left: `${b.x}%`, width: b.s, height: b.s * 0.45, animationDelay: `${b.d}s`, animationDuration: `${b.t}s`, '--r': `${b.r}deg` } as CSSProperties} />)}
    </div>
  );
}
