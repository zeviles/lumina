// The show you'll most likely carry on with is got ready while Home is open: its source is found and the next episode's
// links are fetched, so it plays almost at once when you open it. No video is loaded, apart from the short check of a new source.
// The same for what you're reading: the chapter list, and the pages of the chapter you're at.
import { findBestSource, isManualSource, lastPick, linkSource, rememberPick } from './autoSource';
import { findMapping, sourceChapters, sourceEpisodes, sourceStreams } from './extensions';
import { roomy, slowLine } from './images';
import { directPages } from './otherNames';
import { warmChapter } from './pageLoader';
import type { ContinueItem } from './recommend';
import { type Media } from './anilist';
import { getState, isExtOff } from '../state';

const done = new Set<string>();
/** After the page's own pictures and lists. */
const WAIT_MS = 4000;

async function readyToRead(c: ContinueItem, alive: () => boolean) {
  const { media } = c;
  const s = getState();
  const extId = s.preferredSource[media.id];
  const link = extId ? findMapping(s.mappings, media.id, extId, s.settings.audio, 'manga') : undefined;
  const tag = `${media.id}:c${c.progress}`;
  if (!extId || !s.installed[extId] || !link || done.has(tag)) return;
  done.add(tag);
  const next = [...(await sourceChapters(extId, link.itemId))].sort((a, b) => a.number - b.number).find((x) => x.number > c.progress);
  const pos = next && s.readPos[`${media.id}:c${next.number}`];
  if (next && alive()) await warmChapter(extId, next.id, pos && pos.page < pos.total - 1 ? pos.page : 0);
}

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
export function getReady(list: ContinueItem[], kind: 'anime' | 'manga' = 'anime'): () => void {
  let on = true;
  const alive = () => on;
  if (!list.length || !roomy()) return () => {};
  const t = setTimeout(() => {
    void (async () => {
      // Looking through every source takes the most, so only for the first one, and not on a slow line.
      for (const [i, item] of list.slice(0, 2).entries()) if (on) await (kind === 'manga' ? readyToRead(item, alive) : ready(item, i === 0 && !slowLine(), alive)).catch(() => {});
    })();
  }, WAIT_MS);
  return () => {
    on = false;
    clearTimeout(t);
  };
}

/**
 * You're about to open this manga (the mouse rests on its cover, or a finger went down on it): its chapter list is on the
 * way before the page is. Only from an address that's known already; nothing is searched for.
 */
export function aboutToOpen(media: Media) {
  if (media.type !== 'MANGA' || !roomy() || slowLine() || done.has(`open:${media.id}`)) return;
  done.add(`open:${media.id}`);
  const s = getState();
  const extId = s.preferredSource[media.id];
  const link = extId && s.installed[extId] ? findMapping(s.mappings, media.id, extId, s.settings.audio, 'manga') : undefined;
  if (link) return void sourceChapters(extId, link.itemId).catch(() => {});
  for (const e of Object.values(s.installed))
    if (!isExtOff(s, e.id)) void directPages(e, media).then((p) => p[0] && sourceChapters(e.id, p[0].id)).catch(() => {});
}
