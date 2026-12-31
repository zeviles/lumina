// Recaps, statistics, streaks and badges: everything counted from what Lumina knows about your watching and reading.
// Nothing here is guessed or sent anywhere; the only question asked is AniList's (or Kitsu's) details of your titles.
import { gql, visible, type Media } from './anilist';
import { DAY_STARTS, dayOf, type DiaryDay } from './diary';
import { kitsuByIds } from './kitsu';
import { mainTitle, showName } from './titleMatch';
import type { AppState, MediaKind } from '../state';

type S = Pick<AppState, 'diary' | 'watch' | 'readPos' | 'history' | 'localLibrary' | 'syncStamps' | 'watchLocal' | 'settings'>;

export interface Day {
  w: Map<number, [seconds: number, episodes: number]>;
  r: Map<number, [seconds: number, chapters: number, pages: number]>;
  /** Hour -> seconds. */
  h: Map<number, number>;
  seconds: number;
  watched: number;
  read: number;
  episodes: number;
  chapters: number;
}
const blank = (): Day => ({ w: new Map(), r: new Map(), h: new Map(), seconds: 0, watched: 0, read: 0, episodes: 0, chapters: 0 });

export const dateOf = (day: string) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 12);
export const nextDay = (day: string, by = 1) => {
  const d = dateOf(day);
  d.setDate(d.getDate() + by);
  return dayOf(d.getTime());
};

let had: { of: unknown[]; days: Map<string, Day> } | null = null;
/**
 * Every day with something in it. The diary, and for the time before it (or a device without one) the saved places:
 * an episode's place says how far you got and when. For the same title on the same day the larger number counts.
 */
export function daysOf(s: S): Map<string, Day> {
  const of = [s.diary, s.watch, s.readPos, s.syncStamps, s.settings.historyHiddenExts];
  if (had && of.every((x, i) => x === had!.of[i])) return had.days;
  const days = new Map<string, Day>();
  const on = (day: string) => {
    let d = days.get(day);
    if (!d) days.set(day, (d = blank()));
    return d;
  };
  // Taken off History: nothing from before that shows here either. Titles of private sources never do.
  const hidden = new Set(s.settings.historyHiddenExts ?? []);
  const quiet = new Set(s.history.filter((h) => h.extId && hidden.has(h.extId)).map((h) => h.key));
  const all = s.syncStamps['-h:*'] ?? 0;
  const gone = (id: number, kind: MediaKind, at: number) => quiet.has(`${id}:${kind}`) || at <= Math.max(all, s.syncStamps[`-h:${id}:${kind}`] ?? 0);

  const noted = new Set<string>();
  for (const [key, d] of Object.entries(s.diary ?? {}) as [string, DiaryDay][]) {
    const day = key.slice(key.indexOf('|') + 1);
    if (!/^\d{4}-\d\d-\d\d$/.test(day)) continue;
    const x = on(day);
    const to = Math.min(d.at, dateOf(day).getTime() + (12 + DAY_STARTS) * 3600_000);
    let lost = 0;
    for (const [id, v] of Object.entries(d.w ?? {})) {
      if (gone(Number(id), 'anime', to)) { lost += v[0]; continue; }
      const c = x.w.get(Number(id)) ?? [0, 0];
      x.w.set(Number(id), [c[0] + v[0], c[1] + v[1]]);
    }
    for (const [id, v] of Object.entries(d.r ?? {})) {
      if (gone(Number(id), 'manga', to)) { lost += v[0]; continue; }
      const c = x.r.get(Number(id)) ?? [0, 0, 0];
      x.r.set(Number(id), [c[0] + v[0], c[1] + v[1], c[2] + v[2]]);
    }
    const sum = Object.values(d.h ?? {}).reduce((a, b) => a + b, 0);
    const keep = sum ? Math.max(0, 1 - lost / sum) : 0;
    for (const [h, v] of Object.entries(d.h ?? {})) if (keep) x.h.set(Number(h), (x.h.get(Number(h)) ?? 0) + v * keep);
    if (keep) noted.add(day);
  }
  const old = new Map<string, Day>();
  const before = (day: string) => {
    let d = old.get(day);
    if (!d) old.set(day, (d = blank()));
    return d;
  };
  for (const [key, w] of Object.entries(s.watch)) {
    const id = Number(key.slice(0, key.indexOf(':')));
    if (!id || !(w?.d > 0) || !(w.at > 0) || gone(id, 'anime', w.at)) continue;
    const done = !!w.c || w.t >= w.d - 60;
    const secs = done ? w.d : Math.max(0, Math.min(w.t, w.d));
    const x = before(dayOf(w.at));
    const c = x.w.get(id) ?? [0, 0];
    x.w.set(id, [c[0] + secs, c[1] + (done ? 1 : 0)]);
    const h = new Date(w.at).getHours();
    x.h.set(h, (x.h.get(h) ?? 0) + secs);
  }
  for (const [key, r] of Object.entries(s.readPos)) {
    const id = Number(key.slice(0, key.indexOf(':')));
    if (!id || !(r?.total > 0) || !(r.at > 0) || gone(id, 'manga', r.at)) continue;
    const x = before(dayOf(r.at));
    const c = x.r.get(id) ?? [0, 0, 0];
    x.r.set(id, [c[0], c[1] + (r.page >= r.total - 1 ? 1 : 0), c[2] + Math.min(r.total, r.page + 1)]);
  }
  for (const [day, o] of old) {
    const x = on(day);
    for (const [id, v] of o.w) x.w.set(id, v.map((n, i) => Math.max(n, x.w.get(id)?.[i] ?? 0)) as [number, number]);
    for (const [id, v] of o.r) x.r.set(id, v.map((n, i) => Math.max(n, x.r.get(id)?.[i] ?? 0)) as [number, number, number]);
    if (!noted.has(day)) for (const [h, v] of o.h) x.h.set(h, (x.h.get(h) ?? 0) + v);
  }
  for (const [day, d] of days) {
    for (const v of d.w.values()) (d.watched += v[0]), (d.episodes += v[1]);
    for (const v of d.r.values()) (d.read += v[0]), (d.chapters += v[1]);
    d.seconds = d.watched + d.read;
    if (!d.seconds && !d.episodes && !d.chapters && !d.r.size) days.delete(day);
  }
  had = { of, days };
  return days;
}

/** A day counts for a streak from five minutes on, or with anything finished. */
export const counts = (d?: Day) => !!d && (d.seconds >= 300 || d.episodes > 0 || d.chapters > 0);
export interface Streaks {
  now: number;
  best: number;
  /** First and last day of the longest one. */
  from?: string;
  to?: string;
  /** Today has something in it already. */
  today: boolean;
}
export function streaksOf(days: Map<string, Day>, from = '', to = '9999', now = Date.now()): Streaks {
  const on = [...days].filter(([k, d]) => k >= from && k <= to && counts(d)).map(([k]) => k).sort();
  const has = new Set(on);
  let best = 0;
  let run = 0;
  let last = '';
  let end = '';
  for (const k of on) {
    run = last && nextDay(last) === k ? run + 1 : 1;
    last = k;
    if (run > best) [best, end] = [run, k];
  }
  const today = dayOf(now);
  let cur = 0;
  // Not over yet: a day without anything only ends it when it has passed.
  for (let k = has.has(today) ? today : nextDay(today, -1); has.has(k); k = nextDay(k, -1)) cur++;
  return { now: cur, best, ...(best ? { from: nextDay(end, 1 - best), to: end } : {}), today: has.has(today) };
}

// ───────────── The titles ─────────────
export interface Title {
  id: number;
  kind: MediaKind;
  name: string;
  /** The show without its season, so four seasons count as one. */
  root: string;
  cover?: string;
  banner?: string | null;
  color?: string | null;
  genres: string[];
  year?: number | null;
  episodes?: number | null;
  chapters?: number | null;
  minutes?: number | null;
  format?: string | null;
  popularity?: number | null;
  score?: number | null;
  studio?: string;
  adult?: boolean;
}
const TITLES = 'lumina.recapTitles.v1';
type Saved = Record<string, Omit<Title, 'name' | 'root'> & { names: Media['title'] }>;
let saved: Saved | null = null;
const loadSaved = (): Saved => {
  if (saved) return saved;
  try {
    saved = JSON.parse(localStorage.getItem(TITLES) ?? '{}');
  } catch {
    /* damaged: asked again */
  }
  return (saved ??= {});
};
type Raw = Omit<Media, 'studios'> & { studios?: { nodes: { name: string }[] } | null };
const slim = (m: Raw): Saved[string] => ({
  id: m.id,
  kind: m.type === 'MANGA' ? 'manga' : 'anime',
  names: m.title,
  cover: m.coverImage?.extraLarge ?? m.coverImage?.large ?? undefined,
  banner: m.bannerImage,
  color: m.coverImage?.color,
  genres: m.genres ?? [],
  year: m.seasonYear ?? m.startDate?.year,
  episodes: m.episodes,
  chapters: m.chapters,
  minutes: m.duration,
  format: m.format,
  popularity: m.popularity,
  score: m.averageScore,
  studio: m.studios?.nodes?.[0]?.name,
  adult: !!m.isAdult || !visible({ ...m, isAdult: false } as unknown as Media),
});
const FIELDS = 'id type title { romaji english native userPreferred } coverImage { extraLarge large color } bannerImage genres seasonYear startDate { year } episodes chapters duration format popularity averageScore isAdult tags { name isAdult rank } studios(isMain: true) { nodes { name } }';

/** Details of these titles: kept on this device, so a recap opens at once and without a connection the next time. */
export async function loadTitles(ids: { id: number; kind: MediaKind }[]): Promise<void> {
  const have = loadSaved();
  const open = [...new Map(ids.filter((x) => x.id > 0 && !have[x.id]).map((x) => [x.id, x])).values()].slice(0, 400);
  if (!open.length) return;
  for (let i = 0; i < open.length; i += 50) {
    const part = open.slice(i, i + 50);
    let got: Raw[] = [];
    try {
      got = (await gql<{ Page: { media: Raw[] } }>(`query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids) { ${FIELDS} } } }`, { ids: part.map((x) => x.id) }, { priority: true })).Page.media;
    } catch {
      for (const kind of ['anime', 'manga'] as const) {
        const some = part.filter((x) => x.kind === kind).map((x) => x.id);
        if (some.length) got.push(...((await kitsuByIds(kind, some, []).catch(() => [])) as unknown as Raw[]));
      }
    }
    for (const m of got) have[m.id] = slim(m);
  }
  try {
    localStorage.setItem(TITLES, JSON.stringify(have));
  } catch {
    /* storage full: asked again next time */
  }
}

/** A title as far as it is known here, also one that only exists on a source. */
export function titleFor(s: S, id: number, kind: MediaKind): Title | null {
  const x = loadSaved()[id];
  const h = s.history.find((e) => e.mediaId === id && e.kind === kind) ?? Object.values(s.localLibrary).find((e) => e.mediaId === id && e.kind === kind);
  if (!x) {
    if (!h || ('nsfw' in h && h.nsfw)) return null;
    return { id, kind, name: h.title, root: showName(h.title).toLowerCase(), cover: h.cover, genres: [] };
  }
  const lang = s.settings.titleLang;
  const name = (lang === 'native' ? x.names.native : lang === 'romaji' ? x.names.romaji : x.names.english) || x.names.romaji || x.names.english || h?.title || '';
  // "Attack on Titan Season 3 Part 2" and "Attack on Titan Final Season" are one show; "Fate/Zero" and "Fate/stay night" aren't.
  const root = showName(x.names.romaji || x.names.english || name);
  return { ...x, name, root: (COUNTED.test(root) ? mainTitle(root) : root).toLowerCase() };
}
const COUNTED = /[:：]\s*(?:the\s+)?(?:final|season|part|cour|movie|film)\b/i;

// ───────────── The recap ─────────────
export interface Top extends Title {
  seconds: number;
  /** Episodes or chapters finished. */
  count: number;
  pages: number;
}
export interface Persona {
  id: string;
  name: string;
  line: string;
  /** What it is based on, in a few words. */
  why: string;
}
export interface Recap {
  id: string;
  /** "2026" or "December 2026". */
  label: string;
  year: number;
  /** 0 – 11 for a month. */
  month?: number;
  from: string;
  to: string;
  /** It isn't over yet. */
  running: boolean;
  seconds: number;
  watched: number;
  read: number;
  episodes: number;
  chapters: number;
  pages: number;
  /** Shows and series, seasons counted once. */
  shows: number;
  series: number;
  days: number;
  anime: Top[];
  manga: Top[];
  genres: { name: string; share: number; count: number }[];
  /** Seconds per month (a year) or per day (a month); chapters without a time count five minutes. */
  parts: { label: string; long: string; value: number; seconds: number }[];
  best: number;
  hours: number[];
  hour: number;
  weekday: number;
  streak: Streaks;
  binge?: { day: string; title: Title; count: number };
  gem?: Top;
  first?: { day: string; title: Title };
  studio?: { name: string; count: number };
  finished: number;
  movies: number;
  oldest?: Title;
  persona: Persona;
  /** The same length of time before it, when there is something from then. */
  last?: { label: string; seconds: number; episodes: number; chapters: number };
  cells: { day: string; value: number }[];
}

const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2024, i, 15));
export const monthName = (i: number, how: 'long' | 'short' | 'narrow' = 'long') => MONTHS[i].toLocaleDateString('en', { month: how });
export const recapId = (year: number, month?: number) => (month === undefined ? `${year}` : `${year}-${String(month + 1).padStart(2, '0')}`);
const span = (id: string) => {
  const year = Number(id.slice(0, 4));
  const month = id.length > 4 ? Number(id.slice(5, 7)) - 1 : undefined;
  const from = `${year}-${String((month ?? 0) + 1).padStart(2, '0')}-01`;
  const end = new Date(year, month === undefined ? 12 : month + 1, 0).getDate();
  return { year, month, from, to: `${year}-${String((month ?? 11) + 1).padStart(2, '0')}-${end}` };
};

/** Time, with five minutes for a chapter nobody timed (read before the diary existed). Only for comparing, never shown as time. */
const effort = (d: Day) => {
  let n = d.watched;
  for (const v of d.r.values()) n += Math.max(v[0], v[1] * 300);
  return n;
};

/** Which years and months there is enough of for a recap, newest first. */
export function recapList(s: S, now = Date.now()): { id: string; label: string; seconds: number; running: boolean; enough: boolean; month?: number; year: number }[] {
  const sums = new Map<string, { seconds: number; effort: number }>();
  for (const [day, d] of daysOf(s)) for (const id of [day.slice(0, 4), day.slice(0, 7)]) {
    const x = sums.get(id) ?? { seconds: 0, effort: 0 };
    x.seconds += d.seconds;
    x.effort += effort(d);
    sums.set(id, x);
  }
  const today = dayOf(now);
  return [...sums].map(([id, x]) => {
    const { year, month } = span(id);
    return { id, year, month, label: labelOf(id), seconds: x.seconds, running: today.startsWith(id), enough: x.effort >= (month === undefined ? 3600 : 1800) };
  }).sort((a, b) => (a.year !== b.year ? b.year - a.year : (b.month ?? 99) - (a.month ?? 99)));
}
export const labelOf = (id: string) => {
  const { year, month } = span(id);
  return month === undefined ? String(year) : `${monthName(month)} ${year}`;
};
/** The titles a recap needs to know about. */
export function idsIn(s: S, id = ''): { id: number; kind: MediaKind }[] {
  const time = new Map<string, number>();
  for (const [day, d] of daysOf(s)) if (day.startsWith(id)) {
    for (const [m, v] of d.w) time.set(`${m}:anime`, (time.get(`${m}:anime`) ?? 0) + v[0]);
    for (const [m, v] of d.r) time.set(`${m}:manga`, (time.get(`${m}:manga`) ?? 0) + Math.max(v[0], v[1] * 300));
  }
  return [...time].sort((a, b) => b[1] - a[1]).map(([k]) => ({ id: Number(k.slice(0, k.indexOf(':'))), kind: k.endsWith(':manga') ? 'manga' : 'anime' }));
}

const PEAK: [until: number, name: string][] = [[5, 'night'], [11, 'morning'], [17, 'afternoon'], [22, 'evening'], [24, 'night']];
export const partOfDay = (h: number) => PEAK.find(([to]) => h < to)![1];

export function recapOf(s: S, id: string, now = Date.now(), alone = false): Recap {
  const { year, month, from, to } = span(id);
  const days = daysOf(s);
  const inside = [...days].filter(([k]) => k >= from && k <= to).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const cache = new Map<string, Title | null>();
  const title = (m: number, kind: MediaKind) => {
    const k = `${m}:${kind}`;
    if (!cache.has(k)) cache.set(k, titleFor(s, m, kind));
    const t = cache.get(k)!;
    return t && !t.adult ? t : null;
  };
  const tops = { anime: new Map<string, Top & { by: Map<number, number> }>(), manga: new Map<string, Top & { by: Map<number, number> }>() };
  const add = (m: number, kind: MediaKind, seconds: number, count: number, pages: number) => {
    const t = title(m, kind);
    if (!t) return;
    const map = tops[kind];
    const x = map.get(t.root);
    if (!x) return void map.set(t.root, { ...t, seconds, count, pages, by: new Map([[m, seconds + count]]) });
    x.seconds += seconds;
    x.count += count;
    x.pages += pages;
    x.by.set(m, (x.by.get(m) ?? 0) + seconds + count);
  };
  const out = { watched: 0, read: 0, episodes: 0, chapters: 0, pages: 0 };
  const hoursOf = Array<number>(24).fill(0);
  const week = Array<number>(7).fill(0);
  let binge: Recap['binge'];
  let first: Recap['first'];
  for (const [day, d] of inside) {
    for (const [m, v] of d.w) {
      add(m, 'anime', v[0], v[1], 0);
      const t = title(m, 'anime');
      if (t && !first && v[0] >= 300) first = { day, title: t };
      if (t && v[1] >= 3 && v[1] > (binge?.count ?? 0)) binge = { day, title: t, count: v[1] };
    }
    for (const [m, v] of d.r) {
      add(m, 'manga', v[0], v[1], v[2]);
      const t = title(m, 'manga');
      if (t && !first && v[1]) first = { day, title: t };
      out.pages += v[2];
    }
    out.watched += d.watched;
    out.read += d.read;
    out.episodes += d.episodes;
    out.chapters += d.chapters;
    for (const [h, v] of d.h) hoursOf[h] += v;
    week[dateOf(day).getDay()] += effort(d);
  }
  const ranked = (kind: MediaKind) => [...tops[kind].values()]
    .map((x) => {
      // Shown as the season you spent the most time with, under the name of the show.
      const [most] = [...x.by].sort((a, b) => b[1] - a[1])[0];
      const t = title(most, kind) ?? x;
      const { by, ...rest } = x;
      return { ...rest, ...t, name: by.size > 1 ? showName(t.name) : t.name, seconds: x.seconds, count: x.count, pages: x.pages };
    })
    .filter((x) => x.seconds >= 60 || x.count > 0)
    .sort((a, b) => (kind === 'anime' ? b.seconds - a.seconds || b.count - a.count : Math.max(b.seconds, b.count * 300) - Math.max(a.seconds, a.count * 300) || b.pages - a.pages));
  const anime = ranked('anime');
  const manga = ranked('manga');
  const every = [...anime, ...manga];
  const weight = (t: Top) => (t.kind === 'anime' ? t.seconds : Math.max(t.seconds, t.count * 300));
  const g = new Map<string, { w: number; n: number }>();
  let all = 0;
  for (const t of every) for (const n of t.genres) {
    const x = g.get(n) ?? { w: 0, n: 0 };
    x.w += weight(t);
    x.n++;
    g.set(n, x);
    all += weight(t);
  }
  const genres = [...g].map(([name, x]) => ({ name, share: all ? x.w / all : 0, count: x.n })).sort((a, b) => b.share - a.share);

  const parts: Recap['parts'] = month === undefined
    ? MONTHS.map((_, i) => {
      const at = `${year}-${String(i + 1).padStart(2, '0')}`;
      const own = inside.filter(([k]) => k.startsWith(at));
      return { label: monthName(i, 'narrow'), long: monthName(i), value: own.reduce((n, [, d]) => n + effort(d), 0), seconds: own.reduce((n, [, d]) => n + d.seconds, 0) };
    })
    : Array.from({ length: Number(to.slice(8)) }, (_, i) => {
      const d = days.get(`${from.slice(0, 8)}${String(i + 1).padStart(2, '0')}`);
      return { label: String(i + 1), long: `${monthName(month)} ${i + 1}`, value: d ? effort(d) : 0, seconds: d?.seconds ?? 0 };
    });
  const best = parts.reduce((b, p, i) => (p.value > parts[b].value ? i : b), 0);
  const studios = new Map<string, { n: number; w: number }>();
  for (const t of anime) if (t.studio) studios.set(t.studio, { n: (studios.get(t.studio)?.n ?? 0) + 1, w: (studios.get(t.studio)?.w ?? 0) + t.seconds });
  const studio = [...studios].sort((a, b) => b[1].n - a[1].n || b[1].w - a[1].w)[0];
  // Seen to the end: the last episode known, and it was watched in this time.
  const finished = new Set<string>();
  for (const [, d] of inside) for (const m of d.w.keys()) {
    const t = title(m, 'anime');
    if (t?.episodes && t.episodes > 1 && (s.watchLocal[m] ?? 0) >= t.episodes) finished.add(String(m));
  }
  const cells: Recap['cells'] = [];
  for (let k = from; k <= to; k = nextDay(k)) cells.push({ day: k, value: days.has(k) ? effort(days.get(k)!) : 0 });
  const recap: Recap = {
    id, label: labelOf(id), year, month, from, to, running: dayOf(now) <= to,
    seconds: out.watched + out.read, ...out,
    shows: anime.length, series: manga.length, days: inside.filter(([, d]) => counts(d)).length,
    anime, manga, genres, parts, best,
    hours: hoursOf, hour: hoursOf.reduce((b, v, i) => (v > hoursOf[b] ? i : b), 0),
    weekday: week.reduce((b, v, i) => (v > week[b] ? i : b), 0),
    streak: streaksOf(days, from, to, now), binge,
    gem: [...every].filter((t) => (t.popularity ?? 0) > 0 && t.popularity! < 60_000 && (t.count >= 3 || t.seconds >= 3600)).sort((a, b) => a.popularity! - b.popularity!)[0],
    first, studio: studio && studio[1].n >= 2 ? { name: studio[0], count: studio[1].n } : undefined,
    finished: finished.size, movies: anime.filter((t) => t.format === 'MOVIE').length,
    oldest: [...every].filter((t) => t.year).sort((a, b) => a.year! - b.year!)[0],
    persona: { id: '', name: '', line: '', why: '' }, cells,
  };
  recap.persona = personaOf(recap);
  if (!alone) {
    const before = month === undefined ? recapId(year - 1) : recapId(month ? year : year - 1, month ? month - 1 : 11);
    const l = span(before);
    // A whole year against half of one says nothing: it has to begin before that time did.
    const start = [...days.keys()].sort()[0];
    if (start && start < nextDay(l.from, month === undefined ? 45 : 5)) {
      const sum = { seconds: 0, episodes: 0, chapters: 0 };
      for (const [k, d] of days) if (k >= l.from && k <= l.to) (sum.seconds += d.seconds), (sum.episodes += d.episodes), (sum.chapters += d.chapters);
      if (sum.seconds >= 1800) recap.last = { label: month === undefined ? String(year - 1) : monthName(l.month!), ...sum };
    }
  }
  return recap;
}

// ───────────── What kind of viewer ─────────────
const BY_GENRE: Record<string, [name: string, line: string]> = {
  Action: ['The Vanguard', 'First one in, last one out. You like it loud, fast and beautifully animated.'],
  Adventure: ['The Wayfarer', 'There is always another horizon, and you want to see what is behind it.'],
  Comedy: ['The Grin', 'Life is serious enough. You go where the timing is perfect.'],
  Drama: ['The Heart', 'You came for the story and stayed for the tears.'],
  Romance: ['The Hopeful', 'You believed in them from episode one, and you were right.'],
  Fantasy: ['The Worldwalker', 'Other worlds, other rules. You feel at home in all of them.'],
  'Sci-Fi': ['The Navigator', 'Big ideas, bigger ships. Tomorrow could not come soon enough for you.'],
  Mystery: ['The Detective', 'You had a theory. You always have a theory.'],
  Psychological: ['The Mind Reader', 'You like stories that look back at you.'],
  Thriller: ['The Nightwatch', 'One more episode, just to be able to breathe again.'],
  Horror: ['The Fearless', 'Lights off, volume up. Nothing gets to you.'],
  Supernatural: ['The Medium', 'Curses, spirits, things in the dark: you know them by name.'],
  'Slice of Life': ['The Daydreamer', 'Small moments, warm light. You know that nothing has to happen.'],
  Sports: ['The Captain', 'You have never missed a final, and you still get goosebumps.'],
  Mecha: ['The Pilot', 'You were ready to get in long before anyone asked.'],
  Music: ['The Encore', 'You never skip the opening. Why would anyone?'],
  'Mahou Shoujo': ['The Star Guardian', 'Hope wins. You have seen the proof.'],
  Ecchi: ['The Good Sport', 'You are here for a laugh and a raised eyebrow.'],
};
function personaOf(r: Recap): Persona {
  const sum = r.hours.reduce((a, b) => a + b, 0) || 1;
  const night = [0, 1, 2, 3, 4].reduce((n, h) => n + r.hours[h], 0) / sum;
  const early = [5, 6, 7, 8].reduce((n, h) => n + r.hours[h], 0) / sum;
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  const year = r.month === undefined;
  const top = r.anime[0];
  if (r.chapters >= 40 && r.read + r.chapters * 300 > r.watched * 1.5) return { id: 'reader', name: 'The Page Turner', line: 'Why wait for the anime? You already know how it ends.', why: `${r.chapters} chapters read` };
  if (night >= 0.35) return { id: 'night', name: 'The Night Owl', line: 'The world sleeps. You are three episodes in.', why: `${pct(night)} of your time was after midnight` };
  if (early >= 0.35) return { id: 'early', name: 'The Early Bird', line: 'An episode with breakfast is the best start there is.', why: `${pct(early)} of your time was before nine in the morning` };
  if ((r.binge?.count ?? 0) >= 10) return { id: 'binge', name: 'The Marathoner', line: 'You do not watch episodes. You watch seasons.', why: `${r.binge!.count} episodes of one show in a day` };
  if (r.days >= (year ? 200 : 25)) return { id: 'daily', name: 'The Devoted', line: 'Rain or shine, there is always time for one more.', why: `Here on ${r.days} days` };
  if (top && r.shows >= 3 && r.watched && top.seconds / r.watched >= 0.6) return { id: 'loyal', name: 'The Loyalist', line: `You found your show, and you stayed with it.`, why: `${pct(top.seconds / r.watched)} of your time went to ${top.name}` };
  if (r.shows + r.series >= (year ? 40 : 12)) return { id: 'explorer', name: 'The Explorer', line: 'You try everything once. Sometimes twice.', why: `${r.shows + r.series} different titles` };
  const g = r.genres.find((x) => BY_GENRE[x.name]);
  if (g) return { id: g.name.toLowerCase().replace(/[^a-z]+/g, '-'), name: BY_GENRE[g.name][0], line: BY_GENRE[g.name][1], why: `${g.name} above everything else` };
  return { id: 'curious', name: 'The Newcomer', line: 'Every collection starts with one title. This is yours.', why: 'Just getting started' };
}

// ───────────── Badges ─────────────
export interface Badge {
  id: string;
  name: string;
  /** What it takes, with the number of the next step. */
  what: (n: number) => string;
  steps: [number, number, number, number];
  value: number;
  /** 0 = not yet, up to 4. */
  tier: number;
  icon: string;
}
export const TIERS = ['', 'Bronze', 'Silver', 'Gold', 'Prism'];
export function badgesOf(s: S): Badge[] {
  const days = daysOf(s);
  let episodes = 0;
  let watched = 0;
  let chapters = 0;
  let pages = 0;
  let night = 0;
  let early = 0;
  let binge = 0;
  let both = 0;
  const titles = new Map<string, number>();
  const weekends = new Set<string>();
  for (const [day, d] of days) {
    episodes += d.episodes;
    watched += d.watched;
    chapters += d.chapters;
    for (const [m, v] of d.w) (binge = Math.max(binge, v[1])), v[1] && titles.set(`${m}:anime`, (titles.get(`${m}:anime`) ?? 0) + v[1]);
    for (const [m, v] of d.r) (pages += v[2]), v[1] && titles.set(`${m}:manga`, (titles.get(`${m}:manga`) ?? 0) + v[1]);
    if ([0, 1, 2, 3].some((h) => (d.h.get(h) ?? 0) >= 600)) night++;
    if ([5, 6, 7].some((h) => (d.h.get(h) ?? 0) >= 600)) early++;
    if (d.episodes && d.chapters) both++;
    const wd = dateOf(day).getDay();
    if (counts(d) && (wd === 0 || wd === 6)) weekends.add(wd === 0 ? nextDay(day, -1) : day);
  }
  const known = [...titles.keys()].map((k) => titleFor(s, Number(k.slice(0, k.indexOf(':'))), k.endsWith('manga') ? 'manga' : 'anime')).filter((t): t is Title => !!t && !t.adult);
  const genres = new Set(known.flatMap((t) => t.genres)).size;
  const done = known.filter((t) => t.kind === 'anime' && (t.episodes ?? 0) > 1 && (s.watchLocal[t.id] ?? 0) >= t.episodes!).length;
  const make = (id: string, icon: string, name: string, steps: Badge['steps'], value: number, what: Badge['what']): Badge => ({ id, icon, name, steps, value, what, tier: steps.filter((n) => value >= n).length });
  const best = streaksOf(days).best;
  return [
    make('episodes', 'play', 'One more', [10, 100, 500, 1500], episodes, (n) => `Finish ${n} episodes`),
    make('hours', 'clock', 'Time well spent', [10, 50, 200, 750], Math.floor(watched / 3600), (n) => `Watch for ${n} hours`),
    make('chapters', 'book', 'Page turner', [10, 100, 500, 2000], chapters, (n) => `Finish ${n} chapters`),
    make('pages', 'pages', 'Ink on your fingers', [200, 2500, 15000, 60000], pages, (n) => `Read ${n.toLocaleString('en')} pages`),
    make('streak', 'flame', 'On a roll', [3, 7, 30, 100], best, (n) => `Watch or read ${n} days in a row`),
    make('binge', 'bolt', 'Marathon', [5, 10, 18, 26], binge, (n) => `Finish ${n} episodes of one show in a day`),
    make('series', 'flag', 'To the very end', [1, 10, 40, 120], done, (n) => (n === 1 ? 'Watch a whole season to its end' : `Watch ${n} seasons to their end`)),
    make('genres', 'compass', 'Open mind', [5, 9, 13, 16], genres, (n) => `Try ${n} different genres`),
    make('titles', 'grid', 'Collector', [5, 25, 100, 300], known.length, (n) => `Start ${n} different titles`),
    make('gems', 'gem', 'Hidden gem', [1, 5, 15, 40], known.filter((t) => (t.popularity ?? 0) > 0 && t.popularity! < 20_000).length, (n) => `Find ${n === 1 ? 'a title' : `${n} titles`} few people know`),
    make('movies', 'film', 'Movie night', [1, 5, 20, 60], known.filter((t) => t.format === 'MOVIE').length, (n) => `Watch ${n === 1 ? 'a movie' : `${n} movies`}`),
    make('classic', 'hourglass', 'Time traveller', [1, 5, 15, 40], known.filter((t) => t.year && t.year < 2005).length, (n) => `${n === 1 ? 'A title' : `${n} titles`} from before 2005`),
    make('night', 'moon', 'Night owl', [1, 10, 40, 120], night, (n) => `Stay up past midnight ${n === 1 ? 'once' : `${n} times`}`),
    make('early', 'sun', 'Early bird', [1, 10, 40, 120], early, (n) => `Start before eight ${n === 1 ? 'once' : `${n} times`}`),
    make('weekend', 'calendar', 'Weekend plans', [2, 10, 30, 80], weekends.size, (n) => `${n} weekends with Lumina`),
    make('both', 'both', 'Best of both', [1, 10, 40, 120], both, (n) => `Watch and read on the same day${n === 1 ? '' : `, ${n} times`}`),
  ];
}

export function spellTime(seconds: number): { n: number; unit: string; more?: string } {
  const m = Math.round(seconds / 60);
  if (m < 120) return { n: m, unit: m === 1 ? 'minute' : 'minutes' };
  const h = Math.round(m / 60);
  const d = Math.floor(h / 24);
  return { n: h, unit: 'hours', ...(d >= 1 ? { more: `${d} ${d === 1 ? 'day' : 'days'}${h % 24 ? ` and ${h % 24} ${h % 24 === 1 ? 'hour' : 'hours'}` : ''}` } : {}) };
}
