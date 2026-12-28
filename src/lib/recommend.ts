// "Continue watching / reading" and "Recommended for you".
//
// Continue: your AniList "Watching/Reading" list merged with what you opened in Lumina (History),
// newest first, so a show you started without AniList still shows up.
//
// Recommended: built only from *your* activity, so it adapts per user and per device:
//   - seeds = titles in your History (recent ones count more) + your AniList list (scores count:
//     a 9/10 pulls harder than a 6/10, dropped titles push their genres down);
//   - candidates = AniList's community recommendations for the strongest seeds;
//   - each candidate is scored by how many of your seeds point at it (and how strongly), plus how well
//     its genres match your taste; anything you've already seen or listed is left out.
// Incognito activity never reaches History, so it never shapes this.
import { fetchLibrary, gql, isManga, mediaByIds, CARD_FIELDS, titleOf, visible, type LibraryEntry, type Media } from './anilist';
import { nextInStory, peekStory, storyOf } from './seasons';
import { getState, watchedUpTo, type HistoryItem, type MediaKind } from '../state';

export interface ContinueItem {
  media: Media;
  progress: number;
  at: number;
  /** You finished what comes before it: "Season 3", "Movie"… */
  next?: string;
}

const DAY = 86400_000;

function historyOf(kind: MediaKind): HistoryItem[] {
  return getState().history.filter((h) => h.kind === kind && h.mediaId > 0);
}

// Titles watched straight from a source (Sources tab) have no AniList id. Find it by name, once, so they
// count for recommendations too. Cached on the device: title → id (0 = not found).
const LINK_KEY = 'lumina.titleLinks.v2';
function linkCache(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(LINK_KEY) || '{}');
  } catch {
    return {};
  }
}
async function linkSourceTitles(kind: MediaKind): Promise<HistoryItem[]> {
  const src = getState().history.filter((h) => h.kind === kind && h.mediaId < 0 && h.title);
  if (!src.length) return [];
  const cache = linkCache();
  const norm = (t: string) => `${kind}:${t.trim().toLowerCase()}`;
  const todo = [...new Set(src.map((h) => h.title))].filter((t) => !(norm(t) in cache)).slice(0, 12);
  if (todo.length) {
    const type = kind === 'manga' ? 'MANGA' : 'ANIME';
    // As lists: with `Media(search: …)` one unknown title makes AniList answer "Not Found" for all of them.
    const q = `query { ${todo.map((t, i) => `t${i}: Page(perPage: 1) { media(search: ${JSON.stringify(t)}, type: ${type}) { id } }`).join(' ')} }`;
    const data = await gql<Record<string, { media: { id: number }[] }>>(q).catch(() => null);
    // No answer isn't "not found": asked again next time.
    if (data) todo.forEach((t, i) => (cache[norm(t)] = data[`t${i}`]?.media[0]?.id ?? 0));
    try {
      localStorage.setItem(LINK_KEY, JSON.stringify(cache));
    } catch {
      /* only a cache */
    }
  }
  return src.filter((h) => cache[norm(h.title)] > 0).map((h) => ({ ...h, mediaId: cache[norm(h.title)] }));
}

/** AniList's current list + local History, most recent first, without finished titles. */
// Titles for the row are kept on the device, so it shows at once (and offline) instead of after AniList answers.
const CONT_MEDIA = 'lumina.contMedia.v1';
function savedMedia(): Record<number, Media> {
  try {
    return JSON.parse(localStorage.getItem(CONT_MEDIA) ?? '{}');
  } catch {
    return {};
  }
}
function keepMedia(list: Media[]) {
  if (!list.length) return;
  const all = { ...savedMedia() };
  for (const m of list) {
    // The fields the card shows; descriptions and the rest are fetched when the title opens.
    const { id, idMal, title, coverImage, type, episodes, chapters, format, status, season, seasonYear, averageScore, genres, tags, isAdult, nextAiringEpisode, mediaListEntry } = m as any;
    all[id] = { id, idMal, title, coverImage, type, episodes, chapters, format, status, season, seasonYear, averageScore, genres, tags, isAdult, nextAiringEpisode, mediaListEntry } as Media;
  }
  // Too many: the ones the row doesn't use go. (Object keys that are numbers come in number order, not oldest first.)
  const ids = Object.keys(all);
  if (ids.length > 300) {
    const used = new Set([...list.map((m) => m.id), ...getState().history.slice(0, 80).map((h) => h.mediaId)]);
    const spare = ids.filter((k) => !used.has(Number(k)));
    for (const k of [...spare, ...ids.filter((k) => used.has(Number(k)))].slice(0, ids.length - 300)) delete all[Number(k)];
  }
  try {
    localStorage.setItem(CONT_MEDIA, JSON.stringify(all));
  } catch {
    /* storage full: it is only a cache */
  }
}
/** A card made from History alone (name and cover), for a title AniList hasn't been asked about yet. */
function stubMedia(h: HistoryItem): Media {
  return {
    id: h.mediaId,
    title: { romaji: h.title, english: h.title, userPreferred: h.title, native: null },
    coverImage: { large: h.cover ?? null, extraLarge: h.cover ?? null },
    type: h.kind === 'manga' ? 'MANGA' : 'ANIME',
    genres: [],
    isAdult: false,
  } as Media;
}

/**
 * The row straight away, from what this device already has (History, the AniList list loaded last, titles
 * saved last time). continueList then fills in anything missing from AniList.
 */
export function continueNow(kind: MediaKind, current: LibraryEntry[]): ContinueItem[] {
  return withNext(kind, mergeContinue(kind, current, savedMedia(), true), keptNext(kind));
}

export async function continueList(kind: MediaKind, current: LibraryEntry[]): Promise<ContinueItem[]> {
  const saved = savedMedia();
  const hist = historyOf(kind).slice(0, 40);
  const known = new Set(current.map((e) => e.media.id));
  // Only titles not seen before are fetched (once): the row no longer waits for AniList on every start.
  const missing = [...new Set(hist.filter((h) => !known.has(h.mediaId) && !saved[h.mediaId]).map((h) => h.mediaId))].slice(0, 30);
  const fetched = missing.length ? await mediaByIds({ ids: missing, kind, adult: 'all' }).catch(() => [] as Media[]) : [];
  keepMedia([...fetched, ...current.map((e) => e.media)]);
  const all = { ...saved };
  for (const m of fetched) all[m.id] = m;
  return withNext(kind, mergeContinue(kind, current, all, true), keptNext(kind));
}

// ── The next season ──
// When you finish a season, what follows it in the story takes its place in the row, whatever it's called.
interface NextUp {
  id: number;
  /** The entry you finished. */
  after: number;
  at: number;
  label: string;
}
const NEXT_KEY = (kind: MediaKind) => `lumina.next.v1.${kind}`;
function keptNext(kind: MediaKind): NextUp[] {
  try {
    return JSON.parse(localStorage.getItem(NEXT_KEY(kind)) ?? '[]');
  } catch {
    return [];
  }
}
function withNext(kind: MediaKind, list: ContinueItem[], next: NextUp[]): ContinueItem[] {
  if (!next.length) return list;
  const saved = savedMedia();
  const there = new Set([...list.map((c) => c.media.id), ...historyOf(kind).map((h) => h.mediaId)]);
  const more = next.flatMap((n) => {
    const media = saved[n.id];
    if (!media || there.has(n.id) || !visible(media)) return [];
    return [{ media, progress: 0, at: n.at, next: n.label }];
  });
  return [...list, ...more].sort((a, b) => b.at - a.at);
}

const NEXT_AGE = 180 * DAY;
/** Looks up what follows the titles you finished lately. Resolves true when the row changes. */
export async function findNext(kind: MediaKind): Promise<boolean> {
  const s = getState();
  const saved = savedMedia();
  const now = Date.now();
  const done = new Map<number, number>();
  const skip = new Set<number>();
  for (const h of historyOf(kind)) {
    const m = saved[h.mediaId];
    const total = m && (isManga(m) ? m.chapters : m.episodes);
    const at = kind === 'anime' ? Math.max(watchedUpTo(s, h.mediaId), finishedHere(h) ? Math.floor(h.number) : 0) : Math.floor(h.number);
    if (total && at >= total) done.set(h.mediaId, h.at);
    skip.add(h.mediaId);
  }
  if (s.auth)
    for (const e of await fetchLibrary(kind).catch(() => [] as LibraryEntry[])) {
      if (e.status === 'COMPLETED') done.set(e.media.id, Math.max(done.get(e.media.id) ?? 0, (e.updatedAt ?? 0) * 1000));
      if (e.status !== 'PLANNING') skip.add(e.media.id);
    }
  const recent = [...done].filter(([, at]) => now - at < NEXT_AGE).sort((a, b) => b[1] - a[1]).slice(0, 16);
  const out: NextUp[] = [];
  let asked = 0;
  for (const [id, at] of recent) {
    // A few new series per visit: the rest are known from before, or come next time.
    const story = peekStory(id) ?? (asked++ < 5 ? await storyOf(id).catch(() => null) : null);
    const next = story && nextInStory(story, id, (e) => s.settings.showAdult || !e.isAdult);
    if (next && !skip.has(next.id) && !out.some((x) => x.id === next.id)) out.push({ id: next.id, after: id, at, label: next.label });
  }
  const missing = out.filter((n) => !saved[n.id]).map((n) => n.id);
  if (missing.length) keepMedia(await mediaByIds({ ids: missing, kind, adult: 'all' }).catch(() => [] as Media[]));
  const text = JSON.stringify(out);
  if (text === JSON.stringify(keptNext(kind)) && !missing.length) return false;
  try {
    localStorage.setItem(NEXT_KEY(kind), text);
  } catch {
    /* only a cache */
  }
  return true;
}

/** The last episode/chapter of this History entry was seen to the end (from the saved position). */
function finishedHere(h: HistoryItem): boolean {
  if (h.kind === 'manga') return true;
  const w = getState().watch[`${h.mediaId}:${h.number}`];
  return !!w && w.d > 0 && w.t >= w.d - 60;
}

function mergeContinue(kind: MediaKind, current: LibraryEntry[], media: Record<number, Media>, stubs: boolean): ContinueItem[] {
  const out = new Map<number, ContinueItem>();
  for (const e of current) {
    // Every episode/chapter done but AniList still says "watching" (e.g. it couldn't be updated): it's finished,
    // so it doesn't belong here (opening it only played the last episode again).
    const total = isManga(e.media) ? e.media.chapters : e.media.episodes;
    if (total && e.progress >= total) continue;
    out.set(e.media.id, { media: e.media, progress: e.progress, at: (e.updatedAt ?? 0) * 1000 });
  }

  const hist = historyOf(kind).slice(0, 40);

  for (const h of hist) {
    const have = out.get(h.mediaId);
    if (have) {
      // Opened in Lumina more recently than AniList last changed: move it up, keep the higher progress.
      if (h.at > have.at) out.set(h.mediaId, { ...have, at: h.at, progress: Math.max(have.progress, Math.floor(h.number) - 1) });
      // Watched the final episode to the end here: finished, even if AniList hasn't heard yet.
      const total = isManga(have.media) ? have.media.chapters : have.media.episodes;
      if (total && Math.floor(h.number) >= total && finishedHere(h)) out.delete(h.mediaId);
      continue;
    }
    // A title AniList couldn't be asked about (offline, slow): shown from History's name and cover.
    const m = media[h.mediaId] ?? (stubs && h.title ? stubMedia(h) : undefined);
    if (!m) continue;
    const entry = m.mediaListEntry;
    if (entry && (entry.status === 'COMPLETED' || entry.status === 'DROPPED')) continue;
    const total = isManga(m) ? m.chapters : m.episodes;
    const done = Math.max(entry?.progress ?? 0, Math.floor(h.number));
    // You opened the last episode/chapter: treat it as finished.
    if (total && done >= total) continue;
    // Progress = finished units; the one you were on is still in progress.
    out.set(h.mediaId, { media: m, progress: Math.max(entry?.progress ?? 0, Math.floor(h.number) - 1), at: h.at });
  }
  return [...out.values()].filter((c) => visible(c.media)).sort((a, b) => b.at - a.at);
}

interface Seed {
  id: number;
  weight: number;
  title: string;
}

export interface Recommendations {
  media: Media[];
  /** Titles the list is mostly based on, for the "Because you watched …" line. */
  because: string[];
  /** Your favourite genres, each with well-liked titles in it you haven't seen. */
  genres?: { genre: string; media: Media[] }[];
}

const CACHE_KEY = (kind: MediaKind) => `lumina.recs.v2.${kind}.${getState().auth?.user.id ?? 'local'}.${getState().settings.showAdult ? 1 : 0}`;
const REC_TTL = 6 * 3600_000;

export function peekRecommendations(kind: MediaKind): Recommendations | null {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY(kind)) ?? 'null');
    return c?.recs ?? null;
  } catch {
    return null;
  }
}

/** Collects seeds from History and the AniList list. */
async function seedsFor(kind: MediaKind): Promise<{ seeds: Seed[]; seen: Set<number>; dropped: Set<number> }> {
  const now = Date.now();
  const weights = new Map<number, Seed>();
  const seen = new Set<number>();
  const dropped = new Set<number>();
  const add = (id: number, w: number, title: string) => {
    const cur = weights.get(id);
    weights.set(id, { id, title: cur?.title || title, weight: (cur?.weight ?? 0) + w });
  };

  const linked = await linkSourceTitles(kind).catch(() => [] as HistoryItem[]);
  for (const h of [...historyOf(kind), ...linked]) {
    seen.add(h.mediaId);
    // Recent activity matters most; how far you got adds a little.
    const recency = 1 / (1 + (now - h.at) / (7 * DAY));
    add(h.mediaId, 1.2 * recency + Math.min(0.6, h.number / 40), h.title);
  }

  // Lists kept on this device (when not using AniList).
  for (const e of Object.values(getState().localLibrary)) {
    if (e.kind !== kind || e.mediaId <= 0) continue;
    seen.add(e.mediaId);
    const w = e.list === 'DROPPED' ? 0 : e.list === 'COMPLETED' || e.list === 'REPEATING' ? 1 : e.list === 'CURRENT' ? 1 : e.list === 'PAUSED' ? 0.3 : 0.4;
    if (e.list === 'DROPPED') dropped.add(e.mediaId);
    if (w > 0) add(e.mediaId, w * (0.4 + 0.6 / (1 + (now - e.addedAt) / (60 * DAY))), e.title);
  }

  if (getState().auth) {
    const lib = await fetchLibrary(kind).catch(() => [] as LibraryEntry[]);
    for (const e of lib) {
      seen.add(e.media.id);
      const age = e.updatedAt ? (now - e.updatedAt * 1000) / DAY : 365;
      const recency = 0.4 + 0.6 / (1 + age / 60);
      const score = e.score || 0;
      let w = 0;
      switch (e.status) {
        case 'COMPLETED':
        case 'REPEATING':
          w = score ? (score - 5) / 2.5 : 0.8;
          break;
        case 'CURRENT':
          w = score ? Math.max(0.6, (score - 5) / 2.5) : 1;
          break;
        case 'PAUSED':
          w = 0.3;
          break;
        case 'PLANNING':
          w = 0.25;
          break;
        case 'DROPPED':
          dropped.add(e.media.id);
          w = 0;
      }
      if (w > 0) add(e.media.id, w * recency, titleOf(e.media));
    }
  }
  const seeds = [...weights.values()].sort((a, b) => b.weight - a.weight).slice(0, 10);
  return { seeds, seen, dropped };
}

/** Builds (or returns the cached) personal recommendations for a kind. */
export async function recommendFor(kind: MediaKind, fresh = false): Promise<Recommendations> {
  const { seeds, seen, dropped } = await seedsFor(kind);
  if (!seeds.length) return { media: [], because: [] };

  // Same seeds as last time and still fresh: reuse.
  const sig = seeds.map((s) => s.id).join(',');
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY(kind)) ?? 'null');
    if (!fresh && c && c.sig === sig && Date.now() - c.at < REC_TTL) return c.recs;
  } catch {
    /* rebuild */
  }

  const ids = [...seeds.map((s) => s.id), ...[...dropped].slice(0, 5)];
  // As one list: a title AniList has taken out since would fail the whole question otherwise.
  const q = `query ($ids: [Int]) { Page(perPage: 25) { media(id_in: $ids) { id genres recommendations(perPage: 14, sort: RATING_DESC) { nodes { rating mediaRecommendation { ${CARD_FIELDS} } } } } } }`;
  type R = { id: number; genres: string[]; recommendations: { nodes: { rating: number; mediaRecommendation: Media | null }[] } };
  const data = new Map((await gql<{ Page: { media: R[] } }>(q, { ids })).Page.media.map((r) => [r.id, r]));

  // Taste profile: genres of what you liked, minus genres of what you dropped.
  const genreW = new Map<string, number>();
  const seedW = new Map(seeds.map((s) => [s.id, s.weight]));
  ids.forEach((id) => {
    const r = data.get(id);
    if (!r) return;
    const w = dropped.has(id) && !seedW.has(id) ? -0.6 : seedW.get(id) ?? 0;
    for (const g of r.genres ?? []) genreW.set(g, (genreW.get(g) ?? 0) + w);
  });
  const maxG = Math.max(1, ...[...genreW.values()].map(Math.abs));

  const scored = new Map<number, { m: Media; score: number; from: Set<string> }>();
  ids.forEach((id) => {
    const r = data.get(id);
    const w = seedW.get(id);
    if (!r || !w) return; // dropped titles only shape the genre profile
    const seedTitle = seeds.find((s) => s.id === id)?.title ?? '';
    for (const n of r.recommendations?.nodes ?? []) {
      const m = n.mediaRecommendation;
      if (!m || seen.has(m.id) || m.mediaListEntry || !visible(m)) continue;
      if (isManga(m) !== (kind === 'manga')) continue;
      const vote = w * Math.log2(2 + Math.max(0, n.rating ?? 0));
      const cur = scored.get(m.id) ?? { m, score: 0, from: new Set<string>() };
      cur.score += vote;
      cur.from.add(seedTitle);
      scored.set(m.id, cur);
    }
  });
  for (const c of scored.values()) {
    const g = c.m.genres.reduce((acc, x) => acc + (genreW.get(x) ?? 0), 0) / maxG;
    const quality = ((c.m.averageScore ?? 60) - 60) / 40; // about -1 … +1
    // Recommended by several of your titles counts for a lot.
    c.score = c.score * (1 + 0.35 * (c.from.size - 1)) + 0.8 * g + 0.6 * quality;
  }
  const ranked = [...scored.values()].sort((a, b) => b.score - a.score).slice(0, 24);
  const because = seeds.slice(0, 3).map((s) => s.title).filter(Boolean);

  // Your top genres (by taste weight), each a row of well-liked titles in it you haven't seen yet.
  const topGenres = [...genreW.entries()].filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([g]) => g);
  let genres: Recommendations['genres'] = [];
  if (topGenres.length) {
    const type = kind === 'manga' ? 'MANGA' : 'ANIME';
    const gq = `query ($isAdult: Boolean) { ${topGenres
      .map((g, i) => `g${i}: Page(perPage: 30) { media(type: ${type}, genre: ${JSON.stringify(g)}, sort: [SCORE_DESC, POPULARITY_DESC], popularity_greater: 8000, isAdult: $isAdult) { ${CARD_FIELDS} } }`)
      .join(' ')} }`;
    const gd = await gql<Record<string, { media: Media[] }>>(gq, { isAdult: getState().settings.showAdult ? null : false }).catch(() => ({}) as Record<string, { media: Media[] }>);
    const used = new Set(ranked.map((c) => c.m.id));
    genres = topGenres
      .map((genre, i) => ({
        genre,
        media: (gd[`g${i}`]?.media ?? []).filter((m) => !seen.has(m.id) && !m.mediaListEntry && !used.has(m.id) && visible(m)).slice(0, 20),
      }))
      .filter((r) => r.media.length >= 4);
    for (const r of genres) for (const m of r.media.slice(0, 6)) used.add(m.id); // fewer repeats across rows
  }
  const recs: Recommendations = { media: ranked.map((c) => c.m), because, genres };
  try {
    localStorage.setItem(CACHE_KEY(kind), JSON.stringify({ at: Date.now(), sig, recs }));
  } catch {
    /* storage full */
  }
  return recs;
}
