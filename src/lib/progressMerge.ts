// How progress from another device (device sync or the AniList-backed cloud copy) is combined with this one's.
//
// "Newest save wins" lost progress: opening an episode on a second device before the first one's progress had
// arrived saved "2 minutes in" there, and that newer save then replaced "20 minutes in" everywhere. So for the
// same episode, chapter or show, the furthest point reached is kept, with the newest time (so "Continue" lists
// stay in order). Every device applies the same rule, so they all end up with the same result.
import type { HistoryItem, ReadPos, WatchPos } from '../state';

/** A spot within a few seconds (or a page) of the other counts as the same: then the newer one wins. */
const SAME_SPOT_S = 15;

export function pickWatch(a?: WatchPos, b?: WatchPos): WatchPos | undefined {
  if (!a || typeof a.at !== 'number') return b;
  if (!b || typeof b.at !== 'number') return a;
  const [older, newer] = a.at <= b.at ? [a, b] : [b, a];
  if (newer.t >= older.t - SAME_SPOT_S) return newer;
  return { ...older, at: newer.at };
}

export function pickRead(a?: ReadPos, b?: ReadPos): ReadPos | undefined {
  if (!a || typeof a.at !== 'number') return b;
  if (!b || typeof b.at !== 'number') return a;
  const [older, newer] = a.at <= b.at ? [a, b] : [b, a];
  if (newer.page >= older.page) return newer;
  return { ...older, at: newer.at };
}

export function pickHistory(a?: HistoryItem, b?: HistoryItem): HistoryItem | undefined {
  if (!a || typeof a.at !== 'number') return b;
  if (!b || typeof b.at !== 'number') return a;
  const [older, newer] = a.at <= b.at ? [a, b] : [b, a];
  if (!(newer.number < older.number)) return newer;
  return { ...older, at: newer.at };
}

const sameSpot = (x: any, y: any) => JSON.stringify(x) === JSON.stringify(y);

/** Merges another device's entries into ours. Returns the new map, or null if nothing changed. */
export function mergeBy<T>(mine: Record<string, T>, theirs: Record<string, T> | undefined, pick: (a?: T, b?: T) => T | undefined) {
  if (!theirs || typeof theirs !== 'object') return null;
  let out: Record<string, T> | null = null;
  for (const [k, v] of Object.entries(theirs)) {
    if (!v || typeof v !== 'object') continue;
    const cur = mine[k];
    const next = pick(cur, v);
    if (next && !sameSpot(next, cur)) (out ??= { ...mine })[k] = next;
  }
  return out;
}
