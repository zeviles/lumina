import { getState, setState, type AniUser, type MediaKind, type PendingMutation, type TitleLang } from '../state';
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
  season?: string | null;
  seasonYear?: number | null;
  averageScore?: number | null;
  popularity?: number | null;
  genres: string[];
  tags?: { name: string; isAdult: boolean }[];
  isAdult: boolean;
  synonyms?: string[];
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
  /** Saved locally, waiting to be sent to AniList. */
  pending?: boolean;
}

const ENTRY_FIELDS = 'id progress status score(format: POINT_10_DECIMAL) repeat updatedAt startedAt { year month day } completedAt { year month day }';

export interface MediaDetail extends Media {
  relations: { edges: { relationType: string; node: Media & { type: string } }[] };
  recommendations: { nodes: { mediaRecommendation: Media | null }[] };
}

const MEDIA_FIELDS = `
  id idMal
  title { romaji english native userPreferred }
  coverImage { extraLarge large color }
  bannerImage
  description(asHtml: false)
  type episodes chapters volumes duration format status season seasonYear averageScore popularity genres isAdult synonyms
  tags { name isAdult }
  nextAiringEpisode { episode airingAt }
  trailer { id site }
  studios(isMain: true) { nodes { name } }
  mediaListEntry { ${ENTRY_FIELDS} }
`;

const cache = new Map<string, { at: number; data: unknown }>();

/** Thrown when AniList can't be reached at all (offline, DNS, blocked). */
export class NetworkError extends Error {}

export async function gql<T>(query: string, variables: Record<string, unknown> = {}, { useCache = true } = {}): Promise<T> {
  const token = getState().auth?.token;
  const key = JSON.stringify([query, variables, !!token]);
  const hit = cache.get(key);
  if (useCache && hit && Date.now() - hit.at < 5 * 60_000) return hit.data as T;

  let res: Response;
  try {
    res = await fetch(API, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ query, variables }),
    });
  } catch {
    // Offline: serve stale data if we have it.
    if (hit) return hit.data as T;
    throw new NetworkError('Can’t reach AniList. Check your internet connection.');
  }
  if (res.status === 429) throw new Error('AniList rate limit reached. Wait a minute and try again.');
  const json = await res.json();
  if (json.errors?.length) {
    const msg = String(json.errors[0].message ?? 'AniList error');
    if (res.status === 401 || /invalid token/i.test(msg)) {
      setState('auth', null);
      throw new Error('Your AniList session expired. Log in again from Settings.');
    }
    throw new Error(msg);
  }
  cache.set(key, { at: Date.now(), data: json.data });
  return json.data as T;
}

export function clearAniCache() {
  cache.clear();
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

/** Whether a title passes the 18+ switch and the tag/genre blocklist. */
export function visible(m: Pick<Media, 'isAdult' | 'genres' | 'tags'>): boolean {
  const s = getState().settings;
  if (!s.showAdult && m.isAdult) return false;
  const names = [...(m.genres ?? []), ...(m.tags ?? []).map((t) => t.name)].map((x) => x.toLowerCase());
  if (!s.showAdult) {
    if (names.some((n) => ADULT_TAGS.includes(n))) return false;
    if ((m.tags ?? []).some((t) => t.isAdult)) return false;
  }
  return !s.blockedTags.length || !names.some((n) => s.blockedTags.includes(n));
}

export const kindToType = (k: MediaKind) => (k === 'manga' ? 'MANGA' : 'ANIME');
export const isManga = (m: Pick<Media, 'type'>) => m.type === 'MANGA';
export const unitCount = (m: Pick<Media, 'type' | 'episodes' | 'chapters'>) => (isManga(m) ? m.chapters : m.episodes);

// ───────────── Queries ─────────────

export async function fetchHome(kind: MediaKind = 'anime') {
  const { season, year } = currentSeason();
  const type = kindToType(kind);
  const seasonQ =
    kind === 'anime'
      ? `season: Page(perPage: 24) { media(type: ANIME, sort: POPULARITY_DESC, season: $season, seasonYear: $year, isAdult: $isAdult) { ${MEDIA_FIELDS} } }`
      : `season: Page(perPage: 24) { media(type: MANGA, sort: TRENDING_DESC, status: RELEASING, isAdult: $isAdult) { ${MEDIA_FIELDS} } }`;
  const q = `query ($isAdult: Boolean${kind === 'anime' ? ', $season: MediaSeason, $year: Int' : ''}) {
    trending: Page(perPage: 24) { media(type: ${type}, sort: TRENDING_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
    ${seasonQ}
    popular: Page(perPage: 24) { media(type: ${type}, sort: POPULARITY_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
    top: Page(perPage: 24) { media(type: ${type}, sort: SCORE_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
  }`;
  type P = { media: Media[] };
  const vars: Record<string, unknown> = { isAdult: adultFilter('safe') };
  if (kind === 'anime') Object.assign(vars, { season, year });
  return gql<{ trending: P; season: P; popular: P; top: P }>(q, vars);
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
}

export async function browse(o: BrowseOptions) {
  const type = kindToType(o.kind ?? 'anime');
  const q = `query ($page: Int, $search: String, $genre: String, $format: MediaFormat, $season: MediaSeason, $seasonYear: Int, $status: MediaStatus, $sort: [MediaSort], $isAdult: Boolean) {
    Page(page: $page, perPage: 30) {
      pageInfo { hasNextPage }
      media(type: ${type}, search: $search, genre: $genre, format: $format, season: $season, seasonYear: $seasonYear, status: $status, sort: $sort, isAdult: $isAdult) { ${MEDIA_FIELDS} }
    }
  }`;
  const data = await gql<{ Page: { pageInfo: { hasNextPage: boolean }; media: Media[] } }>(q, {
    page: o.page ?? 1,
    search: o.search || null,
    genre: o.genre || null,
    format: o.format || null,
    season: o.season || null,
    seasonYear: o.seasonYear || null,
    status: o.status || null,
    sort: [o.sort || (o.search ? 'SEARCH_MATCH' : 'POPULARITY_DESC')],
    isAdult: adultFilter(o.adult),
  });
  return data.Page;
}

export async function fetchMedia(id: number, fresh = false) {
  const q = `query ($id: Int) { Media(id: $id) {
    ${MEDIA_FIELDS}
    staff(perPage: 4, sort: RELEVANCE) { edges { role node { name { full } } } }
    relations { edges { relationType(version: 2) node { ${MEDIA_FIELDS} } } }
    recommendations(perPage: 16, sort: RATING_DESC) { nodes { mediaRecommendation { ${MEDIA_FIELDS} } } }
  } }`;
  const data = await gql<{ Media: MediaDetail }>(q, { id }, { useCache: !fresh });
  const m = data.Media;
  // Apply changes still waiting in the offline queue.
  const pend = getState().pendingSync.filter((p) => p.mediaId === id);
  if (pend.length) m.mediaListEntry = applyPending(m.mediaListEntry ?? null, pend);
  return m;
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
      lists { name isCustomList entries { id progress score(format: POINT_10_DECIMAL) status updatedAt media { ${MEDIA_FIELDS} } } }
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
}

const today = (): FuzzyDate => {
  const d = new Date();
  return { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() };
};
const hasDate = (d?: FuzzyDate | null) => !!d?.year;

function applyPending(entry: ListEntry | null, pend: PendingMutation[]): ListEntry {
  let e: ListEntry = entry ? { ...entry } : { id: 0, progress: 0, status: 'PLANNING', score: 0 };
  for (const p of pend) e = { ...e, ...(p.patch as Partial<ListEntry>), pending: true };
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
  const q = `mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus, $scoreRaw: Int, $repeat: Int, $startedAt: FuzzyDateInput, $completedAt: FuzzyDateInput) {
    SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status, scoreRaw: $scoreRaw, repeat: $repeat, startedAt: $startedAt, completedAt: $completedAt) { ${ENTRY_FIELDS} }
  }`;
  const vars: Record<string, unknown> = { mediaId };
  if (patch.progress !== undefined) vars.progress = patch.progress;
  if (patch.status !== undefined) vars.status = patch.status;
  if (patch.score !== undefined) vars.scoreRaw = Math.round(patch.score * 10);
  if (patch.repeat !== undefined) vars.repeat = patch.repeat;
  if (patch.startedAt !== undefined) vars.startedAt = patch.startedAt ?? { year: null, month: null, day: null };
  if (patch.completedAt !== undefined) vars.completedAt = patch.completedAt ?? { year: null, month: null, day: null };
  const data = await gql<{ SaveMediaListEntry: ListEntry }>(q, vars, { useCache: false });
  clearAniCache();
  return data.SaveMediaListEntry;
}

/** Saves a list entry. When AniList can't be reached, the change is queued and sent later. */
export async function saveEntry(mediaId: number, patch: EntryPatch, current: ListEntry | null = null): Promise<ListEntry> {
  const full = withDates(patch, current);
  try {
    return await sendEntry(mediaId, full);
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e;
    const s = getState();
    setState('pendingSync', [...s.pendingSync, { mediaId, patch: { ...full }, at: Date.now() }]);
    return applyPending(current, [{ mediaId, patch: { ...full }, at: Date.now() }]);
  }
}

export async function deleteEntry(entryId: number) {
  await gql(`mutation ($id: Int) { DeleteMediaListEntry(id: $id) { deleted } }`, { id: entryId }, { useCache: false });
  clearAniCache();
}

let flushing = false;
/**
 * Sends queued changes in the order they were made. If AniList has a newer change for the same
 * entry (its updatedAt is after the queued change), the remote one wins and the queued change is dropped.
 */
export async function flushPendingSync(): Promise<number> {
  const s = getState();
  if (flushing || !s.auth || !s.pendingSync.length) return 0;
  flushing = true;
  let sent = 0;
  try {
    const queue = [...s.pendingSync].sort((a, b) => a.at - b.at);
    for (const item of queue) {
      try {
        const remote = await gql<{ Media: { mediaListEntry: ListEntry | null } }>(
          `query ($id: Int) { Media(id: $id) { mediaListEntry { ${ENTRY_FIELDS} } } }`,
          { id: item.mediaId },
          { useCache: false },
        );
        const r = remote.Media.mediaListEntry;
        const remoteNewer = r?.updatedAt && r.updatedAt * 1000 > item.at;
        const patch = item.patch as EntryPatch;
        // Never move progress backwards because of an old queued change.
        const stale = remoteNewer || (r && patch.progress !== undefined && r.progress > patch.progress && !patch.status);
        if (!stale) {
          await sendEntry(item.mediaId, patch);
          sent++;
        }
      } catch (e) {
        if (e instanceof NetworkError) break; // still offline, keep the rest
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
  if (sent) toast(`Synced ${sent} offline change${sent > 1 ? 's' : ''} to AniList`, 'success');
  return sent;
}

/**
 * Called by the player (episode) or reader (chapter) when the watched/read threshold is reached.
 * Only moves progress forward; marks COMPLETED on the final episode/chapter.
 */
export async function syncProgress(mediaId: number, number: number, total?: number | null): Promise<ListEntry | null> {
  const s = getState();
  if (!s.auth || !s.settings.autoSync || mediaId <= 0) return null;
  let entry: ListEntry | null = null;
  let remoteTotal: number | null = null;
  try {
    const media = await gql<{ Media: { mediaListEntry: ListEntry | null; episodes: number | null; chapters: number | null } }>(
      `query ($id: Int) { Media(id: $id) { episodes chapters mediaListEntry { ${ENTRY_FIELDS} } } }`,
      { id: mediaId },
      { useCache: false },
    );
    entry = media.Media.mediaListEntry;
    remoteTotal = media.Media.episodes ?? media.Media.chapters;
  } catch (e) {
    if (!(e instanceof NetworkError)) throw e;
    const pend = s.pendingSync.filter((p) => p.mediaId === mediaId);
    entry = pend.length ? applyPending(null, pend) : null;
  }
  const progress = Math.floor(number);
  if (entry && entry.progress >= progress && entry.status !== 'PLANNING') return null;
  const max = total ?? remoteTotal;
  const status: ListStatus =
    max && progress >= max ? 'COMPLETED' : entry?.status === 'REPEATING' ? 'REPEATING' : 'CURRENT';
  return saveEntry(mediaId, { progress: Math.max(progress, entry?.progress ?? 0), status }, entry);
}
/** @deprecated kept for older callers */
export const syncEpisodeWatched = syncProgress;

export const GENRES = [
  'Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music',
  'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller',
];
export const ADULT_GENRES = ['Hentai'];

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
