// TV versions are often censored (light beams, black bars, blurred wounds). Sources name the other version: "Uncensored",
// "Uncut", "BD". This reads those names, puts such servers first, and looks for such an entry on all your sources.
import { rankMatches, searchFor, sourceStreams } from './extensions';
import type { Media } from './anilist';
import { getState } from '../state';
import type { Audio, ExtMeta, ExtSearchItem, ExtStream } from '../types';
import { hasUnits } from './sourceFinder';

/** uncut: says it isn't censored. disc: from the Blu-ray, which mostly isn't. tv: says it is. */
export type Cut = 'uncut' | 'disc' | 'tv' | '';
export function cutOf(text?: string): Cut {
  const t = (text ?? '').replace(/[_+.]/g, ' ');
  if (/\bun ?-?censored\b|\bde ?-?censored\b|\buncut\b|\bdirector['’]?s cut\b|\bat-?x\b|\bno censor/i.test(t)) return 'uncut';
  if (/\bcensored\b|\bbroadcast ver/i.test(t)) return 'tv';
  if (/\bblu-?\s?ray\b|\bbd(?:rip|remux|mv)?\b(?!\s*comics?)/i.test(t)) return 'disc';
  return '';
}
export const CUT_NAMES: Record<Exclude<Cut, ''>, string> = { uncut: 'Uncensored', disc: 'Blu-ray', tv: 'TV version' };
/** What a server says about its version, in its label or its file name. */
export const streamCut = (s: Pick<ExtStream, 'quality' | 'url'>): Cut => {
  let file = '';
  try {
    file = decodeURIComponent(new URL(s.url).pathname.split('/').pop() ?? '');
  } catch {
    /* no address to read */
  }
  return cutOf(s.quality) || cutOf(file);
};
const RANK: Record<Cut, number> = { uncut: 2, disc: 1, '': 0, tv: -1 };
/** How much a server is wanted for its version (0 for all while the setting is off). */
export const cutRank = (s: Pick<ExtStream, 'quality' | 'url'>) => (getState().settings.uncut === false ? 0 : RANK[streamCut(s)]);

export interface UncutFind {
  ext: ExtMeta;
  item: ExtSearchItem;
  cut: Cut;
}
/** Entries of this very title that say they are the uncensored or Blu-ray version, reported as they are found. */
export async function findUncut(media: Media, sources: ExtMeta[], audio: Audio, found: (f: UncutFind) => void, alive: () => boolean, episode = 1): Promise<void> {
  const kind = media.type === 'MANGA' ? 'manga' : 'anime';
  const name = media.title.english || media.title.romaji || '';
  const names = [...new Set([name, media.title.romaji || name])].filter(Boolean);
  const queue = [...sources];
  const one = async (ext: ExtMeta) => {
    // Only entries that are this title: rankMatches ignores the word itself, everything else has to fit.
    const { pool } = await searchFor(ext.id, media, { audio, extra: names.map((n) => `${n} Uncensored`), good: () => undefined });
    const fits = rankMatches(pool, media, audio).filter((x) => x.fit >= 0.85).map((x) => x.item);
    let any = false;
    for (const item of fits.filter((x) => ['uncut', 'disc'].includes(cutOf(x.title))).slice(0, 2)) {
      if (!alive()) return;
      if (await hasUnits(ext.id, item.id, kind)) (any = true), found({ ext, item, cut: cutOf(item.title) });
    }
    // Not in its name: maybe one of the servers of the episode says so.
    if (any || kind === 'manga' || !fits[0] || !alive()) return;
    const { sourceEpisodes } = await import('./extensions');
    const ep = (await sourceEpisodes(ext.id, fits[0].id, audio)).find((e) => e.number === episode);
    if (!ep || !alive()) return;
    const cut = (await sourceStreams(ext.id, ep.id, audio)).map(streamCut).sort((a, b) => RANK[b] - RANK[a])[0];
    if (cut === 'uncut' || cut === 'disc') found({ ext, item: fits[0], cut });
  };
  const lane = async () => {
    while (queue.length && alive()) await one(queue.shift()!).catch(() => {});
  };
  await Promise.all(Array.from({ length: 5 }, lane));
}
