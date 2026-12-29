// Home's rows: which ones show, in what order, folded or not, and which titles they pick this time.
import { CARD_FIELDS, GENRES, adultFilter, gql, kindToType, visible, type Media } from './anilist';
import type { Recommendations } from './recommend';
import { getState, updateSettings, type MediaKind } from '../state';

export interface HomeRowPrefs {
  /** Row ids in your order; ones not named follow in Lumina's. */
  order?: string[];
  off?: string[];
  folded?: string[];
  /** Genre rows you added. */
  genres?: string[];
}
export const ROW_NAMES: Record<string, string> = {
  continue: 'Continue watching / reading',
  foryou: 'Recommended for you',
  trending: 'Trending now',
  genre1: 'Your favourite genre',
  season: 'Popular this season / Publishing now',
  gems: 'Hidden gems',
  genre2: 'More of your genres',
  upcoming: 'Coming soon (anime)',
  popular: 'All-time popular',
  movies: 'Movies (anime)',
  top: 'Top rated',
};
export const genreRow = (g: string) => `g:${g}`;
export const rowName = (id: string) => (id.startsWith('g:') ? id.slice(2) : (ROW_NAMES[id] ?? id));
export const ROW_GENRES = GENRES;

export function rowOrder(p: HomeRowPrefs = {}): string[] {
  const all = [...Object.keys(ROW_NAMES), ...(p.genres ?? []).map(genreRow)];
  const mine = (p.order ?? []).filter((id) => all.includes(id));
  if (!mine.length) return all;
  // One your order doesn't know yet goes after the row it normally follows.
  const out = [...mine];
  all.forEach((id, i) => {
    if (out.includes(id)) return;
    const before = all.slice(0, i).reverse().find((x) => out.includes(x));
    out.splice(before ? out.indexOf(before) + 1 : 0, 0, id);
  });
  return out;
}
export function setRows(patch: Partial<HomeRowPrefs>) {
  updateSettings({ homeRows: { ...getState().settings.homeRows, ...patch } });
}
const flip = (list: string[] = [], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
export const toggleFold = (id: string) => setRows({ folded: flip(getState().settings.homeRows?.folded, id) });
export const toggleRow = (id: string) => setRows({ off: flip(getState().settings.homeRows?.off, id) });
export const toggleGenre = (g: string) => {
  const p = getState().settings.homeRows;
  setRows({ genres: flip(p?.genres, g), off: (p?.off ?? []).filter((x) => x !== genreRow(g)) });
};
export function moveRow(id: string, dir: -1 | 1) {
  const list = rowOrder(getState().settings.homeRows);
  const i = list.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  setRows({ order: list });
}

// ───────────── Which titles ─────────────
/** 0 – 1, the same for a title during one turn. */
function chance(id: number, turn: number): number {
  let h = Math.imul(id ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(turn + 1, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 2 ** 32;
}

/** How much you like each genre, 0 – 1, from what is recommended to you. */
export function tasteOf(recs: Recommendations | null): Map<string, number> {
  const w = new Map<string, number>();
  for (const m of recs?.media ?? []) for (const g of m.genres) w.set(g, (w.get(g) ?? 0) + 1);
  (recs?.genres ?? []).forEach((g, i) => w.set(g.genre, (w.get(g.genre) ?? 0) + 12 - i * 3));
  const max = Math.max(1, ...w.values());
  return new Map([...w].map(([g, n]) => [g, n / max]));
}

export interface PickOptions {
  turn: number;
  taste: Map<string, number>;
  /** Already in a row above. */
  used: Set<number>;
  /** You know these: finished, saved or watched. */
  known: Set<number>;
  max?: number;
}
/** The row for now: near your taste first, a bit different every turn, and not what you know or just saw above. */
export function pickRow(list: Media[], { turn, taste, used, known, max = 20 }: PickOptions): Media[] {
  const fine = list.filter(visible);
  const fresh = fine.filter((m) => !used.has(m.id) && !known.has(m.id) && !m.mediaListEntry);
  const from = fresh.length >= 6 ? fresh : fine;
  const out = from
    .map((m, i) => {
      const like = m.genres.length ? m.genres.reduce((a, g) => a + (taste.get(g) ?? 0), 0) / m.genres.length : 0;
      return { m, s: 0.7 * like + 0.8 * chance(m.id, turn) - 0.5 * (i / Math.max(1, from.length)) };
    })
    .sort((a, b) => b.s - a.s)
    .slice(0, max)
    .map((x) => x.m);
  for (const m of out) used.add(m.id);
  return out;
}

/** Titles you have been through or saved, on this device. */
export function knownTitles(kind: MediaKind): Set<number> {
  const s = getState();
  return new Set([...s.history.filter((h) => h.kind === kind).map((h) => h.mediaId), ...Object.values(s.localLibrary).filter((e) => e.kind === kind).map((e) => e.mediaId)]);
}

/** Well-liked titles in the genres you added. */
export async function genreRows(kind: MediaKind, genres: string[], turn: number): Promise<Record<string, Media[]>> {
  if (!genres.length) return {};
  const q = `query ($isAdult: Boolean, $page: Int) { ${genres
    .map((g, i) => `g${i}: Page(page: $page, perPage: 30) { media(type: ${kindToType(kind)}, genre: ${JSON.stringify(g)}, sort: POPULARITY_DESC, averageScore_greater: 65, isAdult: $isAdult) { ${CARD_FIELDS} } }`)
    .join(' ')} }`;
  const d = await gql<Record<string, { media: Media[] }>>(q, { isAdult: adultFilter('safe'), page: 1 + (turn % 3) });
  return Object.fromEntries(genres.map((g, i) => [g, d[`g${i}`]?.media ?? []]));
}
