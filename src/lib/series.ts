// Everything a series has: its seasons, then its movies, OVAs and specials, then spin-offs.
import { gql, isManga, titleOf, visible, type Media } from './anilist';
import { seasonsOf } from './seasons';
import { getState, watchedUpTo, type MediaKind } from '../state';

export interface SeriesItem {
  id: number;
  kind: MediaKind;
  group: 'season' | 'extra' | 'spinoff';
  /** "Season 2", "Movie", "OVA"… */
  label: string;
  title: string;
  cover?: string;
  year?: number | null;
  /** Episodes or chapters that are out. Null = AniList doesn't know (a manga that still runs). */
  units: number | null;
  total?: number | null;
  minutes?: number | null;
  /** Watched or read this far. */
  progress: number;
}

type Edge = { relationType: string; node: Media };
type Row = Media & { relations?: { edges: Edge[] } };
const SLIM = `id type format episodes chapters duration status isAdult genres startDate { year } seasonYear
  title { romaji english native userPreferred } coverImage { extraLarge large }
  nextAiringEpisode { episode airingAt } mediaListEntry { id progress status score }`;
const SEASON = new Set(['TV', 'TV_SHORT', 'ONA']);
const EXTRA = new Set(['MOVIE', 'OVA', 'SPECIAL']);
const LABEL: Record<string, string> = { MOVIE: 'Movie', OVA: 'OVA', SPECIAL: 'Special', ONA: 'ONA', TV: 'TV', TV_SHORT: 'Short', MANGA: 'Manga', ONE_SHOT: 'One shot' };

const released = (m: Media): number | null => {
  if (isManga(m)) return m.chapters ?? null;
  if (m.nextAiringEpisode) return m.nextAiringEpisode.episode - 1;
  return m.status === 'NOT_YET_RELEASED' ? 0 : (m.episodes ?? null);
};
export function seriesItem(m: Media, group: SeriesItem['group'], label = LABEL[m.format ?? ''] ?? 'Title'): SeriesItem {
  const kind = isManga(m) ? 'manga' : 'anime';
  const s = getState();
  return {
    id: m.id,
    kind,
    group,
    label,
    title: titleOf(m),
    cover: m.coverImage.large ?? undefined,
    year: m.seasonYear ?? m.startDate?.year,
    units: released(m),
    total: isManga(m) ? m.chapters : m.episodes,
    minutes: m.duration,
    progress: Math.max(m.mediaListEntry?.progress ?? 0, kind === 'anime' ? watchedUpTo(s, m.id) : 0),
  };
}

const load = (ids: number[]) =>
  gql<{ Page: { media: Row[] } }>(
    `query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids) { ${SLIM} relations { edges { relationType(version: 2) node { ${SLIM} } } } } } }`,
    { ids },
    { priority: true },
  ).then((d) => d.Page.media);

/** The whole series `media` belongs to. Only itself when AniList links nothing to it. */
export async function seriesOf(media: Media): Promise<SeriesItem[]> {
  const manga = isManga(media);
  let seasons = manga ? [] : await seasonsOf(media.id);
  let rows: Row[] = [];
  if (!manga && !seasons.length) {
    // Opened from a movie or an OVA: its show is one link away.
    rows = await load([media.id]);
    const show = rows[0]?.relations?.edges.find((e) => ['PARENT', 'PREQUEL', 'SEQUEL'].includes(e.relationType) && !isManga(e.node) && SEASON.has(e.node.format ?? ''));
    if (show) seasons = await seasonsOf(show.node.id);
  }
  if (seasons.length) rows = [...rows, ...(await load(seasons.map((s) => s.id)))];
  else if (!rows.length) rows = await load([media.id]);

  const out = new Map<number, SeriesItem>();
  for (const s of seasons) {
    const m = rows.find((r) => r.id === s.id);
    if (m) out.set(m.id, seriesItem(m, 'season', s.label));
  }
  if (!out.has(media.id)) out.set(media.id, seriesItem(rows.find((r) => r.id === media.id) ?? media, manga ? 'season' : 'extra'));
  const extras: SeriesItem[] = [];
  for (const r of rows)
    for (const { relationType, node } of r.relations?.edges ?? []) {
      if (isManga(node) !== manga || out.has(node.id) || extras.some((x) => x.id === node.id) || !visible(node) || node.format === 'NOVEL' || node.format === 'MUSIC') continue;
      if (['CHARACTER', 'OTHER', 'ADAPTATION', 'SOURCE'].includes(relationType)) continue;
      const spin = relationType === 'SPIN_OFF' || relationType === 'ALTERNATIVE' || relationType === 'CONTAINS';
      extras.push(seriesItem(node, spin ? 'spinoff' : manga || EXTRA.has(node.format ?? '') || SEASON.has(node.format ?? '') ? 'extra' : 'spinoff'));
    }
  const byYear = (a: SeriesItem, b: SeriesItem) => (a.year ?? 9999) - (b.year ?? 9999) || a.id - b.id;
  return [...out.values(), ...extras.sort(byYear)].filter((x) => x.units !== 0 || x.id === media.id);
}
