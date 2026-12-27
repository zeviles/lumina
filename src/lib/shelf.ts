// What you watch and read while Incognito is on. It stays in memory only: never on disk, never synced. Turning
// Incognito off asks whether to keep it (lib/incognito.ts); closing Lumina forgets it.
import type { HistoryItem, ReadPos, WatchPos } from '../state';

type Entry = Omit<HistoryItem, 'key' | 'at'>;
export interface Shelf {
  watch: Record<string, WatchPos>;
  readPos: Record<string, ReadPos>;
  history: Record<string, Entry>;
  /** Finished in Incognito, the furthest per title. */
  done: Record<number, { number: number; total?: number | null; manga?: boolean }>;
}
const empty = (): Shelf => ({ watch: {}, readPos: {}, history: {}, done: {} });
let shelf = empty();

/** `known`: the spot that was saved before this one, so a newer one from another device isn't overruled. */
export function shelveSpot(key: 'watch', id: string, pos: WatchPos, known?: WatchPos): void;
export function shelveSpot(key: 'readPos', id: string, pos: ReadPos, known?: ReadPos): void;
export function shelveSpot(key: 'watch' | 'readPos', id: string, pos: any, known?: { at: number }) {
  const b = shelf[key][id]?.b ?? known?.at;
  (shelf[key] as any)[id] = { ...pos, ...(b ? { b } : {}) };
}
export function shelveHistory(item: Entry) {
  const key = `${item.mediaId}:${item.kind}`;
  delete shelf.history[key]; // last opened goes last
  shelf.history[key] = item;
}
export function shelveDone(mediaId: number, number: number, total?: number | null, manga?: boolean) {
  if (!(shelf.done[mediaId]?.number >= number)) shelf.done[mediaId] = { number, total, manga };
}
export const peekShelf = () => shelf;
export const shelfEmpty = () => !Object.keys(shelf.watch).length && !Object.keys(shelf.readPos).length && !Object.keys(shelf.done).length;
/** Hands it over and forgets it. */
export function takeShelf(): Shelf {
  const s = shelf;
  shelf = empty();
  return s;
}
