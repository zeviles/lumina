import { aniClientId, getState, setState, type AniUser, type MediaKind, type PendingMutation, type TitleLang } from '../state';
import { idbClear, idbGet, idbPrune, idbSet } from './idb';
import { homeTurn } from './homeTurn';
import { toast } from './toast';

const API = 'https://graphql.anilist.co';

export interface Media {
  id: number;
  idMal?: number | null;
  title: { romaji?: string | null; english?: string | null; native?: string | null; userPreferred?: string | null };
  coverImage: { extraLarge?: string | null; large?: string | null; color?: string | null };
  bannerImage?: string | null;
  description?: string | null;
  type?: 'ANIME' | 'MANGA';
  episodes?: number | null;
  chapters?: number | null;
  volumes?: number | null;
  duration?: number | null;
  format?: string | null;
  status?: string | null;
  /** The same, but it also says HIATUS (AniList's plain status calls those RELEASING). */
  liveStatus?: string | null;
  season?: string | null;
  seasonYear?: number | null;
  averageScore?: number | null;
  popularity?: number | null;
  genres: string[];
  /** rank: how many people agree the tag fits, 0 – 100. */
  tags?: { name: string; isAdult: boolean; rank?: number }[];
  startDate?: { year?: number | null; month?: number | null; day?: number | null };
  isAdult: boolean;
  synonyms?: string[];
  /** ISO country code: JP, KR, CN, TW. */
  countryOfOrigin?: string | null;
  nextAiringEpisode?: { episode: number; airingAt: number } | null;
  trailer?: { id: string; site: string } | null;
  studios?: { nodes: { name: string }[] } | null;
  staff?: { edges: { role: string; node: { name: { full: string } } }[] } | null;
  mediaListEntry?: ListEntry | null;
}

export type ListStatus = 'CURRENT' | 'PLANNING' | 'COMPLETED' | 'DROPPED' | 'PAUSED' | 'REPEATING';

export interface FuzzyDate {
  year?: number | null;
  month?: number | null;
  day?: number | null;
}

export interface ListEntry {
  id: number;
  progress: number;
  status: ListStatus;
  score: number;
  repeat?: number;
  startedAt?: FuzzyDate | null;
  completedAt?: FuzzyDate | null;
  updatedAt?: number;
  /** AniList custom lists: { "Favourites": true, "Weekend": false }. */
  customLists?: Record<string, boolean> | null;
  /** Saved locally, waiting to be sent to AniList. */
  pending?: boolean;
}

const ENTRY_FIELDS = 'id progress status score(format: POINT_10_DECIMAL) repeat updatedAt customLists startedAt { year month day } completedAt { year month day }';

export interface MediaDetail extends Media {
  relations: { edges: { relationType: string; node: Media & { type: string } }[] };
  recommendations: { nodes: { mediaRecommendation: Media | null }[] };
}

export const MEDIA_FIELDS = `
  id idMal
  title { romaji english native userPreferred }
  coverImage { extraLarge large color }
  bannerImage
  description(asHtml: false)
  type episodes chapters volumes duration format status liveStatus: status(version: 2) season seasonYear averageScore popularity genres isAdult synonyms countryOfOrigin
  tags { name isAdult rank }
  startDate { year month day }
  nextAiringEpisode { episode airingAt }
  trailer { id site }
  studios(isMain: true) { nodes { name } }
  mediaListEntry { ${ENTRY_FIELDS} }
`;

/**
 * What a card shows. Lists ask for only this: AniList answers about twice as fast without the descriptions, banners,
 * trailers and studios, which a title's page or preview loads when it opens.
 */
export const CARD_FIELDS = `
  id idMal
  title { romaji english native userPreferred }
  coverImage { extraLarge large color }
  bannerImage
  type episodes chapters volumes duration format status liveStatus: status(version: 2) season seasonYear averageScore popularity genres isAdult synonyms countryOfOrigin
  tags { name isAdult rank }
  startDate { year month day }
  nextAiringEpisode { episode airingAt }
  mediaListEntry { ${ENTRY_FIELDS} }
`;

const cache = new Map<string, { at: number; data: unknown }>();

/** Thrown when AniList can't be reached at all (offline, DNS, blocked). */
export class NetworkError extends Error {}

/** Private, hidden list entries Lumina uses to sync repositories and extensions (see cloudSync.ts). Never shown. */
export const SYNC_MEDIA_IDS = [207744, 207741, 208905];

// ── Request pacing ──
// AniList allows a burst of requests per minute and answers 429 after that. Requests go through one queue:
// at most 3 at a time, paced by the limit AniList reports, so the app never hits the wall in the first place.
// Answers are also kept on disk, so pages open instantly from the last answer and refresh quietly behind it.
let remaining = 30;
let resetAt = 0;
let pausedUntil = 0;
/** AniList asked for a break (30 questions a minute per person): how many seconds are left of it. */
export const aniBreak = () => Math.max(0, Math.ceil((pausedUntil - Date.now()) / 1000));
/** No answer from AniList to be expected right away. */
export const aniBusy = () => aniBreak() > 0 || (remaining <= 2 && resetAt > Date.now());
let tiredUntil = 0;
/** The next question gets its answer: no break, and nothing that took too long just now. */
export const aniReady = () => !aniBusy() && Date.now() >= tiredUntil;
/**
 * A question that can do without its answer: gives up at once while AniList wants a break, and after a few seconds else (the
 * answer is still kept when it comes). For what has another way to go on.
 */
export function gqlSoon<T>(query: string, variables: Record<string, unknown> = {}, o: GqlOptions<T> = {}, ms = 4000): Promise<T> {
  if (aniBusy() || Date.now() < tiredUntil) return Promise.reject(new Error('AniList is busy right now.'));
  const p = gql<T>(query, variables, { priority: true, ...o });
  p.catch(() => {});
  let timer: ReturnType<typeof setTimeout>;
  // As soon as a break begins, waiting on is no use.
  let look: ReturnType<typeof setInterval>;
  return Promise.race([
    p,
    new Promise<never>((_, no) => {
      // The next ones would wait just as long: not asked for a while.
      timer = setTimeout(() => ((tiredUntil = Date.now() + 12_000), no(new Error('AniList took too long.'))), ms);
      look = setInterval(() => aniBreak() > 2 && no(new Error('AniList is busy right now.')), 200);
    }),
  ]).finally(() => (clearTimeout(timer), clearInterval(look)));
}
let active = 0;
const waiting: (() => void)[] = [];
const inflight = new Map<string, Promise<unknown>>();
async function slot(priority = false) {
  // The page you just opened gets a fourth lane and jumps the line (Discover and Home rows load behind it).
  if (priority ? active >= 4 : active >= 3) await new Promise<void>((r) => (priority ? waiting.unshift(r) : waiting.push(r)));
  active++;
  for (;;) {
    const now = Date.now();
    if (pausedUntil > now) {
      await new Promise((r) => setTimeout(r, pausedUntil - now));
      continue;
    }
    // Few requests left this minute: spread them out until the window resets.
    if (remaining <= 4 && resetAt > now) {
      await new Promise((r) => setTimeout(r, Math.min(2500, (resetAt - now) / Math.max(1, remaining))));
      remaining = Math.max(remaining, 1);
    }
    return;
  }
}
function release() {
  active--;
  waiting.shift()?.();
}
const FRESH_MS = 5 * 60_000;
const KEEP_MS = 14 * 24 * 3600_000;
/** A saved answer this old is still shown at once (and refreshed behind it); older ones wait for AniList. */
const STALE_OK_MS = 30 * 60_000;
let pruned = false;

export interface GqlOptions<T = unknown> {
  useCache?: boolean;
  /** Ask without the login (titles the account hides). */
  anon?: boolean;
  /** Goes ahead of other waiting requests (the page the user just opened). */
  priority?: boolean;
  /**
   * Answer at once from any saved copy (up to two weeks old) and call this with AniList's fresh answer when it
   * arrives. For pages that can update in place.
   */
  onFresh?: (data: T) => void;
}

export async function gql<T>(query: string, variables: Record<string, unknown> = {}, { useCache = true, priority = false, onFresh, anon = false }: GqlOptions<T> = {}): Promise<T> {
  const isMutation = /^\s*mutation\b/.test(query);
  // Logged in, AniList applies the account's own "18+ content" setting and silently drops every adult title,
  // whatever the query asks for. Searches that ask for 18+ (isAdult true, or null for "All") go out anonymously,
  // so they find everything; safe searches keep the login (for the list badges).
  const wantsAdult = !isMutation && 'isAdult' in variables && variables.isAdult !== false && !/\bViewer\b/.test(query);
  const token = wantsAdult || anon ? undefined : getState().auth?.token;
  const key = JSON.stringify([query, variables, !!token]);
  let hit = cache.get(key);
  // Answers are kept on this device (logged in too: logging in or out clears them), so pages open at once.
  const persist = !isMutation;
  if (!hit && useCache && persist) {
    const d = await idbGet<{ at: number; data: unknown }>(key);
    if (d && Date.now() - d.at < KEEP_MS) {
      cache.set(key, (hit = d));
      remember(d.data);
    }
    if (!pruned) {
      pruned = true;
      void idbPrune(KEEP_MS);
    }
  }
  if (useCache && hit) {
    if (Date.now() - hit.at < FRESH_MS) return hit.data as T;
    if (onFresh) {
      void fetchGql<T>(query, variables, token, key, persist, priority).then(onFresh, () => {});
      return hit.data as T;
    }
    // Stale: answer now, refresh in the background.
    // Up to 30 minutes old, so new titles reach Discover quickly; older answers are fetched again first.
    if (persist && Date.now() - hit.at < STALE_OK_MS) {
      void fetchGql<T>(query, variables, token, key, persist).catch(() => {});
      return hit.data as T;
    }
  }
  try {
    return await fetchGql<T>(query, variables, token, key, persist, priority);
  } catch (e) {
    if (hit && !(e instanceof AuthError)) return hit.data as T;
    throw e;
  }
}
class AuthError extends Error {}

function fetchGql<T>(query: string, variables: Record<string, unknown>, token: string | undefined, key: string, persist: boolean, priority = false): Promise<T> {
  const isMutation = /^\s*mutation\b/.test(query);
  if (!isMutation && inflight.has(key)) return inflight.get(key) as Promise<T>;
  const p = (async () => {
    // Unset filters are left out, not sent as null: AniList treats an explicit null for some arguments
    // (format, season, status…) as "match nothing". Mutations keep nulls, which clear a field.
    const sendable = isMutation ? variables : Object.fromEntries(Object.entries(variables).filter(([, v]) => v !== null && v !== undefined));
    let res: Response;
    let text = '';
    let lost = 0;
    for (let attempt = 0; ; attempt++) {
      await slot(priority);
      // A request that gets no answer is given up and sent again: on a bad connection one lost packet would
      // otherwise hold its place in the queue for minutes.
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), isMutation ? 30_000 : [5000, 9000, 16_000, 25_000][Math.min(lost, 3)]);
      try {
        res = await fetch(API, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ query, variables: sendable }),
          signal: ctl.signal,
        });
        clearTimeout(timer);
        const slowBody = setTimeout(() => ctl.abort(), 60_000);
        text = await res.text().finally(() => clearTimeout(slowBody));
      } catch {
        if (isMutation || lost >= 5 || navigator.onLine === false) throw new NetworkError('Can’t reach AniList. Check your internet connection.');
        lost++;
        attempt--;
        res = null!;
      } finally {
        clearTimeout(timer);
        release();
      }
      if (!res) {
        await new Promise((r) => setTimeout(r, Math.min(3000, [250, 800][lost - 1] ?? 700 * lost)));
        continue;
      }
      const rem = Number(res.headers.get('x-ratelimit-remaining'));
      if (Number.isFinite(rem) && res.headers.get('x-ratelimit-remaining') !== null) {
        remaining = rem;
        if (resetAt < Date.now()) resetAt = Date.now() + 60_000;
      }
      if (res.status >= 500 && !isMutation && lost < 3) {
        lost++;
        await new Promise((r) => setTimeout(r, 1000 * lost));
        continue;
      }
      if (res.status !== 429) break;
      // Rate limited anyway: hold the whole queue as long as AniList asks, then try again. The browser often hides how
      // long that is; it is never more than a minute, which these add up to.
      const wait = Math.min(60, Number(res.headers.get('retry-after')) || [5, 15, 40][attempt] || 5);
      pausedUntil = Date.now() + wait * 1000;
      remaining = 30;
      resetAt = pausedUntil + 60_000;
      if (attempt >= 3) throw new Error('AniList is busy right now. Try again in a minute.');
    }
    let json: { data?: any; errors?: { message?: string }[] };
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error('AniList is having trouble right now. Try again in a minute.');
    }
    if (json.errors?.length) {
      const msg = String(json.errors[0].message ?? 'AniList error');
      if (res.status === 401 || /invalid token/i.test(msg)) {
        setState('auth', null);
        throw new AuthError('Your AniList session expired. Log in again from Settings.');
      }
      throw new Error(msg);
    }
    const entry = { at: Date.now(), data: json.data };
    if (!isMutation) remember(json.data);
    if (!isMutation) cache.set(key, entry);
    if (persist) void idbSet(key, entry);
    if (cache.size > 400) cache.delete(cache.keys().next().value!);
    return json.data as T;
  })();
  if (!isMutation) {
    inflight.set(key, p);
    p.finally(() => inflight.delete(key)).catch(() => {});
  }
  return p;
}

// ── Instant previews ──
// Every title any list or search returned, so its page can show the title, cover, score and your list status
// the moment it's opened, while the rest (related titles, recommendations) loads.
const previews = new Map<number, Media>();
/** Every title seen since Lumina started (Home, Discover, your lists…), for instant search matches. */
export const seenMedia = (): Media[] => [...previews.values()];
function remember(data: unknown, depth = 0) {
  if (!data || typeof data !== 'object' || depth > 8) return;
  if (Array.isArray(data)) {
    for (const x of data) remember(x, depth + 1);
    return;
  }
  const o = data as Record<string, unknown>;
  if (typeof o.id === 'number' && o.title && o.coverImage && 'format' in o && 'genres' in o) {
    const cur = previews.get(o.id);
    guests.delete(o.id);
    previews.delete(o.id);
    previews.set(o.id, cur ? { ...cur, ...(o as unknown as Media) } : (o as unknown as Media));
    if (previews.size > 3000) previews.delete(previews.keys().next().value!);
  }
  for (const v of Object.values(o)) if (v && typeof v === 'object') remember(v, depth + 1);
}
/** Titles another catalogue found: what AniList told about them before is better, your list status with it. */
export const fromElsewhere = (list: Media[]): Media[] =>
  list.map((m) => {
    const known = previews.get(m.id);
    if (known) return known;
    guests.add(m.id);
    previews.set(m.id, m);
    return m;
  });
/** Known only from another catalogue so far: whether it's on your list isn't. */
const guests = new Set<number>();
/** What's already known about a title (from any list it appeared in), or null. */
export const peekMedia = (id: number): Media | null => previews.get(id) ?? null;

/** Forgets search answers only (new titles came out). Everything else keeps showing at once from this device. */
export function clearAniSearches() {
  for (const k of cache.keys()) if (/"(?:search|alt)":"/.test(k)) cache.delete(k);
}

export function clearAniCache() {
  previews.clear();
  cache.clear();
  void idbClear();
}

export function titleOf(m: Pick<Media, 'title'>, lang: TitleLang = getState().settings.titleLang): string {
  const t = m.title;
  if (lang === 'native') return t.native || t.romaji || t.english || '';
  if (lang === 'romaji') return t.romaji || t.english || t.native || '';
  return t.english || t.romaji || t.native || '';
}

export function cleanDescription(d?: string | null): string {
  if (!d) return '';
  return d
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function currentSeason(date = new Date()): { season: string; year: number } {
  const m = date.getMonth();
  const season = m < 3 ? 'WINTER' : m < 6 ? 'SPRING' : m < 9 ? 'SUMMER' : 'FALL';
  return { season, year: date.getFullYear() };
}

/** Value for AniList's isAdult argument. null means "don't filter". */
export function adultFilter(mode: 'safe' | 'all' | 'only' = 'safe'): boolean | null {
  if (!getState().settings.showAdult) return false;
  return mode === 'safe' ? false : mode === 'only' ? true : null;
}

/** Tags/genres that always count as adult when 18+ is off, on top of the user's blocklist. */
const ADULT_TAGS = ['hentai'];
/**
 * AniList's own isAdult says what is 18+. Its adult *tags* also sit, weakly, on ordinary titles (One Piece, Jujutsu
 * Kaisen, Berserk…): hiding on any of them hid 118 of the 800 most popular titles. Only a title that is mostly about
 * such a tag is hidden as well.
 */
const ADULT_RANK = 90;

/** Whether a title passes the 18+ switch and the tag/genre blocklist. */
export function visible(m: Pick<Media, 'isAdult' | 'genres' | 'tags'>): boolean {
  const s = getState().settings;
  if (!s.showAdult && m.isAdult) return false;
  const names = [...(m.genres ?? []), ...(m.tags ?? []).map((t) => t.name)].map((x) => x.toLowerCase());
  if (!s.showAdult) {
    if (names.some((n) => ADULT_TAGS.includes(n))) return false;
    if ((m.tags ?? []).some((t) => t.isAdult && (t.rank ?? 0) >= ADULT_RANK)) return false;
  }
  return !s.blockedTags.length || !names.some((n) => s.blockedTags.includes(n));
}

export const kindToType = (k: MediaKind) => (k === 'manga' ? 'MANGA' : 'ANIME');
export const isManga = (m: Pick<Media, 'type'>) => m.type === 'MANGA';
export const unitCount = (m: Pick<Media, 'type' | 'episodes' | 'chapters'>) => (isManga(m) ? m.chapters : m.episodes);

// ───────────── Queries ─────────────

type HomeLists = {
  trending: { media: Media[] };
  season: { media: Media[] };
  popular: { media: Media[] };
  top: { media: Media[] };
  /** Newer extra rows (missing in lists cached by older versions). */
  upcoming?: { media: Media[] };
  gems?: { media: Media[] };
  movies?: { media: Media[] };
};
const homeKey = (kind: MediaKind) => `lumina.home.${kind}.${adultFilter('safe') ?? 'any'}`;

/** The last Home lists loaded for this tab (kept between launches), so switching Anime ⇄ Manga shows something at once. */
export function peekHome(kind: MediaKind): HomeLists | null {
  try {
    return JSON.parse(localStorage.getItem(homeKey(kind)) || 'null');
  } catch {
    return null;
  }
}

export async function fetchHome(kind: MediaKind = 'anime'): Promise<HomeLists> {
  const data = await fetchHomeRaw(kind);
  try {
    localStorage.setItem(homeKey(kind), JSON.stringify(data));
  } catch {
    /* storage full */
  }
  return data;
}

async function fetchHomeRaw(kind: MediaKind) {
  const { season, year } = currentSeason();
  const type = kindToType(kind);
  // Further down the same lists every few hours, so these rows don't always show the same titles.
  const turn = homeTurn();
  const seasonQ =
    kind === 'anime'
      ? `season: Page(perPage: 40) { media(type: ANIME, sort: POPULARITY_DESC, season: $season, seasonYear: $year, isAdult: $isAdult) { ${CARD_FIELDS} } }`
      : `season: Page(perPage: 40) { media(type: MANGA, sort: TRENDING_DESC, status: RELEASING, isAdult: $isAdult) { ${CARD_FIELDS} } }`;
  const extra =
    kind === 'anime'
      ? `upcoming: Page(perPage: 36) { media(type: ANIME, sort: POPULARITY_DESC, status: NOT_YET_RELEASED, isAdult: $isAdult) { ${CARD_FIELDS} } }
    movies: Page(page: ${1 + (turn % 3)}, perPage: 30) { media(type: ANIME, format: MOVIE, sort: TRENDING_DESC, isAdult: $isAdult) { ${CARD_FIELDS} } }`
      : '';
  const q = `query ($isAdult: Boolean${kind === 'anime' ? ', $season: MediaSeason, $year: Int' : ''}) {
    trending: Page(perPage: 24) { media(type: ${type}, sort: TRENDING_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
    ${seasonQ}
    popular: Page(page: ${1 + (turn % 4)}, perPage: 30) { media(type: ${type}, sort: POPULARITY_DESC, isAdult: $isAdult) { ${CARD_FIELDS} } }
    top: Page(page: ${1 + ((turn + 1) % 4)}, perPage: 30) { media(type: ${type}, sort: SCORE_DESC, isAdult: $isAdult) { ${CARD_FIELDS} } }
    gems: Page(page: ${1 + (turn % 4)}, perPage: 30) { media(type: ${type}, sort: SCORE_DESC, averageScore_greater: 78, popularity_lesser: 60000, popularity_greater: 4000, isAdult: $isAdult) { ${CARD_FIELDS} } }
    ${extra}
  }`;
  const vars: Record<string, unknown> = { isAdult: adultFilter('safe') };
  if (kind === 'anime') Object.assign(vars, { season, year });
  return gql<HomeLists>(q, vars);
}

export interface BrowseOptions {
  kind?: MediaKind;
  search?: string;
  genre?: string;
  format?: string;
  season?: string;
  seasonYear?: number;
  status?: string;
  sort?: string;
  adult?: 'safe' | 'all' | 'only';
  page?: number;
  /** Country of origin: JP (manga), KR (manhwa), CN (manhua), TW. */
  country?: string;
  /** Every one of these genres (on top of `genre`). */
  genres?: string[];
  /** The year it started (manga has no season year). */
  startYear?: number;
  /** Every one of these themes (AniList tags). */
  tags?: string[];
  /** None of these themes. */
  excludeTags?: string[];
  /** Only what is already out. */
  released?: boolean;
  /** None of these genres. */
  excludeGenres?: string[];
  /** Average score above this (0–100). */
  minScore?: number;
  /** Leave out titles already on your AniList list (logged in only). */
  notOnList?: boolean;
}

/** The extra Discover filters, as GraphQL variable definitions, arguments and values. */
const EXTRA_DEFS = '$genres: [String], $notGenres: [String], $score: Int, $onList: Boolean, $from: FuzzyDateInt, $to: FuzzyDateInt, $tags: [String], $notTags: [String], $notStatus: MediaStatus';
const EXTRA_ARGS = 'genre_in: $genres, genre_not_in: $notGenres, averageScore_greater: $score, onList: $onList, startDate_greater: $from, startDate_lesser: $to, tag_in: $tags, tag_not_in: $notTags, status_not: $notStatus';
function extraVars(o: BrowseOptions) {
  const genres = [...new Set([...(o.genre ? [o.genre] : []), ...(o.genres ?? [])])];
  return {
    genres: genres.length > 1 || (genres.length === 1 && !o.genre) ? genres : null,
    notGenres: o.excludeGenres?.length ? o.excludeGenres : null,
    from: o.startYear ? o.startYear * 10_000 - 1 : null,
    to: o.startYear ? (o.startYear + 1) * 10_000 : null,
    tags: o.tags?.length ? o.tags : null,
    notTags: o.excludeTags?.length ? o.excludeTags : null,
    notStatus: o.released && !o.status ? 'NOT_YET_RELEASED' : null,
    score: o.minScore || null, // AniList's "greater" includes the number itself
    // Only with the login, which 18+ searches don't send (see gql).
    onList: o.notOnList && getState().auth && adultFilter(o.adult) === false ? false : null,
  };
}

export async function browse(o: BrowseOptions, onFresh?: (p: { pageInfo: { hasNextPage: boolean; total?: number }; media: Media[] }) => void) {
  const type = kindToType(o.kind ?? 'anime');
  const q = `query ($page: Int, $search: String, $genre: String, $format: MediaFormat, $season: MediaSeason, $seasonYear: Int, $status: MediaStatus, $sort: [MediaSort], $isAdult: Boolean, $country: CountryCode, ${EXTRA_DEFS}) {
    Page(page: $page, perPage: ${o.search ? 30 : 42}) {
      pageInfo { hasNextPage total }
      media(type: ${type}, search: $search, genre: $genre, format: $format, season: $season, seasonYear: $seasonYear, status: $status, sort: $sort, isAdult: $isAdult, countryOfOrigin: $country, ${EXTRA_ARGS}) { ${CARD_FIELDS} }
    }
  }`;
  const data = await gql<{ Page: { pageInfo: { hasNextPage: boolean; total?: number }; media: Media[] } }>(q, {
    ...extraVars(o),
    page: o.page ?? 1,
    search: o.search || null,
    genre: o.genre || null,
    format: o.format || null,
    season: o.season || null,
    seasonYear: o.seasonYear || null,
    status: o.status || null,
    sort: [o.sort || (o.search ? 'SEARCH_MATCH' : 'POPULARITY_DESC')],
    isAdult: adultFilter(o.adult),
    country: o.country || null,
    // You're looking at this page: ahead of what loads behind it. A saved copy shows at once, whatever its age.
  }, { priority: true, onFresh: onFresh && ((d) => onFresh(d.Page)) });
  return data.Page;
}

/**
 * browse() for the query as typed, a second spelling of it (optional) and titles known by id, in one request
 * (AniList limits requests per minute).
 */
export async function browseWithAlt(o: BrowseOptions, alt: string, ids: number[] = []) {
  const type = kindToType(o.kind ?? 'anime');
  const args = `type: ${type}, genre: $genre, format: $format, season: $season, seasonYear: $seasonYear, status: $status, sort: [SEARCH_MATCH], isAdult: $isAdult, countryOfOrigin: $country, ${EXTRA_ARGS}`;
  const q = `query ($search: String, ${alt ? '$alt: String, ' : ''}${ids.length ? '$ids: [Int], ' : ''}$genre: String, $format: MediaFormat, $season: MediaSeason, $seasonYear: Int, $status: MediaStatus, $isAdult: Boolean, $country: CountryCode, ${EXTRA_DEFS}) {
    main: Page(page: 1, perPage: 30) { pageInfo { hasNextPage } media(search: $search, ${args}) { ${CARD_FIELDS} } }
    ${alt ? `alt: Page(page: 1, perPage: 20) { media(search: $alt, ${args}) { ${CARD_FIELDS} } }` : ''}
    ${ids.length ? `known: Page(page: 1, perPage: 20) { media(id_in: $ids, ${args}) { ${CARD_FIELDS} } }` : ''}
  }`;
  const data = await gql<{ main: { pageInfo: { hasNextPage: boolean }; media: Media[] }; alt?: { media: Media[] }; known?: { media: Media[] } }>(q, {
    ...extraVars(o),
    search: o.search || null,
    ...(alt ? { alt } : {}),
    ...(ids.length ? { ids } : {}),
    country: o.country || null,
    genre: o.genre || null,
    format: o.format || null,
    season: o.season || null,
    seasonYear: o.seasonYear || null,
    status: o.status || null,
    isAdult: adultFilter(o.adult),
    // You're waiting for this one: ahead of the rows and lists loading behind it.
  }, { priority: true });
  return { main: data.main, alt: data.alt?.media ?? [], known: data.known?.media ?? [] };
}

/** A title from a list with the rest of what a preview shows (description, banner, trailer, studio). */
export async function fullMedia(m: Media): Promise<Media> {
  const known = previews.get(m.id);
  if (m.description !== undefined) return m;
  if (known?.description !== undefined) return { ...m, ...known };
  const d = await gql<{ Media: Media }>(`query ($id: Int) { Media(id: $id) { ${MEDIA_FIELDS} } }`, { id: m.id }, { priority: true, anon: !!m.isAdult });
  return { ...m, ...d.Media, mediaListEntry: m.mediaListEntry ?? d.Media.mediaListEntry };
}

/** The same, from any copy saved on this device: for finding sources, which must not wait for AniList. */
export function savedMedia(id: number, title?: string, kind: MediaKind = 'anime'): Promise<Media> {
  const asked: Promise<Media> = fetchMedia(id, false, () => {});
  if (!title) return asked;
  // Never opened here and AniList is slow or busy: its name is enough to look for it.
  const bare = () => peekMedia(id) ?? ({ id, type: kindToType(kind), title: { english: title, romaji: title, native: null }, synonyms: [], genres: [], tags: [] } as unknown as Media);
  return Promise.race([asked.catch(bare), new Promise<Media>((r) => setTimeout(() => r(bare()), 3000))]);
}
export async function fetchMedia(id: number, fresh = false, onFresh?: (m: MediaDetail) => void) {
  const q = `query ($id: Int) { Media(id: $id) {
    ${MEDIA_FIELDS}
    staff(perPage: 4, sort: RELEVANCE) { edges { role node { name { full } } } }
    relations { edges { relationType(version: 2) node { ${CARD_FIELDS} } } }
    recommendations(perPage: 16, sort: RATING_DESC) { nodes { mediaRecommendation { ${CARD_FIELDS} } } }
  } }`;
  // Apply changes still waiting in the offline queue.
  const withPending = (m: MediaDetail) => {
    const pend = getState().pendingSync.filter((p) => p.mediaId === id);
    if (pend.length) m.mediaListEntry = applyPending(m.mediaListEntry ?? null, pend);
    return m;
  };
  const opts = { useCache: !fresh, priority: true, onFresh: onFresh && ((d: { Media: MediaDetail }) => onFresh(withPending(d.Media))) };
  try {
    const data = await gql<{ Media: MediaDetail }>(q, { id }, opts);
    return withPending(data.Media);
  } catch (e: any) {
    // Logged in, AniList answers "Not Found" for 18+ titles when the account's own 18+ setting is off, even though
    // Discover (which looks without the login) lists them. Open those without the login.
    if (!/not found/i.test(String(e?.message ?? e))) throw e;
    if (getState().auth?.token) {
      const data = await gql<{ Media: MediaDetail }>(q, { id }, { ...opts, anon: true }).catch(() => null);
      if (data?.Media) return withPending(data.Media);
    }
    // Last try: the same search Discover uses (a list query, without the login), which also lists 18+ titles.
    const list = await gql<{ Page: { media: Media[] } }>(
      `query ($id: Int, $isAdult: Boolean) { Page(perPage: 1) { media(id: $id, isAdult: $isAdult) { ${MEDIA_FIELDS} } } }`,
      { id, isAdult: null },
      { useCache: !fresh, priority: true, anon: true },
    ).catch(() => null);
    const m = list?.Page?.media?.[0];
    if (!m) throw e;
    return withPending({ ...m, relations: { edges: [] }, recommendations: { nodes: [] } } as unknown as MediaDetail);
  }
}

/** Titles by AniList or MyAnimeList id, with the same filters as browse() (used by the fuzzy search). */
export async function mediaByIds(o: BrowseOptions & { ids?: number[]; malIds?: number[] }): Promise<Media[]> {
  const ids = o.ids?.length ? o.ids : null;
  const malIds = o.malIds?.length ? o.malIds : null;
  if (!ids && !malIds) return [];
  const type = kindToType(o.kind ?? 'anime');
  const q = `query ($ids: [Int], $malIds: [Int], $genre: String, $format: MediaFormat, $season: MediaSeason, $seasonYear: Int, $status: MediaStatus, $isAdult: Boolean, ${EXTRA_DEFS}) {
    a: Page(perPage: 30) { media(type: ${type}, id_in: $ids, genre: $genre, format: $format, season: $season, seasonYear: $seasonYear, status: $status, isAdult: $isAdult, ${EXTRA_ARGS}) { ${CARD_FIELDS} } }
    b: Page(perPage: 30) { media(type: ${type}, idMal_in: $malIds, genre: $genre, format: $format, season: $season, seasonYear: $seasonYear, status: $status, isAdult: $isAdult, ${EXTRA_ARGS}) { ${CARD_FIELDS} } }
  }`;
  const data = await gql<{ a: { media: Media[] }; b: { media: Media[] } }>(q, {
    ...extraVars(o),
    ids: ids ?? [0],
    malIds: malIds ?? [0],
    genre: o.genre || null,
    format: o.format || null,
    season: o.season || null,
    seasonYear: o.seasonYear || null,
    status: o.status || null,
    isAdult: adultFilter(o.adult),
  });
  return [...data.a.media, ...data.b.media];
}

/** Search AniList for a title (used to link source titles to AniList). */
export async function searchMedia(search: string, kind: MediaKind) {
  return (await browse({ search, kind, adult: 'all' })).media;
}

export async function fetchViewer(token: string): Promise<AniUser> {
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ query: 'query { Viewer { id name avatar { large } bannerImage } }' }),
  });
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors[0].message);
  const v = json.data.Viewer;
  return { id: v.id, name: v.name, avatar: v.avatar?.large, bannerImage: v.bannerImage };
}

export interface LibraryEntry {
  id: number;
  progress: number;
  score: number;
  status: ListStatus;
  updatedAt: number;
  media: Media;
  /** Custom AniList lists this entry is on. */
  lists: string[];
}

export async function fetchLibrary(kind: MediaKind = 'anime', status?: ListStatus, fresh = false) {
  const user = getState().auth?.user;
  if (!user) return [];
  const q = `query ($userId: Int, $status: MediaListStatus) {
    MediaListCollection(userId: $userId, type: ${kindToType(kind)}, status: $status, sort: UPDATED_TIME_DESC) {
      lists { name isCustomList entries { id progress score(format: POINT_10_DECIMAL) status updatedAt media { ${CARD_FIELDS} } } }
    }
  }`;
  type E = Omit<LibraryEntry, 'lists'>;
  const data = await gql<{ MediaListCollection: { lists: { name: string; isCustomList: boolean; entries: E[] }[] } }>(
    q,
    { userId: user.id, status: status ?? null },
    { useCache: !fresh },
  );
  const byId = new Map<number, LibraryEntry>();
  for (const l of data.MediaListCollection.lists) {
    for (const e of l.entries) {
      if (SYNC_MEDIA_IDS.includes(e.media.id)) continue;
      const cur = byId.get(e.id) ?? { ...e, lists: [] };
      if (l.isCustomList) cur.lists.push(l.name);
      byId.set(e.id, cur);
    }
  }
  const pending = getState().pendingSync;
  return [...byId.values()]
    .map((e) => {
      const p = pending.filter((x) => x.mediaId === e.media.id);
      if (!p.length) return e;
      const merged = applyPending({ ...e, pending: false } as ListEntry, p)!;
      return { ...e, progress: merged.progress, status: merged.status, score: merged.score };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

// ───────────── Saving (with offline queue) ─────────────

export interface EntryPatch {
  progress?: number;
  status?: ListStatus;
  /** 0 – 10 */
  score?: number;
  repeat?: number;
  startedAt?: FuzzyDate | null;
  completedAt?: FuzzyDate | null;
  /** Names of the custom lists (Lumina "categories") this entry is in. */
  customLists?: string[];
}

const today = (): FuzzyDate => {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
};
const hasDate = (d?: FuzzyDate | null) => !!d?.year;

function applyPending(entry: ListEntry | null, pend: PendingMutation[]): ListEntry {
  let e: ListEntry = entry ? { ...entry } : { id: 0, progress: 0, status: 'PLANNING', score: 0 };
  for (const p of pend) {
    // Read or watched again offline: that doesn't take you back.
    if (p.auto && e.progress >= Number(p.patch.progress ?? 0) && e.status !== 'PLANNING') continue;
    e = { ...e, ...(p.patch as Partial<ListEntry>), pending: true };
  }
  return e;
}

/** Adds automatic start / completion dates. */
function withDates(patch: EntryPatch, current: ListEntry | null): EntryPatch {
  const out = { ...patch };
  if (patch.status === 'CURRENT' && !hasDate(current?.startedAt) && out.startedAt === undefined) out.startedAt = today();
  if (patch.status === 'COMPLETED') {
    if (!hasDate(current?.startedAt) && out.startedAt === undefined) out.startedAt = today();
    if (!hasDate(current?.completedAt) && out.completedAt === undefined) out.completedAt = today();
  }
  return out;
}

async function sendEntry(mediaId: number, patch: EntryPatch) {
  const q = `mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus, $scoreRaw: Int, $repeat: Int, $startedAt: FuzzyDateInput, $completedAt: FuzzyDateInput, $customLists: [String]) {
    SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status, scoreRaw: $scoreRaw, repeat: $repeat, startedAt: $startedAt, completedAt: $completedAt, customLists: $customLists) { ${ENTRY_FIELDS} }
  }`;
  const vars: Record<string, unknown> = { mediaId };
  if (patch.progress !== undefined) vars.progress = patch.progress;
  if (patch.status !== undefined) vars.status = patch.status;
  if (patch.score !== undefined) vars.scoreRaw = Math.round(patch.score * 10);
  if (patch.repeat !== undefined) vars.repeat = patch.repeat;
  if (patch.customLists !== undefined) vars.customLists = patch.customLists;
  if (patch.startedAt !== undefined) vars.startedAt = patch.startedAt ?? { year: null, month: null, day: null };
  if (patch.completedAt !== undefined) vars.completedAt = patch.completedAt ?? { year: null, month: null, day: null };
  const data = await gql<{ SaveMediaListEntry: ListEntry }>(q, vars, { useCache: false, priority: true });
  clearAniCache();
  return data.SaveMediaListEntry;
}

/** Saves a list entry. When AniList can't be reached, the change is queued and sent later. */
export async function saveEntry(mediaId: number, patch: EntryPatch, current: ListEntry | null = null, auto = false): Promise<ListEntry> {
  const full = withDates(patch, current);
  const later = () => {
    const add = !current && guests.has(mediaId) && patch.status === 'PLANNING';
    const item: PendingMutation = { mediaId, patch: { ...full }, at: Date.now(), ...(auto ? { auto } : {}), ...(add ? { add } : {}) };
    queueChange(item);
    return applyPending(current, [item]);
  };
  // AniList takes a break: saved here at once and sent by itself afterwards, instead of keeping you waiting.
  if (getState().auth && aniBreak() > 1) {
    sendSoon();
    return later();
  }
  try {
    if (auto && !getState().auth) throw new AuthError('Logged out of AniList');
    return await sendEntry(mediaId, full);
  } catch (e) {
    if (!isTemporary(e)) throw e;
    return later();
  }
}
let soon: ReturnType<typeof setTimeout> | undefined;
function sendSoon() {
  clearTimeout(soon);
  soon = setTimeout(() => (aniBreak() ? sendSoon() : void flushPendingSync(true)), (aniBreak() + 2) * 1000);
}
/** AniList can't take it right now (offline, busy, down, logged out), but will later. */
const isTemporary = (e: unknown) => e instanceof NetworkError || e instanceof AuthError || /AniList is (busy|having trouble)/.test(String((e as Error)?.message));
function queueChange(item: PendingMutation) {
  const all = getState().pendingSync;
  const same = item.auto ? all.find((p) => p.auto && p.mediaId === item.mediaId) : undefined;
  if (!same) return setState('pendingSync', [...all, item]);
  // One per title: the furthest one.
  const further = Number(item.patch.progress ?? 0) > Number(same.patch.progress ?? 0) ? item : { ...same, at: Math.max(same.at, item.at) };
  setState('pendingSync', [...all.filter((p) => p !== same), further]);
}
/**
 * Episodes or chapters finished on another of your devices (which may have been offline, or not logged in): sent to
 * AniList from here. It moves forward only, so one that device already sent itself changes nothing.
 */
let deviceFlush: ReturnType<typeof setTimeout> | undefined;
export function queueFinishedElsewhere(list: { mediaId: number; number: number; at: number }[]) {
  const s = getState();
  if (!s.auth || !s.settings.autoSync || !list.length) return;
  for (const x of list) if (x.mediaId > 0) queueChange({ mediaId: x.mediaId, patch: { progress: Math.floor(x.number), status: 'CURRENT' }, at: x.at, auto: true });
  clearTimeout(deviceFlush);
  deviceFlush = setTimeout(() => void flushPendingSync(), 15_000);
}

export async function deleteEntry(entryId: number) {
  await gql(`mutation ($id: Int) { DeleteMediaListEntry(id: $id) { deleted } }`, { id: entryId }, { useCache: false });
  clearAniCache();
}

/** Your progress on AniList for these titles (0 = on no list), 50 at a time. */
export async function fetchProgress(ids: number[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (let i = 0; i < ids.length; i += 50) {
    const part = ids.slice(i, i + 50);
    const d = await gql<{ Page: { media: { id: number; mediaListEntry: { progress: number } | null }[] } }>(
      `query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids) { id mediaListEntry { progress } } } }`,
      { ids: part },
      { useCache: false, priority: true },
    );
    for (const m of d.Page.media) out[m.id] = m.mediaListEntry?.progress ?? 0;
  }
  return out;
}

let flushing = false;
/**
 * Sends queued changes in the order they were made. If AniList has a newer change for the same
 * entry (its updatedAt is after the queued change), the remote one wins and the queued change is dropped.
 */
export async function flushPendingSync(quiet = false): Promise<number> {
  const s = getState();
  if (flushing || !s.auth || !s.pendingSync.length) return 0;
  flushing = true;
  let sent = 0;
  try {
    const queue = [...s.pendingSync].sort((a, b) => a.at - b.at);
    for (const item of queue) {
      try {
        const remote = await gql<{ Media: { mediaListEntry: ListEntry | null; episodes: number | null; chapters: number | null } }>(
          `query ($id: Int) { Media(id: $id) { episodes chapters mediaListEntry { ${ENTRY_FIELDS} } } }`,
          { id: item.mediaId },
          { useCache: false, priority: true },
        );
        const r = remote.Media.mediaListEntry;
        const remoteNewer = r?.updatedAt && r.updatedAt * 1000 > item.at;
        const patch = item.patch as EntryPatch;
        if (item.auto) {
          // What you watched or read counts even when AniList changed meanwhile, as long as it's further. Never
          // backwards: reading an old chapter again offline leaves your place alone. Started over since then: leave it.
          const progress = patch.progress ?? 0;
          const again = remoteNewer && r?.status === 'REPEATING';
          if (!again && (!r || r.progress < progress || (r.status === 'PLANNING' && r.progress <= progress))) {
            const max = remote.Media.episodes ?? remote.Media.chapters;
            const status: ListStatus = r?.status === 'COMPLETED' || (max && progress >= max) ? 'COMPLETED' : r?.status === 'REPEATING' ? 'REPEATING' : 'CURRENT';
            const saved = await sendEntry(item.mediaId, withDates({ progress, status }, r));
            window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId: item.mediaId, entry: saved } }));
            sent++;
          }
        } else if (!remoteNewer && !(item.add && r)) {
          // Set by hand: exactly what you chose, unless AniList has something newer.
          const saved = await sendEntry(item.mediaId, patch);
          window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId: item.mediaId, entry: saved } }));
          sent++;
        }
      } catch (e) {
        if (isTemporary(e)) break; // keep this one and the rest for later
        // Other errors (deleted media etc.): drop the item.
      }
      setState(
        'pendingSync',
        getState().pendingSync.filter((p) => p !== item && !(p.at === item.at && p.mediaId === item.mediaId)),
      );
    }
  } finally {
    flushing = false;
  }
  if (sent && !quiet) toast(`Synced ${sent} offline change${sent > 1 ? 's' : ''} to AniList`, 'success');
  return sent;
}

/**
 * Called by the player (episode) or reader (chapter) when the watched/read threshold is reached.
 * Only moves progress forward; marks COMPLETED on the final episode/chapter.
 */
export async function syncProgress(mediaId: number, number: number, total?: number | null): Promise<ListEntry | null> {
  const s = getState();
  if (!s.auth || !s.settings.autoSync || mediaId <= 0 || s.settings.incognito) return null;
  // Written down first: on a bad connection AniList is asked for a while, and the app may be closed meanwhile.
  const progress = Math.floor(number);
  queueChange({ mediaId, patch: { progress, status: 'CURRENT' }, at: Date.now(), auto: true });
  let keep = false;
  try {
    const saved = await sendProgress(mediaId, number, total);
    keep = !!saved?.pending;
    return saved;
  } finally {
    if (!keep) setState('pendingSync', getState().pendingSync.filter((p) => !(p.auto && p.mediaId === mediaId && Number(p.patch.progress ?? 0) <= progress)));
  }
}
async function sendProgress(mediaId: number, number: number, total?: number | null): Promise<ListEntry | null> {
  const s = getState();
  let entry: ListEntry | null = null;
  let remoteTotal: number | null = null;
  try {
    const media = await gql<{ Media: { mediaListEntry: ListEntry | null; episodes: number | null; chapters: number | null } }>(
      `query ($id: Int) { Media(id: $id) { episodes chapters mediaListEntry { ${ENTRY_FIELDS} } } }`,
      { id: mediaId },
      { useCache: false, priority: true },
    );
    entry = media.Media.mediaListEntry;
    remoteTotal = media.Media.episodes ?? media.Media.chapters;
  } catch (e) {
    if (!isTemporary(e)) throw e;
    const pend = s.pendingSync.filter((p) => p.mediaId === mediaId && !p.auto);
    entry = pend.length ? applyPending(null, pend) : null;
  }
  const progress = Math.floor(number);
  if (entry && entry.progress >= progress && entry.status !== 'PLANNING') return null;
  const max = total ?? remoteTotal;
  const status: ListStatus =
    max && progress >= max ? 'COMPLETED' : entry?.status === 'REPEATING' ? 'REPEATING' : 'CURRENT';
  const saved = await saveEntry(mediaId, { progress: Math.max(progress, entry?.progress ?? 0), status }, entry, true);
  // Lets an open title page show the new status/progress without a reload.
  window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId, entry: saved } }));
  return saved;
}

export const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music',
  'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
];
export const ADULT_GENRES = ['Hentai'];
/** The themes people look for most, by AniList's tag names. */
export const THEMES: Record<MediaKind, string[]> = {
  anime: ['Isekai', 'School', 'Magic', 'Super Power', 'Martial Arts', 'Time Manipulation', 'Reincarnation', 'Vampire', 'Demons', 'Military', 'Historical', 'Samurai', 'Survival', 'Video Games', 'Iyashikei', 'Found Family', 'Love Triangle', 'Tragedy'],
  manga: ['Isekai', 'Cultivation', 'Reincarnation', 'Villainess', 'Dungeon', 'Magic', 'Super Power', 'Martial Arts', 'Revenge', 'Time Manipulation', 'School', 'Survival', 'Historical', 'Samurai', 'Demons', 'Video Games', 'Love Triangle', 'Full Color'],
};

export const STATUS_LABEL: Record<ListStatus, string> = {
  CURRENT: 'Watching',
  PLANNING: 'Plan to watch',
  COMPLETED: 'Completed',
  PAUSED: 'Paused',
  DROPPED: 'Dropped',
  REPEATING: 'Rewatching',
};
export const MANGA_STATUS_LABEL: Record<ListStatus, string> = {
  CURRENT: 'Reading',
  PLANNING: 'Plan to read',
  COMPLETED: 'Completed',
  PAUSED: 'Paused',
  DROPPED: 'Dropped',
  REPEATING: 'Rereading',
};
export const statusLabel = (s: ListStatus, kind: MediaKind) => (kind === 'manga' ? MANGA_STATUS_LABEL : STATUS_LABEL)[s];

export const FORMAT_LABEL: Record<string, string> = {
  TV: 'TV', TV_SHORT: 'TV Short', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music',
};
export const MANGA_FORMAT_LABEL: Record<string, string> = { MANGA: 'Manga', NOVEL: 'Light Novel', ONE_SHOT: 'One Shot' };
export const formatLabel = (f?: string | null) => (f ? FORMAT_LABEL[f] ?? MANGA_FORMAT_LABEL[f] ?? f : '');

/**
 * Logs in to AniList and remembers the account. "window" opens AniList inside Lumina (the AniList session is kept,
 * so next time it's one click); "browser" uses the system browser. Uses Lumina's built-in client unless you set your own.
 */
export async function loginAniList(mode: 'window' | 'browser' = 'window'): Promise<AniUser> {
  return acceptLogin(await window.lumina.anilistLogin(aniClientId(), mode));
}
/** Checks a login with AniList and uses it from now on (your own, or one a linked device of yours shared). */
export async function acceptLogin(token: string): Promise<AniUser> {
  const user = await fetchViewer(token);
  setState('auth', { token, user });
  // Logged in again: the choice to stay logged out (see devices.ts) is over.
  localStorage.removeItem('lumina.aniLoggedOut');
  setState('lastAniUser', user);
  clearAniCache();
  void flushPendingSync();
  return user;
}

// ───────────── Custom lists (Lumina's categories, synced with AniList) ─────────────

/** Your AniList custom lists for anime or manga, in AniList's order. */
export async function fetchCustomLists(kind: MediaKind, fresh = false): Promise<string[]> {
  if (!getState().auth) return [];
  const d = await gql<{ Viewer: { mediaListOptions: { animeList: { customLists: string[] | null }; mangaList: { customLists: string[] | null } } } }>(
    `query { Viewer { mediaListOptions { animeList { customLists } mangaList { customLists } } } }`,
    {},
    { useCache: !fresh },
  );
  const o = d.Viewer.mediaListOptions;
  return (kind === 'manga' ? o.mangaList.customLists : o.animeList.customLists) ?? [];
}

/** Replaces your custom lists for anime or manga (a removed list is taken off every entry by AniList). */
export async function saveCustomLists(kind: MediaKind, names: string[]): Promise<string[]> {
  const arg = kind === 'manga' ? 'mangaListOptions' : 'animeListOptions';
  const d = await gql<{ UpdateUser: { mediaListOptions: { animeList: { customLists: string[] | null }; mangaList: { customLists: string[] | null } } } }>(
    `mutation ($lists: [String]) { UpdateUser(${arg}: { customLists: $lists }) { mediaListOptions { animeList { customLists } mangaList { customLists } } } }`,
    { lists: names },
    { useCache: false },
  );
  clearAniCache();
  const o = d.UpdateUser.mediaListOptions;
  return (kind === 'manga' ? o.mangaList.customLists : o.animeList.customLists) ?? [];
}

/** The custom lists an entry is in, as names. */
export const entryLists = (e: Pick<ListEntry, 'customLists'> | null | undefined) =>
  Object.entries(e?.customLists ?? {})
    .filter(([, on]) => on)
    .map(([n]) => n);
