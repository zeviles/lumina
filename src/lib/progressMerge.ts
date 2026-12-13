// How progress from another device (device sync or the AniList-backed cloud copy) is combined with this one's.
//
// The rule is "last save wins", with one guard. Each save says which earlier save it follows on from (`b`, the
// time of the copy that device had when it saved). So:
//   - a save that knew about the other copy (b >= other.at) replaces it, even if it is behind it: rewinding,
//     re-reading, or another device simply carrying on all move the spot, to the exact second;
//   - a save made without knowing about the other copy (two devices playing the same episode before sync
//     caught up, e.g. opening it on a phone 2 minutes in while the PC had already reached 20 minutes) is
//     concurrent: then the furthest point is kept, with the newest time, so the stale device never resets it.
// Saves from older versions have no `b`: they are treated as concurrent (furthest wins), as before.
// Every device applies the same rule to the same pair, so they all end up with the same result.
// "Watched" marks (`c`) are sticky: once an episode is watched on any device it stays watched everywhere.
import type { HistoryItem, ReadPos, WatchPos } from '../state';

/** A spot within a few seconds of the other counts as the same: then the newer one wins. */
const SAME_SPOT_S = 15;

const follows = (newer: { b?: number }, older: { at: number }) => typeof newer.b === 'number' && newer.b >= older.at;

export function pickWatch(a?: WatchPos, b?: WatchPos): WatchPos | undefined {
  if (!a || typeof a.at !== 'number') return b;
  if (!b || typeof b.at !== 'number') return a;
  if (a.at === b.at && a.t === b.t) return a.c || !b.c ? a : b;
  const [older, newer] = a.at <= b.at ? [a, b] : [b, a];
  const done = older.c || newer.c ? ({ c: 1 } as const) : {};
  if (follows(newer, older) || newer.t >= older.t - SAME_SPOT_S) return { ...newer, ...done };
  const base = Math.max(older.b ?? 0, newer.b ?? 0);
  return { ...older, ...done, at: newer.at, ...(base ? { b: base } : {}) };
}

export function pickRead(a?: ReadPos, b?: ReadPos): ReadPos | undefined {
  if (!a || typeof a.at !== 'number') return b;
  if (!b || typeof b.at !== 'number') return a;
  if (a.at === b.at) return a.page >= b.page ? a : b;
  const [older, newer] = a.at <= b.at ? [a, b] : [b, a];
  if (follows(newer, older) || newer.page >= older.page) return newer;
  const base = Math.max(older.b ?? 0, newer.b ?? 0);
  return { ...older, at: newer.at, ...(base ? { b: base } : {}) };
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

/** "Furthest episode / chapter done" maps: the higher number wins. Returns the new map, or null if unchanged. */
export function mergeMax(mine: Record<string, number>, theirs: unknown): Record<string, number> | null {
  if (!theirs || typeof theirs !== 'object') return null;
  let out: Record<string, number> | null = null;
  for (const [k, v] of Object.entries(theirs as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > (mine[k] ?? 0)) (out ??= { ...mine })[k] = v;
  }
  return out;
}
