import { useSyncExternalStore } from 'react';
import type { DownloadTask, ExtEpisode } from './types';

export type Route =
  | { name: 'home' }
  | { name: 'search'; q?: string; genre?: string }
  | { name: 'library' }
  | { name: 'anime'; id: number }
  | { name: 'extensions' }
  | { name: 'downloads' }
  | { name: 'settings' };

export type PlayerProps =
  | {
      kind: 'online';
      mediaId: number;
      title: string;
      cover?: string;
      totalEpisodes?: number | null;
      extId: string;
      episodes: ExtEpisode[];
      index: number;
    }
  | { kind: 'offline'; task: DownloadTask; queue: DownloadTask[] };

let stack: Route[] = [{ name: 'home' }];
let player: PlayerProps | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));

export function navigate(r: Route, replace = false) {
  stack = replace ? [...stack.slice(0, -1), r] : [...stack, r].slice(-50);
  emit();
}
export function goBack() {
  if (stack.length > 1) {
    stack = stack.slice(0, -1);
    emit();
  }
}
export function openPlayer(p: PlayerProps) {
  player = p;
  emit();
}
export function closePlayer() {
  player = null;
  emit();
}

/** Android back button: close the player, else go back. Returns false when there is nowhere to go. */
export function handleBack(): boolean {
  if (player) {
    closePlayer();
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
export const usePlayer = () => useSyncExternalStore(subscribe, () => player);
