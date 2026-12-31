// Kitsu's catalogue, as a stand-in for AniList's search and Discover while AniList is at its limit (30 questions a
// minute) or slow. No login, and nothing of yours is sent. It knows the AniList number of nearly everything, new and
// announced shows included, so what it finds is an ordinary title in Lumina: opened, saved and synced with AniList.
import { adultFilter, currentSeason, fromElsewhere, type BrowseOptions, type fetchHome, type Media } from './anilist';
import { noteSmall } from './images';
import { titleIndex } from './titleIndex';

const PER_PAGE = 20;
/** AniList's name → Kitsu's, where they differ. */
const GENRE: Record<string, string> = { 'Sci-Fi': 'Science Fiction', 'Mahou Shoujo': 'Magical Girl', School: 'School Life', 'Time Manipulation': 'Time Travel', Demons: 'Demon' };
const OURS = Object.fromEntries(Object.entries(GENRE).map(([a, k]) => [k, a]));
/** Themes Kitsu has no word for: only AniList can answer those. */
const UNKNOWN = new Set(['Reincarnation', 'Survival', 'Video Games', 'Iyashikei', 'Found Family', 'Love Triangle', 'Tragedy', 'Cultivation', 'Villainess', 'Dungeon', 'Full Color', 'Hentai']);
const GENRES = new Set(['Action', 'Adventure', 'Comedy', 'Drama', 'Ecchi', 'Fantasy', 'Horror', 'Mahou Shoujo', 'Mecha', 'Music', 'Mystery', 'Psychological', 'Romance', 'Sci-Fi', 'Slice of Life', 'Sports', 'Supernatural', 'Thriller']);
const slug = (name: string) => (GENRE[name] ?? name).toLowerCase().replace(/[^a-z0-9]+/g, '-');
const STATUS: Record<string, string> = { RELEASING: 'current', FINISHED: 'finished', NOT_YET_RELEASED: 'upcoming,unreleased' };
const SORT: Record<string, string> = { SCORE_DESC: '-averageRating', START_DATE_DESC: '-startDate', ID_DESC: '-createdAt', FAVOURITES_DESC: '-favoritesCount' };
const COUNTRY: Record<string, string> = { JP: 'manga', KR: 'manhwa', CN: 'manhua' };

interface Item {
  id: string;
  type: string;
  attributes: any;
  relationships?: Record<string, { data?: { type: string; id: string }[] }>;
}
type Answer = { data?: Item[]; included?: Item[]; links?: { next?: string } };

function toMedia(d: Item, more: Map<string, any>, manga: boolean): Media | null {
  const a = d.attributes;
  const site = manga ? 'manga' : 'anime';
  const of = (rel: string) => (d.relationships?.[rel]?.data ?? []).map((x) => more.get(`${x.type}:${x.id}`)).filter(Boolean);
  const number = (s: string) => Number(of('mappings').find((m) => m.externalSite === `${s}/${site}`)?.externalId) || undefined;
  const idMal = number('myanimelist');
  const id = number('anilist') ?? (idMal ? titleIndex().find((t) => t.kind === site && t.idMal === idMal)?.id : undefined);
  if (!id) return null;
  const names = of('categories').map((c) => OURS[c.title] ?? String(c.title));
  const t = a.titles ?? {};
  // Its newer pictures have another name in every size.
  noteSmall(a.posterImage?.large, a.posterImage?.tiny, a.posterImage?.medium);
  noteSmall(a.posterImage?.medium, a.posterImage?.tiny, a.posterImage?.medium);
  noteSmall(a.coverImage?.large, a.coverImage?.tiny);
  const [year, month] = String(a.startDate ?? '').split('-').map(Number);
  const kind = String(a.subtype ?? '');
  return {
    id,
    idMal,
    type: manga ? 'MANGA' : 'ANIME',
    // (Of many manhwa the English name is only among the other ones.)
    title: { english: t.en ?? t.en_us ?? ((a.abbreviatedTitles ?? []) as string[]).find((x) => /^[\x20-\x7e’]+$/.test(x) && /\b(?:the|of|is|to|and|my|with|for|an?|i)\b/i.test(x) && !/\b(?:el|la|los|de|que|en|der|die|das|le|les|il|di|ser|un|una)\b/i.test(x)) ?? null, romaji: t.en_jp ?? t.en_kr ?? t.en_cn ?? a.canonicalTitle, native: t.ja_jp ?? t.ko_kr ?? t.zh_cn ?? null, userPreferred: a.canonicalTitle },
    synonyms: [...new Set([a.canonicalTitle, ...(a.abbreviatedTitles ?? []), ...Object.values(t)].filter(Boolean) as string[])],
    coverImage: { extraLarge: a.posterImage?.large ?? a.posterImage?.original, large: a.posterImage?.medium ?? a.posterImage?.small },
    bannerImage: a.coverImage?.large ?? a.coverImage?.original ?? null,
    description: a.synopsis ?? '',
    episodes: a.episodeCount ?? null,
    chapters: a.chapterCount ?? null,
    volumes: a.volumeCount ?? null,
    duration: a.episodeLength ?? null,
    format: manga ? (kind === 'novel' ? 'NOVEL' : kind === 'oneshot' ? 'ONE_SHOT' : 'MANGA') : kind.toUpperCase() || null,
    status: a.status === 'current' ? 'RELEASING' : a.status === 'finished' ? 'FINISHED' : 'NOT_YET_RELEASED',
    season: !manga && month ? (['WINTER', 'SPRING', 'SUMMER', 'FALL'][Math.floor((month - 1) / 3)] ?? null) : null,
    seasonYear: !manga && year ? year : null,
    startDate: { year: year || null },
    averageScore: a.averageRating ? Math.round(Number(a.averageRating)) : null,
    popularity: a.userCount ?? 0,
    genres: names.filter((n) => GENRES.has(n)),
    tags: names.filter((n) => !GENRES.has(n)).map((name) => ({ name, isAdult: false })),
    isAdult: !!a.nsfw || a.ageRating === 'R18',
    countryOfOrigin: manga ? (kind === 'manhwa' ? 'KR' : kind === 'manhua' ? 'CN' : 'JP') : null,
    nextAiringEpisode: null,
    mediaListEntry: null,
  };
}

/** Only what toMedia reads: the whole answer is three times as big, and its pictures wait behind it. A field a kind doesn't have (manga: nsfw) is answered with an error. */
const FIELDS = 'titles,canonicalTitle,abbreviatedTitles,startDate,subtype,posterImage,coverImage,synopsis,status,averageRating,userCount,ageRating,mappings,categories';
const lean = (site: string) =>
  `fields[${site}]=${FIELDS},${site === 'manga' ? 'chapterCount,volumeCount' : 'nsfw,episodeCount,episodeLength'}&fields[mappings]=externalSite,externalId&fields[categories]=title`;

const ask = async (what: string): Promise<Answer | null> => {
  // A line that drops things: asked again instead of waiting for an answer that won't come.
  for (let n = 0; ; n++) {
    const ctl = new AbortController();
    const late = setTimeout(() => ctl.abort(), [4500, 8000, 12_000][n]);
    try {
      const r = await fetch(`https://kitsu.app/api/edge/${what}`, { headers: { Accept: 'application/vnd.api+json' }, signal: ctl.signal });
      clearTimeout(late);
      const body = setTimeout(() => ctl.abort(), 12_000);
      return r.ok ? await r.json().finally(() => clearTimeout(body)) : null;
    } catch (e) {
      if (n >= 2 || navigator.onLine === false) throw e;
      await new Promise((res) => setTimeout(res, 400 + 900 * n));
    } finally {
      clearTimeout(late);
    }
  }
};
const read = (j: Answer | null, manga: boolean): Media[] => {
  const more = new Map((j?.included ?? []).map((i) => [`${i.type}:${i.id}`, i.attributes]));
  return (j?.data ?? []).flatMap((d) => toMedia(d, more, manga) ?? []);
};

/** Titles by their AniList or MyAnimeList number (what the other catalogues' typo-tolerant searches come back with). `own`: as Kitsu has them, even when AniList told something before. */
export async function kitsuByIds(kind: 'anime' | 'manga', ids: number[], malIds: number[], own = false): Promise<Media[]> {
  const find = async (site: string, list: number[]) =>
    list.length ? ((await ask(`mappings?filter[externalSite]=${site}/${kind}&filter[externalId]=${list.slice(0, 20).join(',')}&include=item&page[limit]=20`))?.included ?? []) : [];
  const items = (await Promise.all([find('anilist', ids), find('myanimelist', malIds)])).flat().filter((i) => i.type === kind);
  const their = [...new Set(items.map((i) => i.id))].slice(0, PER_PAGE);
  if (!their.length) return [];
  const got = read(await ask(`${kind}?filter[id]=${their.join(',')}&include=mappings,categories&page[limit]=${PER_PAGE}&${lean(kind)}`), kind === 'manga');
  return own ? got : fromElsewhere(got);
}

/** One page of Discover or a search. null when Kitsu can't answer this question. */
export async function kitsuBrowse(o: BrowseOptions, adult: boolean | null): Promise<{ media: Media[]; pageInfo: { hasNextPage: boolean } } | null> {
  const manga = o.kind === 'manga';
  const want = [...(o.genre ? [o.genre] : []), ...(o.genres ?? []), ...(o.tags ?? [])];
  if (want.some((g) => UNKNOWN.has(g)) || (o.country && !COUNTRY[o.country])) return null;
  const p = new URLSearchParams();
  const only = (k: string, v?: string | number | null) => v && p.set(`filter[${k}]`, String(v));
  only('text', o.search?.trim());
  only('categories', want.map(slug).join(','));
  only('status', o.status ? (STATUS[o.status] ?? 'current') : o.released ? 'current,finished' : '');
  if (!manga) only('season', o.season?.toLowerCase());
  only(manga ? 'year' : 'seasonYear', manga ? o.startYear : (o.seasonYear ?? o.startYear));
  only('subtype', manga ? (o.format === 'NOVEL' ? 'novel' : o.format === 'ONE_SHOT' ? 'oneshot' : o.country ? COUNTRY[o.country] : o.format ? 'manga,manhwa,manhua' : '') : o.format === 'TV_SHORT' ? 'TV' : o.format === 'MOVIE' ? 'movie' : o.format === 'SPECIAL' ? 'special' : o.format === 'MUSIC' ? 'music' : o.format);
  if (adult === true) only('ageRating', 'R18');
  if (!o.search?.trim()) p.set('sort', SORT[o.sort ?? ''] ?? '-userCount');
  p.set('include', 'mappings,categories');
  p.set('page[limit]', String(PER_PAGE));
  const first = ((o.page ?? 1) - 1) * PER_PAGE * 2;
  const site = manga ? 'manga' : 'anime';
  const asks = [first, first + PER_PAGE].map((at) => `${p}&page[offset]=${at}`);
  // Announced without a date: after the ones that have one, as many of those are only a name.
  if (o.status === 'NOT_YET_RELEASED') {
    p.set('filter[status]', 'tba');
    asks.push(`${p}&page[offset]=${first / 2}`);
  }
  const pages = await Promise.all(asks.map((x) => ask(`${site}?${x}&${lean(site)}`).catch(() => null)));
  if (!pages.some(Boolean)) return null;
  const media = pages.flatMap((x) => read(x, manga));
  return { media: fromElsewhere([...new Map(media.map((m) => [m.id, m])).values()]), pageInfo: { hasNextPage: pages.slice(1).some((x) => x?.links?.next) } };
}

/** Home's rows, for when there are none from last time and AniList can't give them yet. */
export async function kitsuHome(kind: 'anime' | 'manga'): Promise<Awaited<ReturnType<typeof fetchHome>> | null> {
  const adult = adultFilter('safe');
  const row = async (o: BrowseOptions) => ({ media: (await kitsuBrowse({ kind, ...o }, adult).catch(() => null))?.media.filter((m) => adult === null || m.isAdult === adult) ?? [] });
  const { season, year } = currentSeason();
  const [now, popular, top, upcoming, movies] = await Promise.all([
    row(kind === 'anime' ? { season, seasonYear: year } : { status: 'RELEASING' }),
    row({}),
    row({ sort: 'SCORE_DESC' }),
    ...(kind === 'anime' ? [row({ status: 'NOT_YET_RELEASED' }), row({ format: 'MOVIE' })] : []),
  ]);
  return popular.media.length ? { trending: now, season: now, popular, top, upcoming, movies } : null;
}
