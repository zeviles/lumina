import { playableUrl } from './extensions';
// More catalogues for search, so niche titles turn up: MyAnimeList (through Jikan) for anime, manga, manhwa,
// manhua and light novels, and MangaDex for things to read (very complete for manhwa, manhua and indie manga).
// Each lookup returns the ids it can link to AniList, plus the titles AniList may not have at all.

export interface CatalogTitle {
  key: string;
  title: string;
  alt: string[];
  cover?: string;
  type?: string;
  year?: number;
  from: 'MyAnimeList' | 'MangaDex' | 'Shikimori';
  mal?: number;
  al?: number;
  adult?: boolean;
  /** For the Discover filters (AniList names where they match). */
  genres?: string[];
  status?: string;
  format?: string;
  season?: string;
  country?: string;
}
export interface CatalogHits {
  al: number[];
  mal: number[];
  titles: CatalogTitle[];
}
export const NO_HITS: CatalogHits = { al: [], mal: [], titles: [] };

const cache = new Map<string, Promise<CatalogHits>>();
/**
 * A catalogue that keeps failing is skipped for a while, so a dead one never slows search down. One slow answer
 * doesn't count (Jikan is often slow for a moment): only two failures in a row, and then only for a few minutes.
 */
const downUntil = new Map<string, number>();
const fails = new Map<string, number>();
function cached(key: string, fn: () => Promise<CatalogHits>, ms = 5000) {
  const site = key.split(':')[0];
  if ((downUntil.get(site) ?? 0) > Date.now()) return Promise.resolve(NO_HITS);
  if (!cache.has(key)) {
    const p = withLimit(fn(), ms).then(
      (r) => (fails.set(site, 0), r),
      (e) => {
        const n = (fails.get(site) ?? 0) + 1;
        fails.set(site, n);
        if (n >= 2) downUntil.set(site, Date.now() + Math.min(10, 2 * (n - 1)) * 60_000);
        throw e;
      },
    );
    cache.set(key, p);
    p.catch(() => cache.delete(key));
    if (cache.size > 150) cache.delete(cache.keys().next().value!);
  }
  return cache.get(key)!;
}
export const clearCatalogCache = () => cache.clear();
const withLimit = <T,>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))]);

/** MyAnimeList search (Jikan). `adult` false hides 18+ entries. */
export function jikanSearch(q: string, kind: 'anime' | 'manga', adult: boolean | null): Promise<CatalogHits> {
  return cached(`jikan:${kind}:${adult}:${q.toLowerCase()}`, async () => {
    const url = `https://api.jikan.moe/v4/${kind}?q=${encodeURIComponent(q)}&limit=15${adult === false ? '&sfw=true' : ''}`;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`Jikan ${r.status}`);
    const j = await r.json();
    const titles: CatalogTitle[] = [];
    for (const d of j.data ?? []) {
      if (!d?.mal_id) continue;
      const isAdult = (d.rating ?? '').startsWith('Rx') || (d.genres ?? []).concat(d.explicit_genres ?? []).some((g: any) => /hentai|erotica/i.test(g?.name));
      if (adult === true && !isAdult) continue;
      titles.push({
        key: `mal:${kind}:${d.mal_id}`,
        title: d.title_english || d.title,
        alt: [d.title, d.title_english, d.title_japanese, ...(d.title_synonyms ?? []), ...((d.titles ?? []).map((t: any) => t?.title))].filter(Boolean),
        cover: d.images?.webp?.image_url || d.images?.jpg?.image_url,
        type: d.type || undefined,
        year: d.year || (d.published?.prop?.from?.year ?? d.aired?.prop?.from?.year) || undefined,
        from: 'MyAnimeList',
        mal: d.mal_id,
        adult: isAdult,
        genres: [...(d.genres ?? []), ...(d.themes ?? []), ...(d.explicit_genres ?? [])].map((g: any) => String(g?.name ?? '')).filter(Boolean),
        status: JIKAN_STATUS[d.status] ?? 'OTHER',
        format: JIKAN_FORMAT[d.type] ?? String(d.type ?? '').toUpperCase(),
        season: d.season ? String(d.season).toUpperCase() : undefined,
        country: d.type === 'Manhwa' ? 'KR' : d.type === 'Manhua' ? 'CN' : 'JP',
      });
    }
    return { al: [], mal: titles.map((t) => t.mal!), titles };
  });
}

async function getJson(url: string, site = 'MangaDex') {
  // MangaDex and Shikimori turn away browsers (and Shikimori sends no CORS headers): ask through the app's own
  // proxy, as an app.
  const r = await fetch(await playableUrl(url, { 'User-Agent': 'Lumina/1.0 (anime and manga app)' }));
  if (!r.ok) throw new Error(`${site} ${r.status}`);
  return r.json();
}

const SHIKI = 'https://shikimori.io';
const SHIKI_STATUS: Record<string, string> = { anons: 'NOT_YET_RELEASED', ongoing: 'RELEASING', released: 'FINISHED', paused: 'HIATUS', discontinued: 'CANCELLED' };
const SHIKI_FORMAT: Record<string, string> = {
  tv: 'TV',
  movie: 'MOVIE',
  ova: 'OVA',
  ona: 'ONA',
  special: 'SPECIAL',
  tv_special: 'TV_SHORT',
  music: 'MUSIC',
  pv: 'MUSIC',
  cm: 'MUSIC',
  manga: 'MANGA',
  manhwa: 'MANGA',
  manhua: 'MANGA',
  light_novel: 'NOVEL',
  novel: 'NOVEL',
  one_shot: 'ONE_SHOT',
  doujin: 'MANGA',
};
/**
 * Shikimori search. Its ids are MyAnimeList ids, and its search forgives typos and knows fan shorthand
 * ("tbate", "solo levling"), so it finds titles the others miss.
 */
export function shikimoriSearch(q: string, kind: 'anime' | 'manga', adult: boolean | null): Promise<CatalogHits> {
  return cached(`shiki:${kind}:${adult}:${q.toLowerCase()}`, async () => {
    const url = `${SHIKI}/api/${kind === 'manga' ? 'mangas' : 'animes'}?search=${encodeURIComponent(q)}&limit=12${adult === false ? '&censored=true' : ''}`;
    const list = await getJson(url, 'Shikimori');
    const titles: CatalogTitle[] = [];
    for (const d of Array.isArray(list) ? list : []) {
      if (!d?.id || !d.name) continue;
      const img = d.image?.original && !String(d.image.original).includes('missing') ? SHIKI + d.image.original : undefined;
      const year = Number(String(d.aired_on ?? '').slice(0, 4)) || undefined;
      titles.push({
        key: `mal:${kind}:${d.id}`,
        title: d.name,
        alt: [d.name, d.russian].filter(Boolean),
        cover: img,
        type: d.kind ? String(d.kind).replace(/_/g, ' ').replace(/^\w/, (c: string) => c.toUpperCase()) : undefined,
        year,
        from: 'Shikimori',
        mal: d.id,
        status: SHIKI_STATUS[d.status] ?? 'OTHER',
        format: SHIKI_FORMAT[d.kind] ?? String(d.kind ?? '').toUpperCase(),
        country: d.kind === 'manhwa' ? 'KR' : d.kind === 'manhua' ? 'CN' : 'JP',
      });
    }
    return { al: [], mal: titles.map((t) => t.mal!), titles };
  });
}

const JIKAN_STATUS: Record<string, string> = {
  'Finished Airing': 'FINISHED',
  Finished: 'FINISHED',
  'Currently Airing': 'RELEASING',
  Publishing: 'RELEASING',
  'Not yet aired': 'NOT_YET_RELEASED',
  'Not yet published': 'NOT_YET_RELEASED',
  'On Hiatus': 'HIATUS',
  Discontinued: 'CANCELLED',
};
const JIKAN_FORMAT: Record<string, string> = {
  TV: 'TV',
  Movie: 'MOVIE',
  OVA: 'OVA',
  ONA: 'ONA',
  Special: 'SPECIAL',
  'TV Special': 'TV_SHORT',
  Music: 'MUSIC',
  Manga: 'MANGA',
  Manhwa: 'MANGA',
  Manhua: 'MANGA',
  'Light Novel': 'NOVEL',
  Novel: 'NOVEL',
  'One-shot': 'ONE_SHOT',
  Doujinshi: 'MANGA',
};
const MDX_TYPE: Record<string, string> = { ja: 'Manga', ko: 'Manhwa', zh: 'Manhua', 'zh-hk': 'Manhua' };
/** MangaDex search: manga, manhwa, manhua, webtoons. */
export function mangadexSearch(q: string, adult: boolean | null): Promise<CatalogHits> {
  return cached(`mdx:${adult}:${q.toLowerCase()}`, async () => {
    const ratings = adult === true ? ['erotica', 'pornographic'] : adult === false ? ['safe', 'suggestive'] : ['safe', 'suggestive', 'erotica', 'pornographic'];
    const url =
      `https://api.mangadex.org/manga?title=${encodeURIComponent(q)}&limit=15&includes[]=cover_art&order[relevance]=desc` +
      ratings.map((r) => `&contentRating[]=${r}`).join('');
    const j = await getJson(url);
    const titles: CatalogTitle[] = [];
    for (const d of j?.data ?? []) {
      const a = d?.attributes;
      if (!a) continue;
      const names = [...Object.values(a.title ?? {}), ...(a.altTitles ?? []).flatMap((t: any) => Object.values(t ?? {}))].filter((x): x is string => typeof x === 'string');
      const en = a.title?.en || (a.altTitles ?? []).map((t: any) => t?.en).find(Boolean) || names[0];
      if (!en) continue;
      const file = (d.relationships ?? []).find((r: any) => r.type === 'cover_art')?.attributes?.fileName;
      const al = Number(a.links?.al) || undefined;
      const mal = Number(a.links?.mal) || undefined;
      titles.push({
        key: `mdx:${d.id}`,
        title: en,
        alt: names,
        cover: file ? `https://uploads.mangadex.org/covers/${d.id}/${file}.256.jpg` : undefined,
        type: MDX_TYPE[a.originalLanguage] ?? 'Comic',
        year: a.year || undefined,
        from: 'MangaDex',
        al,
        mal,
        genres: (d.attributes?.tags ?? []).map((t: any) => String(t?.attributes?.name?.en ?? '')).filter(Boolean),
        status: a.status === 'completed' ? 'FINISHED' : a.status === 'ongoing' ? 'RELEASING' : a.status === 'hiatus' ? 'HIATUS' : a.status === 'cancelled' ? 'CANCELLED' : 'OTHER',
        format: 'MANGA',
        country: a.originalLanguage === 'ko' ? 'KR' : a.originalLanguage?.startsWith('zh') ? 'CN' : a.originalLanguage === 'ja' ? 'JP' : String(a.originalLanguage ?? '').toUpperCase(),
        adult: a.contentRating === 'erotica' || a.contentRating === 'pornographic',
      });
    }
    return { al: titles.map((t) => t.al).filter((x): x is number => !!x), mal: titles.map((t) => t.mal).filter((x): x is number => !!x), titles };
  });
}
