// Saved links (which entry of a source a title is) that point to another title: "Attack on Titan Season 2" under The
// Final Chapters. Older versions made such mistakes, and a link used to be trusted for ever. A link you picked yourself
// (`by: 'you'`) is never touched.
import type { Media } from './anilist';
import { forgetPick, isManualSource, lastPick } from './autoSource';
import { adultOnly, isSliced, joinedIds } from './extensions';
import { knownAbout } from './otherNames';
import { peekNodes, peekStory, storyOf } from './seasons';
import { fitOf, numberClash, otherEntry } from './titleMatch';
import { getState, setState, type SourceMapping } from '../state';

/** The same entry of the same source, whole: cut-outs and joined parts are left out. */
const plain = (m: SourceMapping) => !isSliced(m.itemId) && !joinedIds(m.itemId).length;

/**
 * Whether a source's title names another entry of the series than `id`. Says no when the series isn't known (yet).
 * `sameSeason`: "Season 3" for its Part 2. Sites name parts loosely, so there the episodes have to decide.
 */
export function namesAnother(id: number, title: string, media?: Media): false | 'other' | 'sameSeason' {
  const m = media ?? (peekNodes(id).find((n) => n.id === id) as unknown as Media | undefined);
  if (!m) return false;
  const { names, rivals } = knownAbout(m);
  const other = otherEntry(names, title, rivals) as { id?: number } | null;
  // The series isn't loaded yet (AniList slow or out of reach): a plainly different season number of this show will do.
  if (!other) return !peekNodes(id).length && numberClash(names, title) ? 'other' : false;
  const seasons = peekStory(id)?.seasons ?? [];
  const group = (x?: number) => seasons.find((s) => s.id === x)?.group;
  return group(id) && group(id) === group(other.id) ? 'sameSeason' : 'other';
}

function drop(keys: string[]) {
  if (!keys.length) return false;
  const all = { ...getState().mappings };
  for (const key of keys) {
    const id = Number(key.split(':')[0]);
    for (const a of ['sub', 'dub'] as const) if (lastPick(id, a)?.extId === all[key]?.extId) forgetPick(id, a);
    delete all[key];
  }
  setState('mappings', all);
  return true;
}
/** Lets go of one link (and of Auto's pick that rests on it), so it is looked for again. */
export function dropLink(id: number, link: SourceMapping) {
  return drop(Object.entries(getState().mappings).filter(([k, m]) => k.startsWith(`${id}:`) && m.extId === link.extId && m.itemId === link.itemId && m.by !== 'you').map(([k]) => k));
}

/** Checks the links of these titles (all of them without `id`) against what is known of their series right now. */
function sweep(id?: number, media?: Media): boolean {
  const bad: string[] = [];
  for (const [key, m] of Object.entries(getState().mappings)) {
    const own = Number(key.split(':')[0]);
    if ((id !== undefined && own !== id) || !(own > 0) || m.by === 'you' || !m.title || !plain(m)) continue;
    if (namesAnother(own, m.title, media) === 'other') bad.push(key);
  }
  return drop(bad);
}
/** At start, without asking anyone: so Continue watching, updates and downloads don't follow a wrong link either. */
export const sweepLinks = () => void sweep();

/** A link whose title doesn't look like this one: not shown before the series is known and it has been checked. */
export const doubtful = (media: Media) => Object.entries(getState().mappings).some(([k, m]) => k.startsWith(`${media.id}:`) && m.by !== 'you' && plain(m) && fitOf(knownAbout(media).names, m.title, null) < 0.85);

/** An ordinary title on a site with nothing but adult ones, linked by itself (until 1.0.18 the first answer won): never right. */
export function wrongKind(media: Media, extId: string | undefined) {
  const e = extId ? getState().installed[extId] : undefined;
  return !!e && !media.isAdult && adultOnly(e) && !isManualSource(media.id);
}

/** At once, with what is known: before anything is shown. */
export function checkNow(id: number, media?: Media) {
  if (media) {
    const s = getState();
    drop(Object.entries(s.mappings).filter(([k, m]) => k.startsWith(`${id}:`) && m.by !== 'you' && wrongKind(media, m.extId)).map(([k]) => k));
    if (wrongKind(media, s.preferredSource[id])) {
      const { [id]: _, ...rest } = s.preferredSource;
      setState('preferredSource', rest);
    }
  }
  return sweep(id, media);
}

/** Before a title's links are used. Waits for the series if it isn't known yet. True when a wrong one was let go. */
export async function checkLinks(id: number, media?: Media): Promise<boolean> {
  if (!(id > 0) || !Object.entries(getState().mappings).some(([k, m]) => k.startsWith(`${id}:`) && m.by !== 'you' && plain(m))) return false;
  sweep(id, media);
  if (!peekNodes(id).length) await Promise.race([storyOf(id).catch(() => null), new Promise((ok) => setTimeout(ok, 20_000))]);
  return sweep(id, media);
}
