import { useSyncExternalStore } from 'react';
import type { DownloadTask, ExtChapter, ExtEpisode } from './types';

export type Route =
  | { name: 'home' }
  | { name: 'search'; q?: string; genre?: string }
  | { name: 'library' }
  /** An AniList title (anime or manga). */
  | { name: 'anime'; id: number }
  | { name: 'browse' }
  | { name: 'source'; extId: string; q?: string }
  /** A title on a source, opened from source browsing. */
  | { name: 'sourceItem'; extId: string; itemId: string; title?: string; cover?: string }
  | { name: 'updates' }
  | { name: 'history' }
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

export function navigate(r: Route, replace = false) {
  carry = null;
  stack = replace ? [...stack.slice(0, -1), r] : [...stack, r].slice(-50);
  emit();
}
export function goBack() {
  carry = null;
  if (stack.length > 1) {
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

/** Android back button: close the player/reader, else go back. Returns false when there is nowhere to go. */
export function handleBack(): boolean {
  if (browser) {
    closeBrowser();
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
