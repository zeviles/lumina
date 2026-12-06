import { useSyncExternalStore } from 'react';
import type { Audio, ExtMeta } from './types';

export type TitleLang = 'english' | 'romaji' | 'native';
export type MediaKind = 'anime' | 'manga';
export type ReaderMode = 'webtoon' | 'ltr' | 'rtl' | 'double';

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
  /** Anime or manga on Home / Browse / Library. */
  kind: MediaKind;

  // Content filters
  /** Genres / tags (lower case) hidden everywhere, e.g. "ecchi", "gore". */
  blockedTags: string[];
  /** Blur 18+ covers until hovered (when 18+ is shown). */
  blurAdult: boolean;
  /** SHA-256 of the PIN that guards the 18+ switch and hidden categories. Empty = no PIN. */
  pinHash: string;

  // Appearance
  glassOpacity: number; // 0.2 – 0.95
  blurRadius: number; // 0 – 40 px
  accentHue: number; // 0 – 360, default 277 (purple)
  accentSat: number; // 30 – 100 %
  oled: boolean;
  windowEffect: 'none' | 'acrylic' | 'mica';
  railCollapsed: boolean;

  // Player
  subScale: number;
  autoSkipIntro: boolean;
  scrubPreview: boolean;

  // Reader
  readerMode: ReaderMode;
  readerGap: number;
  readerContrast: number; // 1 – 1.6
  readerNight: number; // 0 – 1 (warm tint)
  readerCrop: boolean;
  readerPrefetch: number;
  /** Chapter counts as read at the last page. */
  readerSync: boolean;

  // Library updates
  autoCheckUpdates: boolean;

  // App updates
  /** Where new Lumina versions are published: a GitHub repo ("owner/repo") or a latest.json link. */
  updateFeed: string;
  /** Check for a new Lumina version on startup and every few hours. */
  appUpdateCheck: boolean;
}

export const defaultSettings: Settings = {
  showAdult: false,
  audio: 'sub',
  trailerPreviews: true,
  anilistClientId: '',
  autoSync: true,
  syncThreshold: 0.8,
  autoNext: true,
  titleLang: 'english',
  kind: 'anime',
  blockedTags: [],
  blurAdult: true,
  pinHash: '',
  glassOpacity: 0.55,
  blurRadius: 22,
  accentHue: 277,
  accentSat: 70,
  oled: false,
  windowEffect: 'none',
  railCollapsed: false,
  subScale: 1,
  autoSkipIntro: false,
  scrubPreview: true,
  readerMode: 'webtoon',
  readerGap: 0,
  readerContrast: 1,
  readerNight: 0,
  readerCrop: false,
  readerPrefetch: 4,
  readerSync: true,
  autoCheckUpdates: true,
  updateFeed: __UPDATE_FEED__,
  appUpdateCheck: true,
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

export interface Category {
  id: string;
  name: string;
  /** Hidden categories need the PIN to open. */
  hidden?: boolean;
}

/** A title saved to the local library (works without AniList, and for source-only titles). */
export interface LocalEntry {
  key: string; // 'al:<id>' or 'src:<extId>:<itemId>'
  kind: MediaKind;
  title: string;
  cover?: string;
  mediaId: number; // AniList id, or a negative id for source-only titles
  extId?: string;
  itemId?: string;
  status?: string; // RELEASING / FINISHED when known
  nsfw?: boolean;
  addedAt: number;
}

export interface HistoryItem {
  key: string; // `${mediaId}:${kind}`
  mediaId: number;
  kind: MediaKind;
  title: string;
  cover?: string;
  number: number; // episode / chapter
  label?: string;
  extId?: string;
  itemId?: string;
  at: number;
}

export interface PendingMutation {
  mediaId: number;
  patch: Record<string, unknown>;
  at: number;
}

export interface UpdateItem {
  key: string;
  mediaId: number;
  kind: MediaKind;
  title: string;
  cover?: string;
  count: number; // new items
  latest: number; // latest episode / chapter number
  extId: string;
  at: number;
}

export interface ReadPos {
  page: number;
  total: number;
  at: number;
}

export interface AppState {
  settings: Settings;
  auth: { token: string; user: AniUser } | null;
  repos: string[];
  installed: Record<string, ExtMeta>;
  disabledExts: string[];
  extSettings: Record<string, Record<string, string | boolean>>;
  /** key = `${mediaId}:${extId}` */
  mappings: Record<string, SourceMapping>;
  /** Preferred extension per title, key = mediaId */
  preferredSource: Record<string, string>;
  /** Resume positions, key = `${mediaId}:${episode}` */
  watch: Record<string, WatchPos>;
  /** Reader positions, key = `${mediaId}:${chapterId}` */
  readPos: Record<string, ReadPos>;
  /** Chapters read locally (when not tracked on AniList), key = mediaId */
  readLocal: Record<string, number>;
  categories: Category[];
  /** key = library key ('al:<id>' / 'src:..'), value = category ids */
  entryCategories: Record<string, string[]>;
  localLibrary: Record<string, LocalEntry>;
  history: HistoryItem[];
  pendingSync: PendingMutation[];
  /** Last known episode/chapter count per library key + source. */
  knownCounts: Record<string, number>;
  updates: UpdateItem[];
  lastUpdateCheck: number;
  /** A Lumina version the user chose to skip. */
  skippedAppVersion: string;
}

const DEFAULTS: Omit<AppState, 'settings' | 'auth'> = {
  repos: [],
  installed: {},
  disabledExts: [],
  extSettings: {},
  mappings: {},
  preferredSource: {},
  watch: {},
  readPos: {},
  readLocal: {},
  categories: [],
  entryCategories: {},
  localLibrary: {},
  history: [],
  pendingSync: [],
  knownCounts: {},
  updates: [],
  lastUpdateCheck: 0,
  skippedAppVersion: '',
};

/** Keys included in backups (never the AniList token). */
export const BACKUP_KEYS = Object.keys(DEFAULTS).filter((k) => k !== 'skippedAppVersion').concat('settings') as (keyof AppState)[];

let state: AppState;
const listeners = new Set<() => void>();

export async function initState() {
  const raw = await window.lumina.store.getAll();
  const s: any = { settings: { ...defaultSettings, ...(raw.settings ?? {}) }, auth: raw.auth?.token ? raw.auth : null };
  for (const [k, v] of Object.entries(DEFAULTS)) s[k] = raw[k] ?? v;
  state = s;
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

// ───────────── Helpers ─────────────

/** Stable negative id for titles that only exist on a source (not linked to AniList). */
export function sourceMediaId(extId: string, itemId: string): number {
  let h = 2166136261;
  for (const c of `${extId}\u0000${itemId}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return -((h >>> 1) || 1);
}

export function addHistory(item: Omit<HistoryItem, 'key' | 'at'>) {
  const key = `${item.mediaId}:${item.kind}`;
  const next = [{ ...item, key, at: Date.now() }, ...state.history.filter((h) => h.key !== key)].slice(0, 300);
  setState('history', next);
}
