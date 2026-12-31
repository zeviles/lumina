// Title search that forgives typos, extra words and nicknames.
//
// AniList's own search only matches close spellings: "solo levling", "demon slayer season 4", "jujutsu
// kaisen manga" or "tbate" find nothing. So the first page merges three lookups and re-ranks them:
//   1. AniList with the query as typed,
//   2. AniList with the query cleaned up (nicknames expanded, "manga", "season 4", "dub"… dropped),
//   3. Kitsu, whose search is typo-tolerant, mapped back to AniList (and MyAnimeList) ids.
// Every lookup is optional: if Kitsu is slow or down, AniList's results still come back.
import { adultFilter, aniBusy, browse, seenMedia, clearAniSearches, browseWithAlt, mediaByIds, type BrowseOptions, type Media } from './anilist';
import { kitsuBrowse, kitsuByIds } from './kitsu';
import { refreshTitleIndex, titleIndex } from './titleIndex';
import { storyOf } from './seasons';
import { clearCatalogCache, jikanSearch, mangadexSearch, NO_HITS, shikimoriSearch, type CatalogTitle } from './catalogs';
import { searchSource } from './extensions';
import { foldWord } from './titleMatch';
import type { ExtSearchItem } from '../types';

type Page = { media: Media[]; pageInfo: { hasNextPage: boolean; total?: number }; extras?: CatalogTitle[] };

/** Common fan nicknames → the title to search. Lower-case, words only. */
const NICKNAMES: Record<string, string> = {
  aot: 'attack on titan',
  snk: 'shingeki no kyojin',
  jjk: 'jujutsu kaisen',
  mha: 'my hero academia',
  bnha: 'boku no hero academia',
  opm: 'one punch man',
  kny: 'demon slayer',
  csm: 'chainsaw man',
  fmab: 'fullmetal alchemist brotherhood',
  fma: 'fullmetal alchemist',
  hxh: 'hunter x hunter',
  jojo: 'jojos bizarre adventure',
  tbate: 'the beginning after the end',
  orv: 'omniscient reader',
  sl: 'solo leveling',
  tog: 'tower of god',
  dbz: 'dragon ball z',
  dbs: 'dragon ball super',
  eva: 'neon genesis evangelion',
  nge: 'neon genesis evangelion',
  sao: 'sword art online',
  rezero: 're zero',
  konosuba: 'kono subarashii sekai ni shukufuku wo',
  danmachi: 'dungeon ni deai wo motomeru',
  oshinoko: 'oshi no ko',
  mob: 'mob psycho 100',
  aharen: 'aharen san wa hakarenai',
  spyfamily: 'spy x family',
  bsd: 'bungo stray dogs',
  sxf: 'spy x family',
  tpn: 'the promised neverland',
  kaguya: 'kaguya sama love is war',
  mushoku: 'mushoku tensei',
  slime: 'that time i got reincarnated as a slime',
  tensura: 'tensei shitara slime datta ken',
};

/** Words that describe the medium or audio rather than the title. */
const NOISE = /\b(anime|manga|manhwa|manhua|webtoon|comic|comics|light novel|novel|ln|wn|ova|ona|movie|film|series|tv|dub|dubbed|sub|subbed|english|eng|raw|raws|full|online|free|watch|read|episodes?|chapters?|ep|ch)\b/g;

const norm = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/['’`]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ') // any script: 귀멸의 칼날, Атака титанов, ผ่าพิภพไททัน
    .trim();

/** The query with nicknames expanded and noise / season words removed; '' if nothing changed. */
export function cleanQuery(q: string): string {
  let s = norm(q);
  const whole = s.replace(/ /g, '');
  if (NICKNAMES[whole]) return NICKNAMES[whole];
  s = s
    .split(' ')
    .map((w) => NICKNAMES[w] ?? w)
    .join(' ');
  s = s
    .replace(NOISE, ' ')
    .replace(/\b(season|part|cour|s)\s*\d+\b/g, ' ')
    .replace(/\b\d+(st|nd|rd|th)\s+(season|part|cour)\b/g, ' ')
    .replace(/\b(final|last)\s+season\b/g, ' final season')
    .replace(/\s+/g, ' ')
    .trim();
  return s && s !== norm(q) ? s : '';
}

function edits(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  let before = prev;
  let least = 0;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // Two letters swapped ("nmae") is one slip, not two.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
      best = Math.min(best, cur[j]);
    }
    if (best > max && least > max) return max + 1;
    least = best;
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}

let builtIn: Promise<[string, number][]> | null = null;
/** Anime whose name (any of them, in any language) is the query with a letter or two wrong, from the list in the app. */
async function misspelled(q: string): Promise<number[]> {
  const plain = norm(q).replace(/ /g, '');
  if (plain.length < 6) return [];
  builtIn ??= fetch(new URL('names/anime.txt', document.baseURI))
    .then((r) => r.text())
    .then((t) => t.split('\n').flatMap((l) => l.split('|').slice(1).map((n): [string, number] => [norm(n).replace(/ /g, ''), Number(l.split('|', 1)[0])])));
  builtIn.catch(() => (builtIn = null));
  const max = plain.length >= 16 ? 3 : plain.length >= 9 ? 2 : 1;
  const found = new Map<number, number>();
  for (const [n, id] of await builtIn) {
    const d = Math.abs(n.length - plain.length) > max ? 9 : edits(plain, n, max);
    if (d <= max && d < (found.get(id) ?? 9)) found.set(id, d);
  }
  return [...found].sort((x, y) => x[1] - y[1]).slice(0, 10).map(([id]) => id);
}

const allowed = (w: string) => (w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0);

/** How well one title matches the query words, 0..1. */
function titleScore(words: string[], title: string): number {
  const t = norm(title);
  if (!t) return 0;
  // "shoujo" and "shojo" are the same word.
  const qWords = words.map(foldWord);
  const tw = t.split(' ').map(foldWord);
  const qj = qWords.join('');
  const tj = tw.join('');
  if (qj === tj || qj === tw.filter((w) => !STOP.has(w)).join('')) return 1;
  if (qj.length >= 4 && tj.startsWith(qj)) return 0.92;
  if (qj.length >= 6 && edits(qj, tj, allowed(qj)) <= allowed(qj)) return 0.9;
  // Long words count more than short ones, so "after" and "end" can't stand in for "beginning".
  let hit = 0;
  let total = 0;
  const used = new Set<number>();
  for (const q of qWords) {
    let best = 0;
    let at = -1;
    tw.forEach((w, i) => {
      const s = w === q ? 1 : q.length >= 3 && w.startsWith(q) ? 0.85 : edits(q, w, allowed(q)) <= allowed(q) ? 0.8 : 0;
      if (s > best) [best, at] = [s, i];
    });
    const weight = Math.max(2, q.length);
    hit += best * weight;
    total += weight;
    if (at >= 0) used.add(at);
  }
  const coverage = hit / total;
  return coverage * 0.85 + 0.15 * (used.size / tw.length);
}

/** Words that say little on their own; dropped from matching when the query has others. */
const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'in', 'on', 'no', 'wa', 'ga', 'wo', 'ni', 'de', 'x']);

/** The season or part the query asks for ("season 4", "4th season", "s4", "part 2"), if any. */
function seasonOf(q: string): number | null {
  const s = norm(q);
  const m = /\b(?:season|part|cour|s)\s*(\d{1,2})\b/.exec(s) ?? /\b(\d{1,2})(?:st|nd|rd|th)\s+(?:season|part|cour)\b/.exec(s);
  return m ? Number(m[1]) : null;
}
const ORDINAL = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
function namesSeason(m: Media, n: number): boolean {
  const re = new RegExp(`\\b(?:season|part|cour|s)\\s*${n}\\b|\\b${n}(?:st|nd|rd|th)\\s+(?:season|part|cour)\\b|\\b${ORDINAL[n] ?? '_'}\\s+season\\b`);
  return [m.title.english, m.title.romaji, ...(m.synonyms ?? [])].some((t) => t && re.test(norm(t)));
}

export function matchScore(q: string, m: Media): number {
  const all = norm(q).split(' ').filter(Boolean);
  const qWords = all.some((w) => !STOP.has(w)) ? all.filter((w) => !STOP.has(w)) : all;
  if (!qWords.length) return 0;
  const titles = [m.title.english, m.title.romaji, m.title.native, m.title.userPreferred, ...(m.synonyms ?? [])].filter(Boolean) as string[];
  let best = 0;
  for (const t of titles) best = Math.max(best, titleScore(qWords, t));
  return best;
}

/**
 * Shorter searches for when the whole query finds nothing: its telling words, longest first. Most searches want the
 * words in the title's own order; "titan on attack" finds nothing, "attack" or "titan" does, and the ranking then
 * looks at all the words again.
 */
export function searchPieces(q: string): string[] {
  const words = norm(cleanQuery(q) || q)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOP.has(w));
  if (norm(q).split(' ').length < 2) return [];
  return [...new Set(words)].sort((a, b) => b.length - a.length).slice(0, 2);
}

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

const kitsuCache = new Map<string, Promise<{ al: number[]; mal: number[] }>>();

/** Forget cached lookups (after the new-titles index refreshes, so new releases show up). */
export function clearSearchCaches() {
  kitsuCache.clear();
  clearCatalogCache();
  clearAniSearches();
}
/** Kitsu's typo-tolerant search → AniList and MyAnimeList ids, best match first. */
export function kitsuIds(q: string, kind: 'anime' | 'manga'): Promise<{ al: number[]; mal: number[]; names?: Map<string, string[]> }> {
  const key = `${kind}:${q.toLowerCase()}`;
  if (!kitsuCache.has(key)) {
    const p = (async () => {
      const url =
        `https://kitsu.app/api/edge/${kind}?filter[text]=${encodeURIComponent(q)}&page[limit]=10` +
        `&include=mappings&fields[mappings]=externalSite,externalId&fields[${kind}]=canonicalTitle,titles,abbreviatedTitles,mappings`;
      const r = await fetch(url, { headers: { Accept: 'application/vnd.api+json' } });
      if (!r.ok) throw new Error(`Kitsu HTTP ${r.status}`);
      const j = await r.json();
      const maps = new Map<string, { externalSite: string; externalId: string }>();
      for (const m of j.included ?? []) if (m.type === 'mappings') maps.set(m.id, m.attributes);
      const al: number[] = [];
      const mal: number[] = [];
      /** What Kitsu calls each of them ("al 21", "mal 5"): it knows names AniList doesn't. */
      const names = new Map<string, string[]>();
      for (const d of j.data ?? []) {
        const ms = (d.relationships?.mappings?.data ?? []).map((x: { id: string }) => maps.get(x.id)).filter(Boolean);
        const a = ms.find((m: any) => m.externalSite === `anilist/${kind}`);
        const b = ms.find((m: any) => m.externalSite === `myanimelist/${kind}`);
        if (a && +a.externalId) al.push(+a.externalId);
        else if (b && +b.externalId) mal.push(+b.externalId);
        const t = d.attributes ?? {};
        const all = [t.canonicalTitle, ...Object.values(t.titles ?? {}), ...(t.abbreviatedTitles ?? [])].filter((x): x is string => typeof x === 'string' && !!x.trim());
        if (a) names.set(`al ${+a.externalId}`, all);
        else if (b) names.set(`mal ${+b.externalId}`, all);
      }
      return { al, mal, names };
    })();
    kitsuCache.set(key, p);
    p.catch(() => kitsuCache.delete(key));
    if (kitsuCache.size > 200) kitsuCache.delete(kitsuCache.keys().next().value!);
  }
  return kitsuCache.get(key)!;
}

/**
 * AniList browse with a forgiving search on the first page. Later pages continue AniList's own
 * results (the caller drops ones already shown).
 */
/**
 * Matches in the local index of new, airing and upcoming titles (refreshed from AniList every few hours),
 * by title words or by an abbreviation worked out from the title. Best first, with their scores.
 */
export function localMatches(q: string, kind: 'anime' | 'manga', adult: BrowseOptions['adult']): { id: number; score: number }[] {
  const all = norm(q).split(' ').filter(Boolean);
  if (!all.length) return [];
  const qWords = all.some((w) => !STOP.has(w)) ? all.filter((w) => !STOP.has(w)) : all;
  const joined = all.join('');
  const allowAdult = adultFilter(adult);
  const out: { id: number; score: number; start: number }[] = [];
  for (const e of titleIndex()) {
    if (e.kind !== kind) continue;
    if (allowAdult === false && e.isAdult) continue;
    if (allowAdult === true && !e.isAdult) continue;
    let score = joined.length >= 2 && e.abbr.includes(joined) ? 0.9 : 0;
    for (const t of e.titles) if (score < 1) score = Math.max(score, titleScore(qWords, t));
    if (score >= 0.6) out.push({ id: e.id, score, start: e.start });
  }
  return out.sort((a, b) => b.score - a.score || b.start - a.start).slice(0, 8);
}

/** Whether a title matches every filter. */
export function fitsFilters(o: BrowseOptions, m: Media): boolean {
  const allowAdult = adultFilter(o.adult);
  return (
    (!o.genre || m.genres?.includes(o.genre)) &&
    (!o.format || m.format === o.format) &&
    (!o.status || (m.liveStatus ?? m.status) === o.status) &&
    (!o.released || m.status !== 'NOT_YET_RELEASED') &&
    (!o.startYear || m.startDate?.year === o.startYear) &&
    (o.tags ?? []).every((t) => m.tags?.some((x) => x.name === t)) &&
    !(o.excludeTags ?? []).some((t) => m.tags?.some((x) => x.name === t)) &&
    (!o.season || m.season === o.season) &&
    (!o.seasonYear || m.seasonYear === o.seasonYear) &&
    (!o.country || m.countryOfOrigin === o.country) &&
    (o.genres ?? []).every((g) => m.genres?.includes(g)) &&
    !(o.excludeGenres ?? []).some((g) => m.genres?.includes(g)) &&
    (!o.minScore || (m.averageScore ?? 0) >= o.minScore) &&
    (!o.notOnList || !m.mediaListEntry) &&
    (allowAdult === null || !!m.isAdult === allowAdult)
  );
}
/** Titles Lumina has already seen that fit what is typed so far, best first: there before anything is asked. */
export function seenMatches(o: BrowseOptions): Media[] {
  const q = (o.search ?? '').trim();
  const type = o.kind === 'manga' ? 'MANGA' : 'ANIME';
  const cleaned = cleanQuery(q);
  return seenMedia()
    .filter((m) => m.type === type && fitsFilters(o, m))
    .map((m) => ({ m, s: Math.max(matchScore(q, m), cleaned ? matchScore(cleaned, m) : 0) }))
    .filter((x) => x.s >= 0.7)
    .sort((a, b) => b.s - a.s || (b.m.popularity ?? 0) - (a.m.popularity ?? 0))
    .slice(0, 20)
    .map((x) => x.m);
}
/** Titles already seen on this device that match the filters, best first: shown while AniList is slow or taking a break. */
export function knownMatches(o: BrowseOptions): Media[] {
  const type = o.kind === 'manga' ? 'MANGA' : 'ANIME';
  const by = (m: Media) => (o.sort === 'SCORE_DESC' ? m.averageScore : o.sort === 'START_DATE_DESC' ? m.startDate?.year : o.sort === 'ID_DESC' ? m.id : m.popularity) ?? 0;
  return seenMedia()
    .filter((m) => m.type === type && fitsFilters(o, m))
    .sort((a, b) => by(b) - by(a) || (b.popularity ?? 0) - (a.popularity ?? 0))
    .slice(0, 42);
}

/** The query names a season, part, film or number itself, so a sequel may well be what's meant. */
const ASKS_SEQUEL = /\b(season|part|cour|movie|film|ova|final|s\d+|\d+(st|nd|rd|th)?|ii|iii|iv)\b/;

/** How long AniList gets before the other catalogue is asked as well. */
const PATIENCE_MS = 1500;
/**
 * AniList's answer; while it is at its limit, slow or down, Kitsu's instead, so nothing ever waits for it. What AniList
 * says later still goes to `late` (and is kept, so the next look has it).
 */
async function orKitsu<T>(ask: () => Promise<T>, o: BrowseOptions, as: (p: Page) => T, late?: (r: T) => void, right: (m: Media) => boolean = () => true): Promise<T> {
  let done = false;
  let used = false;
  const ani = ask();
  ani.then((r) => ((done = true), used && late?.(r)), () => (done = true));
  // It may also reach its limit on this very question.
  for (const until = Date.now() + PATIENCE_MS; !done && !aniBusy() && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
  if (!done || (await ani.then(() => false, () => true))) {
    const other = withTimeout(kitsuBrowse(o, adultFilter(o.adult)), 7000, null);
    const first = await Promise.race([other, ani.then(() => null, () => other)]);
    const media = (first ?? null)?.media.filter((m) => fitsFilters(o, m) && right(m)) ?? [];
    if (media.length) {
      used = true;
      return as({ media, pageInfo: first!.pageInfo });
    }
    // Nothing there either: a search ends soon, with what the other catalogues have, not after AniList's break.
    if (o.search) {
      const nothing = as({ media: [], pageInfo: { hasNextPage: false } });
      return Promise.race([ani, new Promise<T>((r) => setTimeout(() => ((used = true), r(nothing)), aniBusy() ? 0 : 3000))]);
    }
  }
  return ani;
}

/**
 * The search. AniList's answer is handed to `onPartial` as soon as it is there (about half a second); the other
 * catalogues then add what it missed, and the promise resolves with the complete list.
 */
export async function smartBrowse(o: BrowseOptions, onPartial?: (p: Page) => void): Promise<Page> {
  const q = (o.search ?? '').trim();
  if (!q) return orKitsu<Page>(() => browse(o, onPartial), o, (p) => p, onPartial); // a saved page at once, then the fresh one
  if ((o.page ?? 1) > 1) return orKitsu<Page>(() => browse(o), o, (p) => p);
  const kind = o.kind === 'manga' ? 'manga' : 'anime';
  const cleaned = cleanQuery(q);
  const season = seasonOf(q);
  // Kitsu understands "season 4" itself, so it gets the query with nicknames expanded but seasons kept.
  const kq = season ? norm(q).split(' ').map((w) => NICKNAMES[w] ?? w).join(' ') : cleaned || q;
  const allowAdult = adultFilter(o.adult);
  // Every title shown must match every filter, wherever it came from (titles added by id from the other
  // catalogues or the local index are checked here too).
  const passes = (m: Media) => fitsFilters(o, m);
  const lc = (x: string) => x.toLowerCase();
  const extraPasses = (t: CatalogTitle) =>
    (!o.genre || (t.genres ?? []).map(lc).includes(lc(o.genre))) &&
    (!o.format || t.format === o.format) &&
    (!o.status || t.status === o.status) &&
    (!o.startYear || t.year === o.startYear) &&
    (o.tags ?? []).every((g) => (t.genres ?? []).map(lc).includes(lc(g))) &&
    !(o.excludeTags ?? []).some((g) => (t.genres ?? []).map(lc).includes(lc(g))) &&
    (!o.season || t.season === o.season) &&
    (!o.seasonYear || t.year === o.seasonYear) &&
    (!o.country || t.country === o.country) &&
    (o.genres ?? []).every((g) => (t.genres ?? []).map(lc).includes(lc(g))) &&
    !(o.excludeGenres ?? []).some((g) => (t.genres ?? []).map(lc).includes(lc(g))) &&
    !o.minScore &&
    (allowAdult === null || !!t.adult === allowAdult);
  // AniList's search drops some matches when filters are added (e.g. "hunter" + Manhwa + Action + Releasing
  // misses Metro Hunter), so with filters on, the plain search is fetched too and filtered here.
  const filtered = !!(o.genre || o.genres?.length || o.excludeGenres?.length || o.tags?.length || o.excludeTags?.length || o.minScore || o.format || o.status || o.season || o.seasonYear || o.startYear || o.country);
  const plain: BrowseOptions = { kind, search: o.search, adult: o.adult, sort: 'SEARCH_MATCH' };
  const broad: Promise<Media[]> = filtered
    ? Promise.all([1, 2].map((page) => withTimeout(browse({ ...plain, page }).then((r) => r.media), 6000, [] as Media[]))).then((p) => p.flat())
    : Promise.resolve([]);
  // New and upcoming titles known on this device are asked for in the same request, not in a second one afterwards.
  const local = localMatches(cleaned || q, kind, o.adult);
  if (cleaned) for (const l of localMatches(q, kind, o.adult)) if (!local.some((x) => x.id === l.id)) local.push(l);
  const localScore = new Map(local.map((l) => [l.id, l.score]));
  let empty = false;
  const main = orKitsu(
    () => browseWithAlt(o, cleaned, local.map((l) => l.id)),
    { ...o, search: kq },
    (p): Awaited<ReturnType<typeof browseWithAlt>> => ({ main: p, alt: [], known: [] }),
    // Found nothing meanwhile: AniList's own answer still comes in when it's there.
    (r) => empty && r.main.media.length + r.alt.length + r.known.length && onPartial?.(finish(r, none, NO_HITS, NO_HITS, NO_HITS, [], [])),
    // Its search is a loose one (any of the words will do).
    (m) => Math.max(matchScore(q, m), matchScore(kq, m)) >= 0.6,
  ).catch((e) => e as Error);
  const none = { al: [] as number[], mal: [] as number[] };
  // After the search, not before it (no-op unless the index is old).
  void main.then(() => refreshTitleIndex());
  let answered = false;
  if (onPartial) {
    // Titles Lumina has already seen show at once, before anything is asked.
    const seen = seenMatches(o);
    if (seen.length) queueMicrotask(() => !answered && onPartial({ media: seen, pageInfo: { hasNextPage: false } }));
    void main.then((r) => {
      answered = true;
      if (!(r instanceof Error) && r.main.media.length + r.alt.length + r.known.length) onPartial(finish(r, none, NO_HITS, NO_HITS, NO_HITS, [], []));
    });
  }
  const [first, kitsu, mal, mdx, shiki, wide] = await Promise.all([
    main,
    withTimeout(kitsuIds(kq, kind), 2500, { al: [] as number[], mal: [] as number[] }),
    // More catalogues, for niche titles and other names (MyAnimeList; MangaDex for things to read; Shikimori,
    // whose typo-tolerant search knows fan shorthand). A slow one is left behind rather than waited for.
    withTimeout(jikanSearch(kq, kind, allowAdult), 2500, NO_HITS),
    kind === 'manga' ? withTimeout(mangadexSearch(kq, allowAdult), 2500, NO_HITS) : Promise.resolve(NO_HITS),
    withTimeout(shikimoriSearch(kq, kind, allowAdult), 2500, NO_HITS),
    broad,
  ]);
  const got = first instanceof Error ? [] : [...first.main.media, ...first.alt, ...first.known];
  const have = new Set(got.map((m) => m.id));
  const haveMal = new Set(got.map((m) => m.idMal).filter(Boolean));
  // Nothing that fits yet (words in another order, one of them wrong).
  const fits = (l: Media[], least = 0.8) => l.some((m) => Math.max(matchScore(q, m), cleaned ? matchScore(cleaned, m) : 0) >= least);
  const typo = kind === 'anime' && !fits(got, 0.9) ? await withTimeout(misspelled(cleaned || q), 2500, [] as number[]) : [];
  const needAl = [...new Set([...typo, ...kitsu.al, ...mdx.al.slice(0, 8), ...local.map((l) => l.id)])].filter((id) => !have.has(id));
  const needMal = [...new Set([...kitsu.mal, ...mal.mal.slice(0, 10), ...mdx.mal.slice(0, 8), ...shiki.mal.slice(0, 8)])].filter((id) => !haveMal.has(id));
  const fromKitsu =
    first instanceof Error || !(needAl.length || needMal.length)
      ? []
      : aniBusy()
        ? (await withTimeout(kitsuByIds(kind, needAl, needMal), 4000, [] as Media[])).filter(passes)
        : await withTimeout(mediaByIds({ ...o, ids: needAl, malIds: needMal }), got.length ? 4000 : 15_000, [] as Media[]);
  if (first instanceof Error) {
    // AniList can't be reached: what the other catalogues found still opens on your sources.
    const others = finish({ main: { media: [], pageInfo: { hasNextPage: false } }, alt: [], known: [] }, kitsu, mal, mdx, shiki, [], []);
    if (!others.extras?.length) throw first;
    return others;
  }
  // Still nothing: look for its telling words one by one.
  if (!aniBusy() && !fits([...got, ...fromKitsu])) {
    const pages = await Promise.all(searchPieces(q).map((search) => withTimeout(browse({ ...plain, search }).then((r) => r.media), 5000, [] as Media[])));
    for (const m of pages.flat()) if (Math.max(matchScore(q, m), cleaned ? matchScore(cleaned, m) : 0) >= 0.6 && !wide.includes(m)) wide.push(m);
  }
  const result = finish(first, kitsu, mal, mdx, shiki, [...wide], fromKitsu);
  empty = !result.media.length;
  return season && kind === 'anime' && !aniBusy() ? await withTimeout(pickSeason(result, season), 6000, result) : result;

  /** "dr stone season 4": the series itself says which entries are season 4, whatever they're called. */
  async function pickSeason(page: Page, n: number): Promise<Page> {
    const names = cleaned || q;
    const top = [...page.media].filter((m) => matchScore(names, m) >= 0.7).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0];
    const story = top && (await storyOf(top.id));
    const ids = story?.seasons.filter((s) => s.group === `Season ${n}`).map((s) => s.id) ?? [];
    if (!ids.length) return page;
    const missing = ids.filter((id) => !page.media.some((m) => m.id === id));
    const all = [...page.media, ...(missing.length ? (await mediaByIds({ ...o, ids: missing })).filter(passes) : [])];
    const lead = ids.flatMap((id) => all.find((m) => m.id === id) ?? []);
    return { ...page, media: [...lead, ...all.filter((m) => !ids.includes(m.id))] };
  }

  /** Merges and ranks whatever has answered so far. */
  function finish(
    first: Awaited<ReturnType<typeof browseWithAlt>>,
    kitsu: { al: number[]; mal: number[] },
    mal: typeof NO_HITS,
    mdx: typeof NO_HITS,
    shiki: typeof NO_HITS,
    wide: Media[],
    fromKitsu: Media[],
  ): Page {
  const rawList = first.main.media;
  const clean = first.alt;

  const kRank = (m: Media) => {
    const i = kitsu.al.indexOf(m.id);
    const j = m.idMal ? kitsu.mal.indexOf(m.idMal) : -1;
    return i >= 0 ? i : j >= 0 ? kitsu.al.length + j : 99;
  };
  // Each title's best placing in the three lookups, as a bonus; and whether a lookup placed it high
  // enough to keep even if its titles don't look like the query (AniList also matches synonyms we lack).
  const media = new Map<number, Media>();
  const bonus = new Map<number, number>();
  const trusted = new Set<number>();
  const add = (m: Media, b: number, trust: boolean) => {
    media.set(m.id, m);
    bonus.set(m.id, Math.max(bonus.get(m.id) ?? 0, b));
    if (trust) trusted.add(m.id);
  };
  rawList.forEach((m, i) => add(m, 0.6 * (1 - i / 30), i < 8));
  clean.forEach((m, i) => add(m, 0.4 * (1 - i / 20), i < 3));
  wide.filter(passes).forEach((m, i) => !media.has(m.id) && add(m, 0.5 * Math.max(0, 1 - i / 30), false));
  [...first.known, ...fromKitsu].forEach((m) => !media.has(m.id) && add(m, 0.6 * Math.max(0, 1 - kRank(m) / 10), (localScore.get(m.id) ?? 0) >= 0.6));
  // New and upcoming titles have little popularity to rank by: a local-index hit makes up for it.
  for (const m of media.values()) {
    const l = localScore.get(m.id);
    if (l) {
      bonus.set(m.id, (bonus.get(m.id) ?? 0) + 0.8 * l);
      trusted.add(m.id);
    }
  }
  // Placing in the other catalogues: their top picks are trusted even under a name AniList spells differently.
  const catRank = (m: Media) => {
    const r = [
      mdx.al.indexOf(m.id),
      m.idMal ? mal.mal.indexOf(m.idMal) : -1,
      m.idMal ? mdx.mal.indexOf(m.idMal) : -1,
      m.idMal ? shiki.mal.indexOf(m.idMal) : -1,
    ].filter((x) => x >= 0);
    return r.length ? Math.min(...r) : 99;
  };
  for (const m of media.values()) {
    const c = catRank(m);
    if (c < 10) bonus.set(m.id, (bonus.get(m.id) ?? 0) + 0.35 * (1 - c / 10));
    if (c < 3) trusted.add(m.id);
  }
  for (const m of media.values()) {
    const k = kRank(m);
    if (k < 10) bonus.set(m.id, (bonus.get(m.id) ?? 0) + 0.3 * (1 - k / 10));
    // Kitsu's first pick for "<title> season N" is usually the right season even when it's named by arc.
    if (season && k === 0) bonus.set(m.id, (bonus.get(m.id) ?? 0) + 1.2);
    if (season && namesSeason(m, season)) bonus.set(m.id, (bonus.get(m.id) ?? 0) + 1.2);
  }

  const scored = [...media.values()].map((m) => {
    const match = Math.max(matchScore(q, m), cleaned ? matchScore(cleaned, m) : 0);
    const pop = Math.log10((m.popularity ?? 0) + 1);
    return { m, match, s: 3 * match + 0.25 * pop + (bonus.get(m.id) ?? 0) };
  });
  // Just the show's name means the show: an unreleased sequel or a spin-off that also carries the name comes right
  // after it, not before. (With "season 3", "movie"… in the query the sequel keeps its place.)
  const plainName = !season && !ASKS_SEQUEL.test(norm(q));
  if (plainName && scored.length > 1) {
    const good = scored.filter((x) => x.match >= 0.6);
    const top = good.sort((a, b) => (b.m.popularity ?? 0) - (a.m.popularity ?? 0))[0];
    const best = Math.max(...scored.map((x) => x.s));
    const bestMatch = Math.max(...good.map((x) => x.match), 0);
    const lead = scored.find((x) => x.s === best);
    // Only when it is far better known and fits the words about as well: a new show with its own name stays first.
    const unreleased = lead?.m.status === 'NOT_YET_RELEASED';
    // (Unless that is exactly what was typed.)
    const typed = !!lead && [lead.m.title.english, lead.m.title.romaji].some((t) => t && norm(t) === norm(q));
    if (top && lead && top !== lead && !(typed && unreleased) && (lead.match < 1 || unreleased) && top.match >= bestMatch - 0.2 && (top.m.popularity ?? 0) > (unreleased ? 1.5 : 5) * (lead.m.popularity ?? 0)) top.s = best + 0.1;
  }
  // What AniList's own search answers stays in the list (further down): it also knows names we aren't told.
  const fromAni = new Set(rawList.map((m) => m.id));
  let ranked = scored
    .filter((x) => x.match >= 0.5 || trusted.has(x.m.id) || fromAni.has(x.m.id))
    .filter((x) => passes(x.m))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.m);

  // Titles the other catalogues know that AniList doesn't (or that didn't link up): shown separately.
  const knownMal = new Set(ranked.map((m) => m.idMal).filter(Boolean));
  const knownAl = new Set(ranked.map((m) => m.id));
  const all = norm(cleaned || q).split(' ').filter(Boolean);
  const qWords = all.some((w) => !STOP.has(w)) ? all.filter((w) => !STOP.has(w)) : all;
  const seenTitle = new Set(ranked.flatMap((m) => [m.title.english, m.title.romaji].filter(Boolean).map((t) => norm(t!))));
  const extras: CatalogTitle[] = [];
  let exact = false;
  for (const t of [...mal.titles, ...mdx.titles, ...shiki.titles]) {
    if ((t.mal && knownMal.has(t.mal)) || (t.al && knownAl.has(t.al))) continue;
    if (!extraPasses(t)) continue;
    const n = norm(t.title);
    if (seenTitle.has(n)) continue;
    const score = Math.max(...[t.title, ...t.alt].map((x) => titleScore(qWords, x)));
    if (score < 0.55) continue;
    if (score >= 0.9) exact = true;
    seenTitle.add(n);
    // The same title from two catalogues (MyAnimeList and Shikimori share ids) is shown once.
    if (t.mal) knownMal.add(t.mal);
    extras.push(t);
  }
  // AniList doesn't have it (it guessed), another catalogue has exactly this title: no list of guesses above it.
  if (exact && !scored.some((x) => x.match >= 0.8)) ranked = [];
  return { media: ranked, extras: extras.slice(0, 16), pageInfo: { hasNextPage: first.main.pageInfo.hasNextPage } };
  }
}

/** Searches one source for what was typed; if nothing it answers fits, for its telling words, in any order. */
export async function searchSourceLoose(id: string, q: string): Promise<ExtSearchItem[]> {
  const all = norm(q).split(' ').filter(Boolean);
  const words = all.some((w) => !STOP.has(w)) ? all.filter((w) => !STOP.has(w)) : all;
  const fits = (l: ExtSearchItem[]) => l.filter((x) => titleScore(words, x.title) >= 0.6);
  const found = await searchSource(id, q);
  if (fits(found).length) return found;
  const more = await Promise.all(searchPieces(q).map((p) => searchSource(id, p).catch(() => [] as ExtSearchItem[])));
  const have = new Set(found.map((x) => x.id));
  return [...fits(more.flat()).filter((x) => !have.has(x.id) && !!have.add(x.id)), ...found];
}

/** A source's own results with the closest titles first; when some really fit, the unrelated ones are left out. */
export function rankByTitle<T extends { title: string }>(q: string, items: T[]): T[] {
  const all = norm(q).split(' ').filter(Boolean);
  const words = all.some((w) => !STOP.has(w)) ? all.filter((w) => !STOP.has(w)) : all;
  if (!words.length) return items;
  const scored = items.map((it, i) => ({ it, i, s: titleScore(words, it.title) })).sort((a, b) => b.s - a.s || a.i - b.i);
  return (scored[0]?.s >= 0.6 ? scored.filter((x) => x.s >= 0.35) : scored).map((x) => x.it);
}
