import { useCallback, useState, useSyncExternalStore } from 'react';
import type { DownloadTask, ExtChapter, ExtEpisode } from './types';

export type Route =
  | { name: 'home' }
  | { name: 'search'; q?: string; genre?: string }
  | { name: 'library' }
  /** An AniList title (anime or manga). */
  | { name: 'anime'; id: number }
  | { name: 'news' }
  /** Everyone in a title; one character; one voice actor or other staff. */
  | { name: 'cast'; id: number; title: string }
  | { name: 'character'; id: number }
  | { name: 'staff'; id: number }
  | { name: 'browse' }
  | { name: 'source'; extId: string; q?: string }
  /** A title on a source, opened from source browsing. */
  | { name: 'sourceItem'; extId: string; itemId: string; title?: string; cover?: string }
  | { name: 'updates' }
  | { name: 'history' }
  /** Your numbers: days, hours, genres, streaks, badges, and the way into every recap. */
  | { name: 'stats' }
  | { name: 'extensions' }
  /** Every download, or the ones of one title (group = downloadGroup()). */
  | { name: 'downloads'; group?: string }
  | { name: 'settings'; tab?: SettingsTab };
export type SettingsTab = 'account' | 'look' | 'watch' | 'read' | 'content' | 'storage' | 'about';

export type PlayerProps =
  | {
      kind: 'online';
      mediaId: number;
      malId?: number | null;
      title: string;
      cover?: string;
      totalEpisodes?: number | null;
      extId: string;
      itemId?: string;
      episodes: ExtEpisode[];
      index: number;
    }
  | { kind: 'offline'; task: DownloadTask; queue: DownloadTask[] };

export type ReaderProps =
  | {
      kind: 'online';
      mediaId: number;
      title: string;
      cover?: string;
      totalChapters?: number | null;
      extId: string;
      itemId?: string;
      chapters: ExtChapter[];
      index: number;
      at?: ReaderStart;
    }
  | { kind: 'offline'; task: DownloadTask; queue: DownloadTask[]; at?: ReaderStart };
/** Where a chapter opens: its last page (gone back into it) or its first. Not given: where you stopped. */
export type ReaderStart = 'end' | 'start';

let stack: Route[] = [{ name: 'home' }];
let player: PlayerProps | null = null;
let reader: ReaderProps | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

/** Set by carryOn: the title's list starts it as soon as it's there. */
let carry: { mediaId: number; number?: number; at: number } | null = null;
/** Opens a title and goes straight on where you stopped (or at that episode or chapter). */
export function carryOn(mediaId: number, number?: number, route: Route = { name: 'anime', id: mediaId }) {
  navigate(route);
  carry = { mediaId, number, at: Date.now() };
}
/** For the list of a title: what to start. Not when finding it took so long that you're looking at something else by now. */
export function takeCarry(mediaId: number): { number?: number } | null {
  if (!carry || carry.mediaId !== mediaId) return null;
  const c = carry;
  carry = null;
  return Date.now() - c.at < 120_000 ? c : null;
}

/**
 * What a page remembers for as long as you can go back to it: its filters, loaded results, scroll place. Opening a
 * title and coming back used to clear every filter and jump to the top.
 */
const kept = new WeakMap<Route, Map<string, unknown>>();
export function keptOf(r: Route): Map<string, unknown> {
  let m = kept.get(r);
  if (!m) kept.set(r, (m = new Map()));
  return m;
}
/** useState that is still there when you come back to this page. */
export function useKept<T>(key: string, initial: T | (() => T)) {
  const [store] = useState(() => keptOf(stack[stack.length - 1]));
  const [value, setValue] = useState<T>(() => (store.has(key) ? (store.get(key) as T) : typeof initial === 'function' ? (initial as () => T)() : initial));
  const set = useCallback(
    (v: T | ((prev: T) => T)) =>
      setValue((prev) => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(prev) : v;
        store.set(key, next);
        return next;
      }),
    [store, key],
  );
  return [value, set] as const;
}
/** A new number for every page opened, the same one again on coming back to it. */
let routeIds = 0;
export function routeId(r: Route): number {
  const m = keptOf(r);
  if (!m.has('#id')) m.set('#id', ++routeIds);
  return m.get('#id') as number;
}

/** The page on screen was reached with Back: it opens at the place you left it. */
let wentBack = false;
export const cameBack = () => wentBack;
/** Runs just before the page changes, while the old one is still there (App notes how far it was scrolled). */
let leaving: ((from: Route) => void) | null = null;
export const onLeave = (fn: typeof leaving) => void (leaving = fn);
export function navigate(r: Route, replace = false) {
  carry = null;
  leaving?.(stack[stack.length - 1]);
  wentBack = false;
  stack = replace ? [...stack.slice(0, -1), r] : [...stack, r].slice(-50);
  emit();
}
export function goBack() {
  carry = null;
  if (stack.length > 1) {
    leaving?.(stack[stack.length - 1]);
    wentBack = true;
    stack = stack.slice(0, -1);
    emit();
  }
}
/** Lumina's browser. No address: its start page. */
export interface BrowserProps {
  url?: string;
  extId?: string;
  title?: string;
  onClose?: () => void;
}
let browser: (BrowserProps & { id: number }) | null = null;
let browserId = 0;
/** The recap on screen, over everything else: "2026" or "2026-12". */
let recap: string | null = null;
export const openRecap = (id: string) => ((recap = id), emit());
export const closeRecap = () => ((recap = null), emit());
export const useRecap = () => useSyncExternalStore(subscribe, () => recap);
export function openBrowser(b: BrowserProps = {}) {
  browser = { ...b, id: ++browserId };
  emit();
}
export function closeBrowser() {
  const was = browser;
  browser = null;
  emit();
  was?.onClose?.();
}
export function openPlayer(p: PlayerProps) {
  player = p;
  emit();
}
export function closePlayer() {
  player = null;
  emit();
}
export function openReader(p: ReaderProps) {
  reader = p;
  emit();
}
/** What the back button does in the open reader. True: it was used there (a menu closed, a page turned back). */
let readerBack: (() => boolean) | null = null;
export const setReaderBack = (fn: (() => boolean) | null) => void (readerBack = fn);
export function closeReader() {
  reader = null;
  emit();
}

/** True while this title is open in the player or reader (its downloads must not be deleted then). */
export const isTitleOpen = (mediaId: number) =>
  [player, reader].some((p) => !!p && (p.kind === 'online' ? p.mediaId : p.task.mediaId) === mediaId);

/** The end scene over the player or reader: Back goes one step in it before it closes anything. */
let sceneBack: (() => void) | null = null;
export const setSceneBack = (fn: typeof sceneBack) => void (sceneBack = fn);

/** Android back button: close the player/reader, else go back. Returns false when there is nowhere to go. */
export function handleBack(): boolean {
  if (recap) {
    closeRecap();
    return true;
  }
  if (browser) {
    closeBrowser();
    return true;
  }
  if (sceneBack && (player || reader)) {
    sceneBack();
    return true;
  }
  if (player) {
    closePlayer();
    return true;
  }
  if (reader) {
    if (!readerBack?.()) closeReader();
    return true;
  }
  if (stack.length > 1) {
    goBack();
    return true;
  }
  return false;
}

export const useRoute = () => useSyncExternalStore(subscribe, () => stack[stack.length - 1]);
export const useCanGoBack = () => useSyncExternalStore(subscribe, () => stack.length > 1);
export const useBrowser = () => useSyncExternalStore(subscribe, () => browser);
export const usePlayer = () => useSyncExternalStore(subscribe, () => player);
export const useReader = () => useSyncExternalStore(subscribe, () => reader);
