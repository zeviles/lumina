// A small local index of new, airing and upcoming titles, refreshed from AniList every few hours.
//
// Brand-new and announced shows are where search struggles most: Kitsu often hasn't mapped them yet,
// they have little popularity to rank by, and fans use abbreviations nobody has written down. The index
// gives the smart search a fresh list to match against (with abbreviations worked out from the titles
// themselves), so a show that came out this week is found without any app update.
import { gql } from './anilist';

export interface IndexedTitle {
  id: number;
  idMal?: number | null;
  kind: 'anime' | 'manga';
  /** English, romaji, native and alternative titles. */
  titles: string[];
  /** Abbreviations worked out from the titles ("Kaiju No. 8" → "kn8", "Jujutsu Kaisen" → "jk"). */
  abbr: string[];
  status: string;
  popularity: number;
  isAdult: boolean;
  /** yyyymmdd of the start date, 0 if unknown. */
  start: number;
}

const KEY = 'lumina.titleIndex.v1';
const MAX_AGE = 90 * 60_000;

let memo: { at: number; items: IndexedTitle[] } | null = null;

function load(): { at: number; items: IndexedTitle[] } {
  if (memo) return memo;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) memo = JSON.parse(raw);
  } catch {
    /* corrupt or unavailable: start empty */
  }
  return (memo ??= { at: 0, items: [] });
}

/** The indexed titles (possibly empty before the first refresh). */
export function titleIndex(): IndexedTitle[] {
  return load().items;
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'in', 'on', 'no', 'wa', 'ga', 'wo', 'ni', 'de', 'x', 'season', 'part']);
const flat = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’`.]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Abbreviations fans tend to use: initials of every word, and of the meaningful words, numbers kept. */
export function abbreviations(title: string): string[] {
  const words = flat(title).split(' ').filter(Boolean);
  if (words.length < 2) return [];
  const init = (ws: string[]) => ws.map((w) => (/^\d+$/.test(w) ? w : w[0])).join('');
  const out = new Set([init(words), init(words.filter((w) => !STOP.has(w)))]);
  return [...out].filter((a) => a.length >= 2 && a.length <= 8);
}

const FIELDS = 'id idMal isAdult status popularity startDate { year month day } title { english romaji native } synonyms';

function toEntry(m: any, kind: 'anime' | 'manga'): IndexedTitle {
  const titles = [m.title?.english, m.title?.romaji, m.title?.native, ...(m.synonyms ?? [])].filter(Boolean).map(String);
  const latin = titles.filter((t) => /[a-z]/i.test(t));
  const d = m.startDate ?? {};
  return {
    id: m.id,
    idMal: m.idMal,
    kind,
    titles,
    abbr: [...new Set(latin.slice(0, 4).flatMap(abbreviations))],
    status: String(m.status ?? ''),
    popularity: Number(m.popularity ?? 0),
    isAdult: !!m.isAdult,
    start: (d.year ?? 0) * 10000 + (d.month ?? 0) * 100 + (d.day ?? 0),
  };
}

async function fetchKind(kind: 'anime' | 'manga'): Promise<IndexedTitle[]> {
  const type = kind === 'manga' ? 'MANGA' : 'ANIME';
  const q = `query {
    fresh: Page(perPage: 50) { media(type: ${type}, status: RELEASING, sort: START_DATE_DESC) { ${FIELDS} } }
    added: Page(perPage: 50) { media(type: ${type}, sort: ID_DESC) { ${FIELDS} } }
    hot: Page(perPage: 50) { media(type: ${type}, status: RELEASING, sort: TRENDING_DESC) { ${FIELDS} } }
    soon: Page(perPage: 50) { media(type: ${type}, status: NOT_YET_RELEASED, sort: POPULARITY_DESC) { ${FIELDS} } }
    soon2: Page(page: 2, perPage: 50) { media(type: ${type}, status: NOT_YET_RELEASED, sort: POPULARITY_DESC) { ${FIELDS} } }
    announced: Page(perPage: 50) { media(type: ${type}, status: NOT_YET_RELEASED, sort: ID_DESC) { ${FIELDS} } }
    added2: Page(page: 2, perPage: 50) { media(type: ${type}, sort: ID_DESC) { ${FIELDS} } }
    done: Page(perPage: 30) { media(type: ${type}, status: FINISHED, sort: [END_DATE_DESC, POPULARITY_DESC]) { ${FIELDS} } }
  }`;
  const d = await gql<Record<string, { media: any[] }>>(q, {}, { useCache: false });
  return Object.values(d).flatMap((p) => p.media.map((m) => toEntry(m, kind)));
}

let running: Promise<boolean> | null = null;

/**
 * Refreshes the index if it is older than a few hours (or always with force). Returns whether it
 * changed. Safe to call often: one refresh runs at a time, and failures keep the old index.
 */
export function refreshTitleIndex(force = false): Promise<boolean> {
  if (!force && Date.now() - load().at < MAX_AGE) return Promise.resolve(false);
  running ??= (async () => {
    try {
      const lists = await Promise.all([fetchKind('anime'), fetchKind('manga')]);
      const byId = new Map<string, IndexedTitle>();
      for (const e of lists.flat()) byId.set(`${e.kind}:${e.id}`, e);
      const items = [...byId.values()];
      if (!items.length) return false;
      memo = { at: Date.now(), items };
      try {
        localStorage.setItem(KEY, JSON.stringify(memo));
      } catch {
        /* storage full: keep it in memory only */
      }
      return true;
    } catch {
      return false;
    } finally {
      running = null;
    }
  })();
  return running;
}
