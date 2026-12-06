import { getState, setState, type AniUser, type TitleLang } from '../state';

const API = 'https://graphql.anilist.co';

export interface Media {
  id: number;
  idMal?: number | null;
  title: { romaji?: string | null; english?: string | null; native?: string | null; userPreferred?: string | null };
  coverImage: { extraLarge?: string | null; large?: string | null; color?: string | null };
  bannerImage?: string | null;
  description?: string | null;
  episodes?: number | null;
  duration?: number | null;
  format?: string | null;
  status?: string | null;
  season?: string | null;
  seasonYear?: number | null;
  averageScore?: number | null;
  popularity?: number | null;
  genres: string[];
  isAdult: boolean;
  synonyms?: string[];
  nextAiringEpisode?: { episode: number; airingAt: number } | null;
  trailer?: { id: string; site: string } | null;
  studios?: { nodes: { name: string }[] } | null;
  mediaListEntry?: ListEntry | null;
}

export type ListStatus = 'CURRENT' | 'PLANNING' | 'COMPLETED' | 'DROPPED' | 'PAUSED' | 'REPEATING';

export interface ListEntry {
  id: number;
  progress: number;
  status: ListStatus;
  score: number;
}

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
  episodes duration format status season seasonYear averageScore popularity genres isAdult synonyms
  nextAiringEpisode { episode airingAt }
  trailer { id site }
  studios(isMain: true) { nodes { name } }
  mediaListEntry { id progress status score }
`;

const cache = new Map<string, { at: number; data: unknown }>();

export async function gql<T>(query: string, variables: Record<string, unknown> = {}, { useCache = true } = {}): Promise<T> {
  const token = getState().auth?.token;
  const key = JSON.stringify([query, variables, !!token]);
  const hit = cache.get(key);
  if (useCache && hit && Date.now() - hit.at < 5 * 60_000) return hit.data as T;

  const res = await fetch(API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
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

export const visible = (m: Media) => getState().settings.showAdult || !m.isAdult;

// ───────────── Queries ─────────────

export async function fetchHome() {
  const { season, year } = currentSeason();
  const q = `query ($isAdult: Boolean, $season: MediaSeason, $year: Int) {
    trending: Page(perPage: 24) { media(type: ANIME, sort: TRENDING_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
    season: Page(perPage: 24) { media(type: ANIME, sort: POPULARITY_DESC, season: $season, seasonYear: $year, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
    popular: Page(perPage: 24) { media(type: ANIME, sort: POPULARITY_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
    top: Page(perPage: 24) { media(type: ANIME, sort: SCORE_DESC, isAdult: $isAdult) { ${MEDIA_FIELDS} } }
  }`;
  type P = { media: Media[] };
  return gql<{ trending: P; season: P; popular: P; top: P }>(q, { isAdult: adultFilter('safe'), season, year });
}

export interface BrowseOptions {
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
  const q = `query ($page: Int, $search: String, $genre: String, $format: MediaFormat, $season: MediaSeason, $seasonYear: Int, $status: MediaStatus, $sort: [MediaSort], $isAdult: Boolean) {
    Page(page: $page, perPage: 30) {
      pageInfo { hasNextPage }
      media(type: ANIME, search: $search, genre: $genre, format: $format, season: $season, seasonYear: $seasonYear, status: $status, sort: $sort, isAdult: $isAdult) { ${MEDIA_FIELDS} }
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
  const q = `query ($id: Int) { Media(id: $id, type: ANIME) {
    ${MEDIA_FIELDS}
    relations { edges { relationType(version: 2) node { ${MEDIA_FIELDS} type } } }
    recommendations(perPage: 16, sort: RATING_DESC) { nodes { mediaRecommendation { ${MEDIA_FIELDS} } } }
  } }`;
  const data = await gql<{ Media: MediaDetail }>(q, { id }, { useCache: !fresh });
  return data.Media;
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
}

export async function fetchLibrary(status?: ListStatus, fresh = false) {
  const user = getState().auth?.user;
  if (!user) return [];
  const q = `query ($userId: Int, $status: MediaListStatus) {
    MediaListCollection(userId: $userId, type: ANIME, status: $status, sort: UPDATED_TIME_DESC) {
      lists { entries { id progress score status updatedAt media { ${MEDIA_FIELDS} } } }
    }
  }`;
  const data = await gql<{ MediaListCollection: { lists: { entries: LibraryEntry[] }[] } }>(
    q,
    { userId: user.id, status: status ?? null },
    { useCache: !fresh },
  );
  const seen = new Set<number>();
  return data.MediaListCollection.lists
    .flatMap((l) => l.entries)
    .filter((e) => (seen.has(e.id) ? false : (seen.add(e.id), true)))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function saveEntry(mediaId: number, patch: { progress?: number; status?: ListStatus; score?: number }) {
  const q = `mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus, $score: Float) {
    SaveMediaListEntry(mediaId: $mediaId, progress: $progress, status: $status, score: $score) { id progress status score }
  }`;
  const data = await gql<{ SaveMediaListEntry: ListEntry }>(
    q,
    { mediaId, progress: patch.progress ?? null, status: patch.status ?? null, score: patch.score ?? null },
    { useCache: false },
  );
  clearAniCache();
  return data.SaveMediaListEntry;
}

export async function deleteEntry(entryId: number) {
  await gql(`mutation ($id: Int) { DeleteMediaListEntry(id: $id) { deleted } }`, { id: entryId }, { useCache: false });
  clearAniCache();
}

/**
 * Called by the player when an episode passes the watched threshold.
 * Only moves progress forward; marks COMPLETED on the final episode.
 */
export async function syncEpisodeWatched(mediaId: number, episode: number, totalEpisodes?: number | null) {
  const s = getState();
  if (!s.auth || !s.settings.autoSync) return null;
  const media = await gql<{ Media: { mediaListEntry: ListEntry | null; episodes: number | null } }>(
    `query ($id: Int) { Media(id: $id) { episodes mediaListEntry { id progress status score } } }`,
    { id: mediaId },
    { useCache: false },
  );
  const entry = media.Media.mediaListEntry;
  if (entry && entry.progress >= episode && entry.status !== 'PLANNING') return null;
  const total = totalEpisodes ?? media.Media.episodes;
  const status: ListStatus =
    total && episode >= total ? 'COMPLETED' : entry?.status === 'REPEATING' ? 'REPEATING' : 'CURRENT';
  return saveEntry(mediaId, { progress: Math.max(episode, entry?.progress ?? 0), status });
}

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

export const FORMAT_LABEL: Record<string, string> = {
  TV: 'TV', TV_SHORT: 'TV Short', MOVIE: 'Movie', SPECIAL: 'Special', OVA: 'OVA', ONA: 'ONA', MUSIC: 'Music',
};
