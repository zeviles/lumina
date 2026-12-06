import { useSyncExternalStore } from 'react';
import type { Audio, ExtMeta } from './types';

export type TitleLang = 'english' | 'romaji' | 'native';

export interface Settings {
  showAdult: boolean;
  audio: Audio;
  trailerPreviews: boolean;
  anilistClientId: string;
  autoSync: boolean;
  /** Fraction of an episode watched before it counts as watched (0.5 – 1). */
  syncThreshold: number;
  autoNext: boolean;
  titleLang: TitleLang;
}

export const defaultSettings: Settings = {
  showAdult: false,
  audio: 'sub',
  trailerPreviews: true,
  anilistClientId: '',
  autoSync: true,
  syncThreshold: 0.85,
  autoNext: true,
  titleLang: 'english',
};

export interface AniUser {
  id: number;
  name: string;
  avatar?: string;
  bannerImage?: string | null;
}

export interface SourceMapping {
  extId: string;
  itemId: string;
  title: string;
}

export interface WatchPos {
  t: number;
  d: number;
  at: number;
}

export interface AppState {
  settings: Settings;
  auth: { token: string; user: AniUser } | null;
  repos: string[];
  installed: Record<string, ExtMeta>;
  extSettings: Record<string, Record<string, string | boolean>>;
  /** key = `${mediaId}:${extId}` */
  mappings: Record<string, SourceMapping>;
  /** Preferred extension per anime, key = mediaId */
  preferredSource: Record<string, string>;
  /** Resume positions, key = `${mediaId}:${episode}` */
  watch: Record<string, WatchPos>;
}

let state: AppState;
const listeners = new Set<() => void>();

export async function initState() {
  const raw = await window.lumina.store.getAll();
  state = {
    settings: { ...defaultSettings, ...(raw.settings ?? {}) },
    auth: raw.auth ?? null,
    repos: raw.repos ?? [],
    installed: raw.installed ?? {},
    extSettings: raw.extSettings ?? {},
    mappings: raw.mappings ?? {},
    preferredSource: raw.preferredSource ?? {},
    watch: raw.watch ?? {},
  };
}

export const getState = () => state;

export function setState<K extends keyof AppState>(key: K, value: AppState[K], persist = true) {
  state = { ...state, [key]: value };
  listeners.forEach((l) => l());
  if (persist) void window.lumina.store.set(key, value);
}

export function updateSettings(patch: Partial<Settings>) {
  setState('settings', { ...state.settings, ...patch });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Select a slice of state. The selector must return an existing reference (no new objects). */
export function useAppState<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state));
}
