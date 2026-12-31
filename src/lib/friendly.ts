// The friendly side of Lumina: a greeting that knows your streak, memories, a goal for the week, and what to say when a show ends.
import { useMemo } from 'react';
import { getState, useAppState, type AppState } from '../state';
import { dayOf } from './diary';
import { counts, daysOf, nextDay, dateOf, streaksOf, titleFor, type Day, type Title } from './recap';
import { spell } from './watchStats';

export interface Goal {
  what: 'hours' | 'episodes' | 'chapters';
  n: number;
}
/** Monday of the week a day is in. */
export const weekOf = (day: string) => nextDay(day, -((dateOf(day).getDay() + 6) % 7));
export function goalDone(days: Map<string, Day>, goal: Goal, today = dayOf(Date.now())): number {
  let n = 0;
  for (let k = weekOf(today), i = 0; i < 7; i++, k = nextDay(k)) {
    const d = days.get(k);
    if (d) n += goal.what === 'hours' ? d.seconds / 3600 : goal.what === 'episodes' ? d.episodes : d.chapters;
  }
  return Math.floor(n * 10) / 10;
}

export interface Memory {
  ago: string;
  title: Title;
  what: string;
}
/** The same day a year, half a year or three months ago, when there was something worth remembering. */
export function memoryOf(s: AppState, today = dayOf(Date.now())): Memory | null {
  const days = daysOf(s);
  const back = (months: number) => {
    const d = dateOf(today);
    const date = d.getDate();
    d.setMonth(d.getMonth() - months);
    // (31 May, three months ago: there is no 31 February.)
    return d.getDate() === date ? dayOf(d.getTime()) : '';
  };
  for (const [months, ago] of [[12, 'A year ago today'], [24, 'Two years ago today'], [6, 'Six months ago today'], [3, 'Three months ago today']] as const) {
    const d = days.get(back(months));
    if (!d || !counts(d)) continue;
    const w = [...d.w].sort((a, b) => b[1][0] - a[1][0]).map(([id, v]) => ({ t: titleFor(s, id, 'anime'), n: v[1], unit: 'episode' }));
    const r = [...d.r].sort((a, b) => b[1][1] - a[1][1]).map(([id, v]) => ({ t: titleFor(s, id, 'manga'), n: v[1], unit: 'chapter' }));
    const best = [...w, ...r].find((x) => x.t && !x.t.adult);
    if (!best) continue;
    const film = best.t!.format === 'MOVIE';
    return { ago, title: best.t!, what: film ? 'you watched' : best.n ? `you finished ${best.n} ${best.unit}${best.n === 1 ? '' : 's'} of` : best.unit === 'episode' ? 'you were watching' : 'you were reading' };
  }
  return null;
}

const HELLO: [until: number, hello: string, lines: string[]][] = [
  [5, 'Still up', ['One more episode, then sleep. Probably.', 'The best episodes are the ones after midnight.', 'The night is quiet. Perfect for a good story.']],
  [12, 'Good morning', ['An episode with breakfast?', 'A fresh day, and a fresh episode.', 'Good stories go well with coffee.']],
  [18, 'Good afternoon', ['Time for a little break?', 'The next chapter is waiting for you.', 'What are you in the mood for today?']],
  [24, 'Good evening', ['Get comfortable. What will it be tonight?', 'You have earned an episode.', 'Lights down, volume up.']],
];

export interface Hello {
  hello: string;
  line: string;
  /** The title the line is about. */
  about?: number;
  streak: number;
  today: boolean;
  goal?: { goal: Goal; done: number };
}
export function helloOf(s: AppState, now = Date.now()): Hello {
  const days = daysOf(s);
  const today = dayOf(now);
  const hour = new Date(now).getHours();
  const [, hello, lines] = HELLO.find(([to]) => hour < to)!;
  const streak = streaksOf(days, '', '9999', now);
  const goal = s.settings.weekGoal && { goal: s.settings.weekGoal, done: goalDone(days, s.settings.weekGoal, today) };
  const out = { hello, streak: streak.now, today: streak.today, goal };
  const last = [...days.keys()].filter((k) => k <= today && counts(days.get(k))).sort().pop();
  const away = last ? Math.round((dateOf(today).getTime() - dateOf(last).getTime()) / 864e5) : 0;
  // What matters most comes first; on a day without anything special, one of the plain lines, the same all day.
  if (away >= 5) return { ...out, line: `Welcome back! It has been ${away} days.` };
  if (streak.now >= 3 && !streak.today && hour >= 17) return { ...out, line: `Your ${streak.now}-day streak is waiting for today.` };
  const m = memoryOf(s, today);
  if (m) return { ...out, line: `${m.ago} ${m.what} ${m.title.name}.`, about: m.title.id };
  if (goal && goal.done >= goal.goal.n) return { ...out, line: 'Goal for this week: done. Everything from here is a bonus.' };
  if (goal && goal.done > 0) {
    const left = Math.max(0.1, Math.round((goal.goal.n - goal.done) * 10) / 10);
    return { ...out, line: `${goal.goal.what === 'hours' ? spell(left * 3600) : `${Math.ceil(left)} ${goal.goal.what === 'episodes' ? 'episode' : 'chapter'}${Math.ceil(left) === 1 ? '' : 's'}`} to go for this week's goal.` };
  }
  return { ...out, line: lines[dateOf(today).getDate() % lines.length] };
}
export function useHello(): Hello | null {
  const on = useAppState((s) => s.settings.friendly !== false);
  const watch = useAppState((s) => s.watch);
  const read = useAppState((s) => s.readPos);
  const diary = useAppState((s) => s.diary);
  const goal = useAppState((s) => s.settings.weekGoal);
  return useMemo(() => (on ? helloOf(getState()) : null), [on, watch, read, diary, goal]);
}

/** What a finished show was: "28 episodes in 12 days, 11 h 12 min of your life." Null when hardly anything is known. */
export function showDone(s: AppState, mediaId: number): string | null {
  const days = daysOf(s);
  let seconds = 0;
  let first = '';
  let last = '';
  for (const [k, d] of [...days].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const v = d.w.get(mediaId);
    if (!v) continue;
    first ||= k;
    last = k;
    seconds += v[0];
  }
  if (!first || seconds < 1200) return null;
  const n = Math.round((dateOf(last).getTime() - dateOf(first).getTime()) / 864e5) + 1;
  return `${spell(seconds)} together, ${n === 1 ? 'all in one day' : `over ${n} days`}.`;
}
