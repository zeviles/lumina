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
import { fetchLibrary, gql, isManga, mediaByIds, MEDIA_FIELDS, titleOf, visible, type LibraryEntry, type Media } from './anilist';
import { getState, type HistoryItem, type MediaKind } from '../state';

export interface ContinueItem {
  media: Media;
  progress: number;
  at: number;
}

const DAY = 86400_000;

function historyOf(kind: MediaKind): HistoryItem[] {
  return getState().history.filter((h) => h.kind === kind && h.mediaId > 0);
}

/** AniList's current list + local History, most recent first, without finished titles. */
export async function continueList(kind: MediaKind, current: LibraryEntry[]): Promise<ContinueItem[]> {
  const out = new Map<number, ContinueItem>();
  for (const e of current) out.set(e.media.id, { media: e.media, progress: e.progress, at: (e.updatedAt ?? 0) * 1000 });

  const hist = historyOf(kind).slice(0, 40);
  const missing = hist.filter((h) => !out.has(h.mediaId)).map((h) => h.mediaId).slice(0, 30);
  const fetched = missing.length ? await mediaByIds({ ids: missing, kind, adult: 'all' }).catch(() => [] as Media[]) : [];
  const byId = new Map(fetched.map((m) => [m.id, m]));

  for (const h of hist) {
    const have = out.get(h.mediaId);
    if (have) {
      // Opened in Lumina more recently than AniList last changed: move it up, keep the higher progress.
      if (h.at > have.at) out.set(h.mediaId, { ...have, at: h.at, progress: Math.max(have.progress, Math.floor(h.number) - 1) });
      continue;
    }
    const m = byId.get(h.mediaId);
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
}

const CACHE_KEY = (kind: MediaKind) => `lumina.recs.v1.${kind}.${getState().auth?.user.id ?? 'local'}.${getState().settings.showAdult ? 1 : 0}`;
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

  for (const h of historyOf(kind)) {
    seen.add(h.mediaId);
    // Recent activity matters most; how far you got adds a little.
    const recency = 1 / (1 + (now - h.at) / (7 * DAY));
    add(h.mediaId, 1.2 * recency + Math.min(0.6, h.number / 40), h.title);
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
  const q = `query { ${ids
    .map(
      (id, i) =>
        `s${i}: Media(id: ${id}) { id genres recommendations(perPage: 14, sort: RATING_DESC) { nodes { rating mediaRecommendation { ${MEDIA_FIELDS} } } } }`,
    )
    .join('\n')} }`;
  type R = { id: number; genres: string[]; recommendations: { nodes: { rating: number; mediaRecommendation: Media | null }[] } } | null;
  const data = await gql<Record<string, R>>(q);

  // Taste profile: genres of what you liked, minus genres of what you dropped.
  const genreW = new Map<string, number>();
  const seedW = new Map(seeds.map((s) => [s.id, s.weight]));
  ids.forEach((id, i) => {
    const r = data[`s${i}`];
    if (!r) return;
    const w = dropped.has(id) && !seedW.has(id) ? -0.6 : seedW.get(id) ?? 0;
    for (const g of r.genres ?? []) genreW.set(g, (genreW.get(g) ?? 0) + w);
  });
  const maxG = Math.max(1, ...[...genreW.values()].map(Math.abs));

  const scored = new Map<number, { m: Media; score: number; from: Set<string> }>();
  ids.forEach((id, i) => {
    const r = data[`s${i}`];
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
  const recs: Recommendations = { media: ranked.map((c) => c.m), because };
  try {
    localStorage.setItem(CACHE_KEY(kind), JSON.stringify({ at: Date.now(), sig, recs }));
  } catch {
    /* storage full */
  }
  return recs;
}
