// Everything a series has (seasons, films, OVAs, specials, spin-offs), in watch order, with what's out of each.
import { gql, isManga, titleOf, visible, type Media } from './anilist';
import { storyOf } from './seasons';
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

const SLIM = `id type format episodes chapters duration status isAdult genres startDate { year } seasonYear
  title { romaji english native userPreferred } coverImage { extraLarge large }
  nextAiringEpisode { episode airingAt } mediaListEntry { id progress status score }`;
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

/** Episodes out, your progress and covers for a list of entries (50 per request). */
async function load(ids: number[]): Promise<Media[]> {
  const pages: number[][] = [];
  for (let i = 0; i < ids.length; i += 50) pages.push(ids.slice(i, i + 50));
  const got = await Promise.all(
    pages.map((p) => gql<{ Page: { media: Media[] } }>(`query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids) { ${SLIM} } } }`, { ids: p }, { priority: true })),
  );
  return got.flatMap((d) => d.Page.media);
}

/** The whole series `media` belongs to, in watch order. Only itself when AniList links nothing to it. */
export async function seriesOf(media: Media): Promise<SeriesItem[]> {
  const story = await storyOf(media.id);
  const entries = story?.entries ?? [];
  if (!entries.length) return [seriesItem(media, 'season', isManga(media) ? 'Manga' : undefined)];
  const rows = new Map((await load(entries.map((e) => e.id))).map((m) => [m.id, m]));
  const out: SeriesItem[] = [];
  for (const e of entries) {
    const m = rows.get(e.id) ?? (e.id === media.id ? media : undefined);
    if (!m || (!visible(m) && m.id !== media.id)) continue;
    const alone = e.kind === 'season' && story!.seasons.length === 1;
    out.push(seriesItem(m, e.kind === 'season' ? 'season' : e.kind === 'spinoff' || e.kind === 'version' ? 'spinoff' : 'extra', alone ? (isManga(m) ? 'Manga' : undefined) : e.label));
  }
  return out.filter((x) => x.units !== 0 || x.id === media.id);
}
