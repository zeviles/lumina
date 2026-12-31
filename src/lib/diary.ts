// The diary: how long you watched and read, per day and title. The recaps, streaks, statistics and badges are made of it.
// One entry per device and day ("<device>|2027-01-31"), and every number in it only ever grows. So merging two copies
// is simply the larger of each number, in any order and as often as you like, and devices add up instead of
// overwriting each other. What was watched before the diary existed comes from the saved places (`daysOf` in recap.ts).
import { getState, isIncognito, persistNow, setState } from '../state';

export interface DiaryDay {
  at: number;
  /** Anime: title -> [seconds, episodes finished]. */
  w?: Record<string, [number, number]>;
  /** Manga: title -> [seconds, chapters finished, pages]. */
  r?: Record<string, [number, number, number]>;
  /** Hour of the day -> seconds. */
  h?: Record<string, number>;
}
export type Diary = Record<string, DiaryDay>;

const pad = (n: number) => String(n).padStart(2, '0');
/** The day by the clock on the wall. What happens after midnight belongs to the evening before, until 4 o'clock. */
export const DAY_STARTS = 4;
export function dayOf(ms: number): string {
  const d = new Date(ms);
  d.setHours(d.getHours() - DAY_STARTS);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const DEVICE = 'lumina.diaryDevice.v1';
let me = '';
/** A name for this device that says nothing about it. */
function device(): string {
  if (me) return me;
  try {
    me = localStorage.getItem(DEVICE) ?? '';
    if (!me) localStorage.setItem(DEVICE, (me = Math.random().toString(36).slice(2, 10)));
  } catch {
    me ||= 'this';
  }
  return me;
}

let open: { day: string; add: DiaryDay } | null = null;
let timer: number | undefined;

function page(now: number): DiaryDay {
  const day = dayOf(now);
  if (open && open.day !== day) saveDiary();
  open ??= { day, add: { at: now } };
  // (Not begun anew with every tick: during a long film it would never come.)
  timer ??= window.setTimeout(() => saveDiary(), 60_000);
  return open.add;
}

/** Private sources and Incognito leave no trace here either. */
const silent = (extId?: string) => isIncognito() || (!!extId && (getState().settings.historyHiddenExts ?? []).includes(extId));

/** Time really spent, a few seconds at a time. */
export function noteTime(kind: 'w' | 'r', mediaId: number, seconds: number, extId?: string) {
  if (!mediaId || !(seconds > 0) || seconds > 90 || silent(extId)) return;
  const now = Date.now();
  const d = page(now);
  if (kind === 'w') ((d.w ??= {})[mediaId] ??= [0, 0])[0] += seconds;
  else ((d.r ??= {})[mediaId] ??= [0, 0, 0])[0] += seconds;
  const h = new Date(now).getHours();
  (d.h ??= {})[h] = (d.h[h] ?? 0) + seconds;
}
/** An episode or chapter was finished. */
export function noteDone(kind: 'w' | 'r', mediaId: number, pages = 0, extId?: string) {
  if (!mediaId || silent(extId)) return;
  const d = page(Date.now());
  if (kind === 'w') ((d.w ??= {})[mediaId] ??= [0, 0])[1]++;
  else {
    const x = ((d.r ??= {})[mediaId] ??= [0, 0, 0]);
    x[1]++;
    x[2] += pages;
  }
}

const both = <T extends number[]>(a: Record<string, T> | undefined, b: Record<string, T> | undefined, f: (x: number, y: number) => number) => {
  if (!a || !b) return a ?? b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ? v.map((n, i) => f(n, out[k][i] ?? 0)) : v) as T;
  return out;
};
const hours = (a: DiaryDay['h'], b: DiaryDay['h'], f: (x: number, y: number) => number) => {
  if (!a || !b) return a ?? b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = f(v, out[k] ?? 0);
  return out;
};
const join = (a: DiaryDay, b: DiaryDay, f: (x: number, y: number) => number): DiaryDay => {
  const w = both(a.w, b.w, f);
  const r = both(a.r, b.r, f);
  const h = hours(a.h, b.h, f);
  return { at: Math.max(a.at, b.at), ...(w && { w }), ...(r && { r }), ...(h && { h }) };
};
const whole = (d: DiaryDay): DiaryDay => {
  const round = <T extends number[]>(m?: Record<string, T>) => m && (Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v.map((n) => Math.round(n))])) as Record<string, T>);
  const w = round(d.w);
  const r = round(d.r);
  const h = d.h && Object.fromEntries(Object.entries(d.h).map(([k, v]) => [k, Math.round(v)]));
  return { at: d.at, ...(w && { w }), ...(r && { r }), ...(h && { h }) };
};

/** Puts what was gathered into the store. `now`: to disk at once, when Lumina is being left. */
export function saveDiary(now = false) {
  clearTimeout(timer);
  timer = undefined;
  const x = open;
  open = null;
  if (x) {
    const key = `${device()}|${x.day}`;
    const old = getState().diary ?? {};
    const next = whole(old[key] ? join(old[key], x.add, (a, b) => a + b) : x.add);
    setState('diary', { ...old, [key]: { ...next, at: Date.now() } });
  }
  if (now === true) persistNow('diary');
}

const sound = (d: unknown): d is DiaryDay => !!d && typeof d === 'object' && typeof (d as DiaryDay).at === 'number';
/** For mergeBy: the larger of every number. */
export function pickDay(a?: DiaryDay, b?: DiaryDay): DiaryDay | undefined {
  if (!sound(a)) return sound(b) ? b : undefined;
  if (!sound(b)) return a;
  return join(a, b, Math.max);
}
