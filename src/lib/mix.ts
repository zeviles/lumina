// One series out of several sources: which other entries fill what the linked one lacks (planned in coverage.ts).
// sourceEpisodes / sourceChapters add them to the list. Such an episode or chapter carries its source in its id, and
// everything that asks a source about it (streams, pages, downloads) goes to that one by itself.
import { useSyncExternalStore } from 'react';
import type { Audio } from '../types';
import type { Kind } from './whereis';

export interface Mix {
  at: number;
  /** The title: with a source you chose yourself for it, nothing is added. */
  mediaId: number;
  /** Numbers above this aren't part of the title (0 = not known). */
  total: number;
  /** In the order they are asked; ones after the list is full are spares, for when an earlier one stops working. */
  from: { extId: string; itemId: string }[];
}
const KEY = 'lumina.mix.v1';
const MAX = 300;
let all: Record<string, Mix> = (() => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
})();
let version = 0;
const listeners = new Set<() => void>();
export const useMixVersion = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => version);

const keyOf = (kind: Kind, extId: string, itemId: string, audio?: Audio) => `${kind}|${extId}|${itemId}|${kind === 'anime' ? audio : ''}`;
export const mixOf = (kind: Kind, extId: string, itemId: string, audio?: Audio): Mix | undefined => all[keyOf(kind, extId, itemId, audio)];
export function setMix(kind: Kind, extId: string, itemId: string, audio: Audio | undefined, mediaId: number, total: number, from: Mix['from']) {
  const key = keyOf(kind, extId, itemId, audio);
  const was = all[key];
  if (!from.length && !was) return;
  const same = was && was.total === total && JSON.stringify(was.from) === JSON.stringify(from);
  if (from.length) all = { ...all, [key]: { at: Date.now(), mediaId, total, from: from.map((x) => ({ ...x })) } };
  else delete all[key];
  const keys = Object.keys(all);
  if (keys.length > MAX) for (const k of keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - MAX)) delete all[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* planned again next time */
  }
  if (same) return;
  version++;
  listeners.forEach((l) => l());
}

const MARK = 'lmx|';
export const mixId = (extId: string, id: string) => `${MARK}${extId}|${id}`;
/** Whose episode or chapter this really is, and its id there. */
export function unmix(extId: string, id: string): [extId: string, id: string] {
  if (typeof id !== 'string' || !id.startsWith(MARK)) return [extId, id];
  const at = id.indexOf('|', MARK.length);
  return [id.slice(MARK.length, at), id.slice(at + 1)];
}

/** Adds to `own` what the others have and it lacks. Whole numbers only: extras like 12.5 stay with their source. */
export function join<T extends { id: string; number: number; audio?: Audio[]; via?: string }>(own: T[], others: { extId: string; list: T[] }[], total: number, kind: Kind, audio?: Audio): T[] {
  const fits = (u: T) => kind === 'manga' || !audio || !u.audio?.length || u.audio.includes(audio);
  const have = new Set(own.filter(fits).map((u) => Math.floor(u.number)));
  const added: T[] = [];
  for (const o of others) {
    const mine = new Set<number>();
    for (const u of o.list) {
      const n = Math.floor(u.number);
      if (n < 1 || (total && n > total) || have.has(n) || !fits(u) || (kind === 'anime' && u.number !== n)) continue;
      mine.add(n);
      added.push({ ...u, id: mixId(o.extId, u.id), via: o.extId });
    }
    mine.forEach((n) => have.add(n));
  }
  if (!added.length) return own;
  // One that is here only in the other audio gives way to one in yours.
  const taken = new Set(added.map((u) => Math.floor(u.number)));
  const kept = own.filter((u) => fits(u) || !taken.has(Math.floor(u.number)));
  const down = own.length > 1 && own[0].number > own[own.length - 1].number;
  return [...kept, ...added].sort((a, b) => (down ? b.number - a.number : a.number - b.number));
}
