// The show you'll most likely carry on with is got ready while Home is open: its source is found and the next episode's
// links are fetched, so it plays almost at once when you open it. No video is loaded, apart from the short check of a new source.
import { findBestSource, isManualSource, lastPick, linkSource, rememberPick } from './autoSource';
import { findMapping, sourceEpisodes, sourceStreams } from './extensions';
import { slowLine } from './images';
import type { ContinueItem } from './recommend';
import { getState } from '../state';

const done = new Set<string>();
/** After the page's own pictures and lists. */
const WAIT_MS = 4000;

async function ready(c: ContinueItem, search: boolean, alive: () => boolean) {
  const { media } = c;
  const audio = getState().settings.audio;
  const aired = media.nextAiringEpisode ? media.nextAiringEpisode.episode - 1 : (media.episodes ?? Infinity);
  const ep = (c.next ? 0 : c.progress) + 1;
  const tag = `${media.id}:${audio}:${ep}`;
  if (ep > aired || media.status === 'NOT_YET_RELEASED' || done.has(tag)) return;
  const extId = lastPick(media.id, audio)?.extId ?? (isManualSource(media.id) ? getState().preferredSource[media.id] : undefined);
  const link = extId ? findMapping(getState().mappings, media.id, extId, audio, 'anime') : undefined;
  if (extId && link) {
    done.add(tag);
    const e = (await sourceEpisodes(extId, link.itemId, audio)).find((x) => x.number === ep);
    if (e && alive()) await sourceStreams(extId, e.id, audio);
  } else if (search && !isManualSource(media.id)) {
    done.add(tag);
    const { best } = await findBestSource(media, ep, audio, { alive });
    // Left meanwhile, or changed the audio: the title's page does it its own way.
    if (!alive()) return void done.delete(tag);
    if (!best || getState().settings.audio !== audio || isManualSource(media.id)) return;
    linkSource(media.id, best, audio);
    rememberPick(media.id, audio, best);
  }
}

/** Gets the first two ready, one after the other. Returns what stops it. */
export function getReady(list: ContinueItem[]): () => void {
  let on = true;
  const alive = () => on;
  const c = (navigator as { connection?: { saveData?: boolean; type?: string } }).connection;
  if (!list.length || c?.saveData || c?.type === 'cellular') return () => {};
  const t = setTimeout(() => {
    void (async () => {
      // Looking through every source takes the most, so only for the first one, and not on a slow line.
      for (const [i, item] of list.slice(0, 2).entries()) if (on) await ready(item, i === 0 && !slowLine(), alive).catch(() => {});
    })();
  }, WAIT_MS);
  return () => {
    on = false;
    clearTimeout(t);
  };
}
