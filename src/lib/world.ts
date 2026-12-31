// Everything around one story, for "More of this story" on a title's page and for the end scene: its other seasons or
// parts, the anime, the comic, the novels, spin-offs and crossovers. Nothing is asked for here: it comes from the series
// record (seasons.ts) and what the title's own page already loaded.
import { isManga, peekMedia, titleOf, visible, type Media } from './anilist';
import { comicName, looseTie, type Kin, type StoryEntry } from './story';
import type { Story } from './seasons';

export type WorldGroup = 'story' | 'anime' | 'comic' | 'novel' | 'side' | 'cross';
export interface WorldItem {
  media: Media;
  /** "Season 2", "Manga", "Light novel", "Spin-off"… */
  label: string;
  group: WorldGroup;
}
export const WORLD_NAMES: Record<WorldGroup, string> = { story: 'The story', anime: 'Anime', comic: 'Manga', novel: 'Novels', side: 'Side stories', cross: 'Crossovers' };

const FILMS: Record<string, string> = { MOVIE: 'Movie', OVA: 'OVA', SPECIAL: 'Special', TV_SHORT: 'Shorts', ONA: 'Web anime', TV: 'Anime' };
/** What a form of the story is called: "Manhwa", "Light novel", "Movie". */
export function formName(k: { type?: string | null; format?: string | null; country?: string | null }): string {
  if (k.type !== 'MANGA') return FILMS[k.format ?? ''] ?? 'Anime';
  if (k.format === 'NOVEL') return k.country === 'JP' || !k.country ? 'Light novel' : 'Novel';
  return k.format === 'ONE_SHOT' ? 'One shot' : comicName(k.country);
}
/** Enough of a title for a card; the full one when this device already has it. */
const asMedia = (e: { id: number; title: Media['title']; cover?: string; year?: number | null; country?: string | null } & Pick<Media, 'type' | 'format' | 'status' | 'episodes' | 'chapters'> & { isAdult?: boolean }): Media =>
  peekMedia(e.id) ??
  ({ id: e.id, type: e.type, format: e.format, status: e.status, episodes: e.episodes, chapters: e.chapters, title: e.title, coverImage: { large: e.cover }, seasonYear: e.year, countryOfOrigin: e.country, isAdult: !!e.isAdult, genres: [], tags: [] } as Media);

function ofEntry(e: StoryEntry, manga: boolean): WorldItem {
  const media = asMedia({ ...e, title: { userPreferred: e.title, english: e.title, romaji: e.title }, type: manga ? 'MANGA' : 'ANIME' });
  return { media, label: e.label, group: e.main ? 'story' : 'side' };
}
function ofKin(k: Kin): WorldItem {
  const form = formName(k);
  const media = asMedia({ ...k, episodes: null, chapters: null });
  if (looseTie(k.rel)) return { media, label: 'Crossover', group: 'cross' };
  if (k.type === 'MANGA' && k.format === 'NOVEL') return { media, label: form, group: 'novel' };
  if (k.rel === 'SPIN_OFF') return { media, label: 'Spin-off', group: 'side' };
  if (k.rel === 'SIDE_STORY') return { media, label: 'Side story', group: 'side' };
  return { media, label: form, group: k.type === 'MANGA' ? 'comic' : 'anime' };
}

/**
 * All of it, the closest first. `id` itself is left out, and so is the story's own order with `main: false` (a title's
 * page has that in its own section above).
 */
export function worldOf(story: Story | null, id: number, o: { main?: boolean; related?: { relationType: string; node: Media }[] } = {}): WorldItem[] {
  const out = new Map<number, WorldItem>();
  const put = (x: WorldItem) => x.media.id !== id && !out.has(x.media.id) && visible(x.media) && out.set(x.media.id, x);
  const manga = story ? ['MANGA', 'ONE_SHOT'].includes(story.entries[0]?.format ?? '') : false;
  const main = story?.entries.filter((e) => e.main) ?? [];
  const skip = new Set(o.main === false && main.length > 1 ? main.map((e) => e.id) : []);
  if (story) {
    // What comes after this one first, then what came before.
    const at = main.findIndex((e) => e.id === id);
    for (const e of [...main.slice(at + 1), ...main.slice(0, Math.max(0, at))]) if (!skip.has(e.id)) put(ofEntry(e, manga));
    for (const k of story.kin ?? []) if (!looseTie(k.rel) && k.rel !== 'SPIN_OFF' && k.rel !== 'SIDE_STORY') put(ofKin(k));
    for (const e of story.entries) if (!e.main) put(ofEntry(e, manga));
    for (const k of story.kin ?? []) put(ofKin(k));
  }
  // The title's own links know a few more (and are all there is for a title without a series).
  for (const { relationType: rel, node } of o.related ?? []) {
    if (skip.has(node.id)) continue;
    put({ ...ofKin({ id: node.id, type: isManga(node) ? 'MANGA' : 'ANIME', format: node.format, country: node.countryOfOrigin, rel, title: node.title, date: 0 }), media: node });
  }
  return [...out.values()];
}
/** The groups there are, for filter buttons; none when there's nothing to pick between. */
export function worldGroups(list: WorldItem[]): WorldGroup[] {
  const has = (Object.keys(WORLD_NAMES) as WorldGroup[]).filter((g) => list.some((x) => x.group === g));
  return list.length > 6 && has.length > 1 ? has : [];
}
export const worldName = (x: WorldItem) => titleOf(x.media);
