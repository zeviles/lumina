// Per-episode titles, thumbnails and summaries for a show, for sources that only give "Episode 1".
// Three sources, merged:
//   - ani.zip (TheTVDB data by AniList id): titles + screenshots, filled in within days of an episode airing,
//     so brand-new seasons get titles too.
//   - Kitsu (by MyAnimeList id): fills any gaps.
//   - AniList streamingEpisodes: official titles/thumbnails for licensed shows, wins when present.
// Cached per show. A show that's still airing (or is missing titles for episodes the source already has)
// is re-checked after 30 minutes, so new episodes get their title and thumbnail on their own.
import { gql } from './anilist';
import { idbGet, idbSet } from './idb';

export interface EpisodeMeta {
  title?: string;
  thumbnail?: string;
  summary?: string;
}
export type EpisodeMetaMap = Record<number, EpisodeMeta>;

interface CacheEntry {
  at: number;
  map: EpisodeMetaMap;
}

const TTL = 24 * 3600_000;
const SHORT_TTL = 30 * 60_000;
const KEY = (mediaId: number) => `epmeta:${mediaId}`;
/** The shows looked at since Lumina started. */
const memory = new Map<number, CacheEntry>();
// Until 1.0.20 this was in localStorage, never cleaned up: long shows filled it (5 MB), and nothing else could be kept.
try {
  for (const k of Object.keys(localStorage)) if (k.startsWith('lumina.epmeta2.')) localStorage.removeItem(k);
} catch {
  /* nothing to clean */
}
const inflight = new Map<number, Promise<EpisodeMetaMap>>();

async function readCache(mediaId: number): Promise<CacheEntry | null> {
  const known = memory.get(mediaId);
  if (known) return known;
  const v = await idbGet<CacheEntry>(KEY(mediaId));
  if (v?.map) note(mediaId, v);
  return v?.map ? v : null;
}
function note(mediaId: number, v: CacheEntry) {
  memory.set(mediaId, v);
  if (memory.size > 40) memory.delete(memory.keys().next().value!);
}

/** Whatever is known without waiting (may be stale), for an instant first paint. */
export function peekEpisodeMeta(mediaId: number): EpisodeMetaMap {
  return memory.get(mediaId)?.map ?? {};
}

/** True when every episode up to `upTo` has a real title and a thumbnail. */
function complete(map: EpisodeMetaMap, upTo: number) {
  for (let n = 1; n <= upTo; n++) if (!map[n]?.title || !map[n]?.thumbnail) return false;
  return true;
}

/**
 * Episode metadata for a show.
 * @param upTo the highest episode number the source has; if any of them is missing a title or thumbnail,
 *   the cache is refreshed sooner, so a newly released episode fills in automatically.
 */
export async function episodeMeta(mediaId: number, malId?: number | null, upTo = 0): Promise<EpisodeMetaMap> {
  const hit = await readCache(mediaId);
  if (hit) {
    const age = Date.now() - hit.at;
    const ttl = upTo && !complete(hit.map, upTo) ? SHORT_TTL : TTL;
    if (age < ttl) return hit.map;
  }
  if (!inflight.has(mediaId)) {
    const p = load(mediaId, malId)
      .then((map) => {
        // Keep anything we knew before that the new answer lacks (a source can be down for a moment).
        const merged = mergeInto(hit?.map ?? {}, map);
        const entry = { at: Date.now(), map: merged };
        note(mediaId, entry);
        void idbSet(KEY(mediaId), entry);
        return merged;
      })
      .finally(() => inflight.delete(mediaId));
    inflight.set(mediaId, p);
  }
  return inflight.get(mediaId)!;
}

function mergeInto(base: EpisodeMetaMap, over: EpisodeMetaMap): EpisodeMetaMap {
  const out: EpisodeMetaMap = { ...base };
  for (const [n, m] of Object.entries(over)) {
    const k = Number(n);
    out[k] = { ...out[k], ...Object.fromEntries(Object.entries(m).filter(([, v]) => v)) };
  }
  return out;
}

const soft = <T,>(p: Promise<T>, fallback: T, ms = 9000) =>
  Promise.race([p.catch(() => fallback), new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

async function load(mediaId: number, malId?: number | null): Promise<EpisodeMetaMap> {
  const empty = {} as EpisodeMetaMap;
  const [aniZip, kitsu, anilist] = await Promise.all([
    soft(fromAniZip(mediaId), empty),
    malId ? soft(fromKitsu(malId), empty, 12000) : Promise.resolve(empty),
    soft(fromAniList(mediaId), empty),
  ]);
  // Lowest priority first: Kitsu, then ani.zip, then AniList's official listing.
  return mergeInto(mergeInto(kitsu, aniZip), anilist);
}

export type EpisodeMarks = Record<number, 'filler' | 'recap'>;
const marking = new Map<number, Promise<EpisodeMarks>>();
/**
 * Which episodes are filler or a recap, from Jikan (MyAnimeList's episode list). Asked on its own: Jikan is often slow
 * or away, and titles and pictures must not wait for it. Kept for a week; a failed answer isn't kept.
 */
export function episodeMarks(malId: number): Promise<EpisodeMarks> {
  let p = marking.get(malId);
  if (!p) {
    p = (async () => {
      const key = `epmarks:${malId}`;
      const hit = await idbGet<{ at: number; marks: EpisodeMarks }>(key);
      if (hit && Date.now() - hit.at < 7 * TTL) return hit.marks;
      try {
        const marks = await fromJikan(malId);
        void idbSet(key, { at: Date.now(), marks });
        return marks;
      } catch {
        marking.delete(malId);
        return hit?.marks ?? {};
      }
    })();
    marking.set(malId, p);
  }
  return p;
}

async function fromJikan(malId: number): Promise<EpisodeMarks> {
  const out: EpisodeMarks = {};
  // 100 episodes a page.
  for (let page = 1; page <= 15; page++) {
    const r = await fetch(`https://api.jikan.moe/v4/anime/${malId}/episodes?page=${page}`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`Jikan HTTP ${r.status}`);
    const j = await r.json();
    for (const e of j.data ?? []) if (e.filler || e.recap) out[Number(e.mal_id)] = e.filler ? 'filler' : 'recap';
    if (!j.pagination?.has_next_page) break;
    // It allows three questions a second.
    await new Promise((done) => setTimeout(done, 400));
  }
  return out;
}

async function fromAniZip(mediaId: number): Promise<EpisodeMetaMap> {
  const r = await fetch(`https://api.ani.zip/mappings?anilist_id=${mediaId}`);
  if (!r.ok) throw new Error(`ani.zip HTTP ${r.status}`);
  const j = await r.json();
  const out: EpisodeMetaMap = {};
  for (const [k, e] of Object.entries<any>(j.episodes ?? {})) {
    // Keys are "1", "2", … for regular episodes; specials are "S1" etc. and are skipped.
    if (!/^\d+$/.test(k)) continue;
    const t = e.title ?? {};
    out[Number(k)] = {
      title: t.en || t['x-jat'] || t.ja || undefined,
      thumbnail: e.image || undefined,
      summary: e.overview || e.summary || undefined,
    };
  }
  return out;
}

async function fromAniList(mediaId: number): Promise<EpisodeMetaMap> {
  const data = await gql<{ Media: { streamingEpisodes?: { title?: string; thumbnail?: string }[] } }>(
    'query ($id: Int) { Media(id: $id) { streamingEpisodes { title thumbnail } } }',
    { id: mediaId },
  );
  const out: EpisodeMetaMap = {};
  for (const e of data.Media?.streamingEpisodes ?? []) {
    // "Episode 12 - The Title" (some lists use "Ep. 12" or "S2 Episode 12").
    const m = /(?:episode|ep\.?)\s*(\d+(?:\.\d+)?)\s*(?:[-–:]\s*(.*))?$/i.exec(e.title ?? '');
    if (!m) continue;
    const n = Number(m[1]);
    if (out[n]) continue; // first listing wins (others are usually dubs)
    out[n] = { title: m[2]?.trim() || undefined, thumbnail: e.thumbnail || undefined };
  }
  return out;
}

const KITSU = 'https://kitsu.app/api/edge';

async function kitsuJson(url: string) {
  const r = await fetch(url, { headers: { Accept: 'application/vnd.api+json' } });
  if (!r.ok) throw new Error(`Kitsu HTTP ${r.status}`);
  return r.json();
}

async function fromKitsu(malId: number): Promise<EpisodeMetaMap> {
  const map = await kitsuJson(
    `${KITSU}/mappings?filter[externalSite]=myanimelist/anime&filter[externalId]=${malId}&include=item`,
  );
  const animeId = map.included?.find((i: any) => i.type === 'anime')?.id;
  if (!animeId) return {};
  const first = await kitsuJson(`${KITSU}/anime/${animeId}/episodes?page[limit]=20&page[offset]=0&sort=number`);
  const count = Math.min(Number(first.meta?.count ?? 0), 2000);
  const pages = [first];
  const offsets: number[] = [];
  for (let o = 20; o < count; o += 20) offsets.push(o);
  // A few pages at a time, to stay polite to Kitsu.
  for (let i = 0; i < offsets.length; i += 6) {
    const batch = await Promise.all(
      offsets
        .slice(i, i + 6)
        .map((o) => kitsuJson(`${KITSU}/anime/${animeId}/episodes?page[limit]=20&page[offset]=${o}&sort=number`).catch(() => null)),
    );
    pages.push(...batch.filter(Boolean));
  }
  const out: EpisodeMetaMap = {};
  for (const p of pages) {
    for (const e of p.data ?? []) {
      const a = e.attributes ?? {};
      if (a.number == null) continue;
      out[Number(a.number)] = {
        title: a.canonicalTitle || a.titles?.en_us || a.titles?.en || undefined,
        thumbnail: a.thumbnail?.original || undefined,
        summary: a.synopsis || a.description || undefined,
      };
    }
  }
  return out;
}

/** True for placeholder titles like "Episode 3" or "Ep. 3" that are worth replacing. */
export const isGenericEpisodeTitle = (t: string | undefined, n: number) =>
  !t || new RegExp(`^(episode|ep\\.?)\\s*0*${n}(\\.0)?\\s*$`, 'i').test(t.trim());

/** "1. The Beginning" — or "1. Episode 1" when nobody has a title for it yet. A leading "Episode 1 -" is dropped. */
export function episodeLabel(t: string | undefined, n: number): string {
  if (isGenericEpisodeTitle(t, n)) return `${n}. Episode ${n}`;
  const clean = t!.trim().replace(new RegExp(`^(episode|ep\\.?)\\s*0*${n}(\\.0)?\\s*([:\\-–—|.]\\s*)?`, 'i'), '').trim();
  return clean ? `${n}. ${clean}` : `${n}. Episode ${n}`;
}
