import { shelveHistory } from './lib/shelf';
import { useSyncExternalStore } from 'react';
import { takeSpot } from './lib/spot';
import type { Audio, ExtMeta } from './types';

export type TitleLang = 'english' | 'romaji' | 'native';
export type MediaKind = 'anime' | 'manga';
/** Lumina's own AniList API client (redirect http://127.0.0.1:47561/callback). Used unless you set your own in Settings. */
export const BUILTIN_ANILIST_CLIENT = '59153';
export const aniClientId = () => (state?.settings.anilistClientId || '').trim() || BUILTIN_ANILIST_CLIENT;
/** Manga: read the original-language release or the English one (sources, covers). */
export type MangaLang = 'original' | 'english';
export type ReaderMode = 'webtoon' | 'ltr' | 'rtl' | 'vertical' | 'double';
/** Reading modes in the order the reader offers (and M cycles through) them. */
/** Back from the first page of a chapter (reader menu and Settings). */
export const READER_BACK_TO: { value: Settings['readerBackTo']; label: string }[] = [
  { value: 'page', label: 'One page' },
  { value: 'start', label: 'Chapter' },
  { value: 'stay', label: 'Stay' },
];
export const READER_BACK_BUTTON: { value: Settings['readerBackButton']; label: string }[] = [
  { value: 'close', label: 'Closes the reader' },
  { value: 'page', label: 'Goes back a page' },
];
export const READER_COLORS: { value: Settings['readerColor']; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'gray', label: 'Grey' },
  { value: 'invert', label: 'Inverted' },
];
export const READER_MODES: { value: ReaderMode; label: string; short: string; hint: string }[] = [
  { value: 'webtoon', label: 'Webtoon', short: 'Webtoon', hint: 'One long strip you scroll' },
  { value: 'ltr', label: 'Left to right', short: 'L → R', hint: 'Pages turn right, like comics' },
  { value: 'rtl', label: 'Right to left', short: 'R → L', hint: 'Pages turn left, like Japanese manga' },
  { value: 'vertical', label: 'Vertical pages', short: 'Vertical', hint: 'One page at a time, turned up and down' },
  { value: 'double', label: 'Two pages', short: '2 pages', hint: 'Side-by-side spreads, like a book' },
];
export type ReaderTapZones = 'normal' | 'reversed' | 'off';
export type ReaderBg = 'black' | 'gray' | 'white';
/** Going back from a chapter's first page: the last page of the one before, its start, or nothing. */
export type ReaderBackTo = 'page' | 'start' | 'stay';
export type ReaderColor = 'normal' | 'gray' | 'invert';
/** 'fast' shows small covers and little more, 'sharp' the best ones, 'auto' goes by the connection. */
export type CoverQuality = 'auto' | 'fast' | 'sharp';
/** A series' own reading preferences: they win over the defaults. */
export interface SeriesReaderPref {
  mode?: ReaderMode;
  /** Two pages: pairs start one page earlier (1-2, 3-4 instead of 1, 2-3, 4-5). */
  shift?: boolean;
}
/** How a page is sized in the paged layouts, before zoom. */
export type ReaderFit = 'screen' | 'width' | 'height';
/** A planned clean-up of this device's downloads. */
export interface DlSchedule {
  id: string;
  /** What goes: every download, or only episodes watched and chapters read to the end. */
  what: 'all' | 'watched';
  /** Once, or again every day / week / month after that. */
  repeat: 'once' | 'daily' | 'weekly' | 'monthly';
  /** When it runs next (ms since 1970). */
  at: number;
  /** Downloads marked Keep stay (and anything open or still downloading always does). */
  spareKept: boolean;
}

export interface Settings {
  showAdult: boolean;
  audio: Audio;
  /** english: in your language (contentLang; the name is from before there was a choice). original: as it came out. */
  mangaLang: MangaLang;
  /** Your language, for anime and manga alike: sources, Dub, subtitles (lib/lang.ts). Unset: English. */
  contentLang?: string;
  trailerPreviews: boolean;
  anilistClientId: string;
  autoSync: boolean;
  /** Fraction of an episode watched before it counts as watched (0.5 – 1). */
  syncThreshold: number;
  autoNext: boolean;
  /** After an episode is watched, download this many of the next ones on Wi-Fi (0 = off). */
  autoDownloadNext: number;
  /** Delete downloads this many days after they were watched or read to the end (0 = right away, -1 = off). */
  dlCleanDays: number;
  /** Manga downloads keep the source's own page files instead of smaller JPEG copies. */
  dlOriginalPages: boolean;
  /** The tallest picture episodes download in (0 = the best there is). */
  dlMaxHeight: number;
  /** Queued titles only download on Wi-Fi. */
  dlWifiOnly: boolean;
  /**
   * Downloads you paused continue by themselves (at the next start, when back online, and when the series queue or
   * "download the next episodes" reaches them). Off: a paused download waits for Continue.
   */
  dlAutoResume?: boolean;
  /** Planned clean-ups of this device's downloads (see downloadRules.ts). */
  dlSchedule?: DlSchedule[];
  titleLang: TitleLang;
  /** Anime or manga on Home / Browse / Library. */
  kind: MediaKind;

  // Content filters
  /** Genres / tags (lower case) hidden everywhere, e.g. "ecchi", "gore". */
  blockedTags: string[];
  /** Sources whose watching / reading is kept out of History (private). */
  historyHiddenExts: string[];
  coverQuality: CoverQuality;
  /** MB kept for covers on this device. */
  coverSpace: number;
  /** Blur 18+ covers until hovered (when 18+ is shown). */
  blurAdult: boolean;
  /** Set once blurAdult was turned off by the 0.7.0 migration (18+ covers show when 18+ is on). */
  blurAdultV2?: boolean;
  /** Sources page: show all titles and sources, only general ones, or only 18+ ones (while 18+ is on). */
  sourceAdultFilter: 'all' | 'safe' | 'adult';
  /** Fraction of a chapter's pages read before it counts as read (0.5 – 1). */
  readThreshold: number;
  /** Sync installed extensions and repositories through your AniList account. */
  aniCloudSync: boolean;
  /** SHA-256 of the PIN that guards the 18+ switch and hidden categories. Empty = no PIN. */
  pinHash: string;

  // Appearance
  accentHue: number; // 0 – 360, default 277 (purple)
  accentSat: number; // 30 – 100 %
  oled: boolean;
  railCollapsed: boolean;

  // Player
  subScale: number;
  /** Line subtitle files up with the voices by itself (subSync.ts). */
  subAutoSync: boolean;
  /** Dub: write the subtitles down from the voices (src/voice), or show the source's translation. */
  dubSubs: 'voices' | 'source';
  /** On for everyone once, when the speech model came with the app (1.0.19). */
  dubSubsV2?: boolean;
  /** Translated signs and menus: where they are in the picture, small at the top, or not at all. */
  signs?: 'place' | 'small' | 'off';
  /** Read and translate foreign text in the picture when no file does. Unset: always on a PC, when paused on a phone. */
  readSigns?: 'always' | 'paused' | 'off';
  /** How subtitle lines come in (ease-out) and leave (ease-in). */
  subAnim?: import('./lib/subStyle').SubAnim;
  subFont?: import('./lib/subStyle').SubFont;
  subColor?: string;
  subLook?: import('./lib/subStyle').SubLook;
  /** Servers and versions that say they are uncensored (or from the Blu-ray) first. Unset = on. */
  uncut?: boolean;
  /** Who is speaking, when the subtitles say so: the name above the line (unset), the line in their colour, or nothing. */
  subWho?: 'name' | 'color' | 'off';
  /** Theme id from lib/themes, or 'custom'. */
  theme?: string;
  bgStyle?: import('./lib/themes').BgStyle;
  /** Your own background (the file itself is kept on this device only). */
  bgMedia?: { name: string; video: boolean; at: number } | null;
  /** Blur of your own background, px. */
  bgBlur?: number;
  /** Darken your own background by its brightness; off: by bgDim (0 – 0.9). */
  bgAutoDim?: boolean;
  bgDim?: number;

  bgMotion?: boolean;
  customTheme?: { c: [string, string, string, string]; base: string };
  /** Desktop: closing the window keeps Lumina (and device sync) running in the tray. */
  closeToTray?: boolean;
  /** Windows: Lumina starts in the tray when you sign in, so this PC is in sync without opening it. */
  startWithPc?: boolean;
  /** Put new library titles into the categories their names fit (see autoSort.ts). */
  autoCategories?: boolean;
  /** Interface text size, 0.85 – 1.2. */
  uiScale?: number;
  scrubPreview: boolean;
  /** Pictures, names and summaries of episodes you haven't watched stay hidden. */
  hideSpoilers: boolean;
  /** Home's rows: order, hidden, folded and added ones (lib/homeRows.ts). */
  homeRows?: import('./lib/homeRows').HomeRowPrefs;
  /** Greeting, memories and small celebrations. Unset = on. */
  friendly?: boolean;
  /** What you want to watch or read in a week. */
  weekGoal?: import('./lib/friendly').Goal;
  /** "Remind me" (lib/reminders.ts), by AniList id. */
  reminders?: Record<number, import('./lib/reminders').Reminder>;
  /** "There are parts before this one": put away for these titles, and when. */
  startHints?: Record<number, number>;
  /** Asks whether you're still there after a long run of episodes that started by themselves. Unset = on. */
  stillThere?: boolean;
  /** Titles Home doesn't show, and since when. */
  notInterested?: Record<number, number>;
  /** How big covers are in rows and lists. */
  coverSize?: 'normal' | 'large' | 'huge';
  /** Episodes of an anime: with pictures, or numbers only. */
  epView?: 'list' | 'grid';
  /** Taken off Continue watching / reading: title and when. Watching or reading it again brings it back. */
  contHidden?: Record<number, number>;

  // Reader
  readerMode: ReaderMode;
  readerGap: number;
  readerContrast: number; // 1 – 1.6
  readerNight: number; // 0 – 1 (warm tint)
  readerCrop: boolean;
  readerPrefetch: number;
  readerFit: ReaderFit;
  /** Webtoon: the widest a page gets, in px (the window is the other limit). */
  readerWidth: number;
  /** Webtoon auto-scroll speed, px per second. */
  readerAutoSpeed: number;
  /** Open chapters whose pages are long strips in Webtoon mode (when the series has no mode of its own). */
  readerAutoDetect: boolean;
  readerTapZones: ReaderTapZones;
  readerBackTo: ReaderBackTo;
  /** The phone's (or mouse's) back button while reading: closes the reader, or goes back a page. */
  readerBackButton: 'close' | 'page';
  /** Android: the volume keys turn pages. */
  readerVolumeKeys: boolean;
  /** 0.3 – 1. */
  readerBright: number;
  readerColor: ReaderColor;
  readerBg: ReaderBg;
  /** Keep a small page number on screen while the controls are hidden. */
  readerPageNum: boolean;
  /** Webtoon: go on to the next chapter by itself at the end of one. */
  readerAutoNext: boolean;
  /** Set once readerAutoNext was switched on by the 0.5.4 migration. */
  readerAutoNextV2?: boolean;
  /** Chapter counts as read at the last page. */
  readerSync: boolean;

  // Library updates
  autoCheckUpdates: boolean;
  /** Install newer versions of installed extensions from their repositories automatically. */
  autoUpdateExts: boolean;

  // App updates
  /** Where new Lumina versions are published: a GitHub repo ("owner/repo") or a latest.json link. */
  updateFeed: string;
  /** Your own sync relay (relay-worker/), used first, alongside the public ones. Empty = public relays only. */
  ownRelay?: string;
  /** Check for a new Lumina version on startup and every few hours. */
  appUpdateCheck: boolean;
  /** Incognito: nothing watched or read is saved (history, resume spots, AniList progress, recommendations). */
  incognito: boolean;
  /** Your name in watch parties when not logged in to AniList. */
  partyName: string;
  /** Your profile picture (a character, a pet, your own picture). Empty: your AniList avatar. */
  profilePic?: string;
  /** Library tabs you chose to hide (e.g. "st:DROPPED", "saved"). */
  hiddenLibraryTabs: string[];
}

export const defaultSettings: Settings = {
  incognito: false,
  partyName: "",
  hiddenLibraryTabs: [],
  showAdult: false,
  audio: 'sub',
  mangaLang: 'english',
  trailerPreviews: true,
  anilistClientId: '',
  autoSync: true,
  syncThreshold: 0.8,
  autoNext: true,
  autoDownloadNext: 0,
  dlCleanDays: -1,
  dlOriginalPages: true,
  dlMaxHeight: 0,
  dlWifiOnly: true,
  dlAutoResume: false,
  titleLang: 'english',
  kind: 'anime',
  blockedTags: [],
  historyHiddenExts: [],
  coverQuality: 'auto',
  coverSpace: 150,
  blurAdult: false,
  blurAdultV2: true,
  dubSubs: 'voices',
  dubSubsV2: true,
  sourceAdultFilter: 'all',
  readThreshold: 1,
  aniCloudSync: true,
  pinHash: '',
  accentHue: 277,
  accentSat: 70,
  oled: false,
  railCollapsed: false,
  subScale: 1,
  subAutoSync: true,
  scrubPreview: true,
  hideSpoilers: false,
  readerMode: 'webtoon',
  readerGap: 0,
  readerContrast: 1,
  readerNight: 0,
  readerCrop: false,
  readerPrefetch: 4,
  readerFit: 'screen',
  readerWidth: 900,
  readerAutoSpeed: 120,
  readerAutoDetect: true,
  readerTapZones: 'normal',
  readerBackTo: 'page',
  readerBackButton: 'close',
  readerVolumeKeys: false,
  readerBright: 1,
  readerColor: 'normal',
  readerBg: 'black',
  readerPageNum: true,
  readerAutoNext: true,
  readerAutoNextV2: true,
  readerSync: true,
  autoCheckUpdates: true,
  autoUpdateExts: true,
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
  /** You picked it by hand: never replaced or let go by Lumina itself. */
  by?: 'you';
}

export interface WatchPos {
  /** Seconds into the episode. */
  t: number;
  /** Episode length in seconds. */
  d: number;
  /** When this spot was saved (ms). */
  at: number;
  /** Watched to the end (past the "counts as watched" mark). Never cleared by syncing. */
  c?: 1;
  /**
   * The save this one follows on from: the time of the copy this device knew when it saved. Another device's
   * copy saved at or before `b` is older news (this one wins even if it is behind it, e.g. after rewinding).
   */
  b?: number;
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
  /** Which list it is in (Watching, Plan to watch…) when not using AniList. */
  list?: import('./lib/anilist').ListStatus;
  nsfw?: boolean;
  addedAt: number;
  /** Last time its list changed (newest wins when devices sync). */
  changedAt?: number;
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
  /** Made by watching or reading (not by hand): only ever moves AniList forward. */
  auto?: boolean;
  /** Put on the list without knowing whether it is on it already: then it stays as it is there. */
  add?: boolean;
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
  /** The title on that source: opens one that isn't on AniList. Missing on updates found before 1.0.21. */
  itemId?: string;
  at: number;
}

export interface ReadPos {
  page: number;
  total: number;
  at: number;
  /** How far down that page you were, 0 – 1: the point a third of the way down the screen. */
  y?: number;
  /** Same as WatchPos.b: the save this one follows on from. */
  b?: number;
}

/** A title waiting to be downloaded, one by one (links are only asked for when their turn comes). */
export interface SeriesJob {
  /** "<mediaId>:<kind>", like the groups on the Downloads page. */
  key: string;
  mediaId: number;
  kind: MediaKind;
  title: string;
  cover?: string;
  total?: number | null;
  audio?: 'sub' | 'dub';
  /** Nothing taller than this (0 = the best there is). */
  maxHeight?: number;
  /** Only what comes after this episode or chapter. */
  after: number;
  /** Where it comes from; looked up when its turn comes if it isn't known. */
  extId?: string;
  itemId?: string;
  /** What is still to start. Missing until the source's list is here. */
  units?: { id: string; number: number; title?: string; audio?: ('sub' | 'dub')[] }[];
  /** How many there were in all. */
  count?: number;
  failed: number[];
  /** What went wrong last, while it waits to try again. */
  note?: string;
  /** Stopped, and why ('' = you did). */
  paused?: string;
}

/** What should happen to one download by itself. */
export interface DownloadRule {
  /** Delete it at this time (ms). */
  deleteAt?: number;
  /** Never clean it up automatically after it was watched or read. */
  keep?: true;
}

export interface VideoShare {
  id: string;
  /** Empty for a picture. */
  link: string;
  caption: string;
  at: number;
  titles: { id: number; kind: MediaKind; title: string; cover?: string }[];
}

export interface AppState {
  settings: Settings;
  auth: { token: string; user: AniUser } | null;
  repos: string[];
  installed: Record<string, ExtMeta>;
  disabledExts: string[];
  /** Extensions replaced on this device because they don't work here. Never synced: they may work on your others. */
  offHere: string[];
  extSettings: Record<string, Record<string, string | boolean>>;
  /** key = `${mediaId}:${extId}` */
  mappings: Record<string, SourceMapping>;
  /** Preferred extension per title, key = mediaId */
  preferredSource: Record<string, string>;
  /** Titles whose source you chose yourself (Auto leaves them alone), key = mediaId */
  manualSource: Record<string, boolean>;
  /** Resume positions, key = `${mediaId}:${episode}` */
  watch: Record<string, WatchPos>;
  /** Reader positions, key = `${mediaId}:${chapterId}` */
  readPos: Record<string, ReadPos>;
  /** Chapters read locally (when not tracked on AniList), key = mediaId */
  readLocal: Record<string, number>;
  /** Episodes watched locally (the furthest one), key = mediaId. Kept with or without AniList. */
  watchLocal: Record<string, number>;
  /** Preferred reading mode per series, key = mediaId */
  readerSeries: Record<string, SeriesReaderPref>;
  categories: Category[];
  /** key = library key ('al:<id>' / 'src:..'), value = category ids */
  entryCategories: Record<string, string[]>;
  localLibrary: Record<string, LocalEntry>;
  /** Videos shared to Lumina, newest first (lib/share.ts). */
  videoShares: VideoShare[];
  history: HistoryItem[];
  /** How long you watched and read, per device, day and title (lib/diary.ts). */
  diary: import('./lib/diary').Diary;
  pendingSync: PendingMutation[];
  /** Last known episode/chapter count per library key + source. */
  knownCounts: Record<string, number>;
  /** What AniList says you finished, for downloaded titles: known while offline too (see offlineProgress.ts). */
  aniSeen: Record<string, number>;
  updates: UpdateItem[];
  /** Scheduled deletions and kept downloads of this device, key = download id. */
  downloadRules: Record<string, DownloadRule>;
  downloadQueue: SeriesJob[];
  lastUpdateCheck: number;
  /** The last look at the reminders (lib/reminders.ts). */
  remindersAt: number;
  /** A Lumina version the user chose to skip. */
  skippedAppVersion: string;
  /** The Lumina version an update was started for (checked at the next start: did it install?). */
  pendingAppUpdate: string;
  /** The AniList account last logged in on this device, for one-click "Continue as …". */
  lastAniUser: AniUser | null;
  /**
   * When each synced setting / source match was last changed on this device or the one it came from
   * ("s:<setting>", "m:<mappingKey>", "p:<mediaId>", "a:<mediaId>" Auto / Manual, "r:<mediaId>" reading mode,
   * "d:<extension>" turned off, "x:<extension>\n<setting>", "c:<category>", "e:<libraryKey>" its categories,
   * "o:<repo>" / "i:<extension>" added by hand). Device sync keeps the newest change.
   * With "-" in front ("-l:<libraryKey>", "-h:<historyKey>", "-c:", "-o:", "-i:"): when it was removed by hand, so
   * syncing doesn't bring it back.
   */
  syncStamps: Record<string, number>;
}

const DEFAULTS: Omit<AppState, 'settings' | 'auth'> = {
  repos: [],
  installed: {},
  disabledExts: [],
  offHere: [],
  extSettings: {},
  mappings: {},
  preferredSource: {},
  manualSource: {},
  watch: {},
  readPos: {},
  readLocal: {},
  watchLocal: {},
  readerSeries: {},
  categories: [],
  entryCategories: {},
  localLibrary: {},
  videoShares: [],
  history: [],
  diary: {},
  pendingSync: [],
  knownCounts: {},
  aniSeen: {},
  updates: [],
  downloadRules: {},
  downloadQueue: [],
  lastUpdateCheck: 0,
  remindersAt: 0,
  skippedAppVersion: '',
  pendingAppUpdate: '',
  lastAniUser: null,
  syncStamps: {},
};

/** Keys included in backups (never the AniList token). */
export const BACKUP_KEYS = Object.keys(DEFAULTS).filter((k) => k !== 'skippedAppVersion' && k !== 'pendingAppUpdate' && k !== 'lastAniUser' && k !== 'aniSeen' && k !== 'syncStamps' && k !== 'downloadRules' && k !== 'downloadQueue' && k !== 'offHere').concat('settings') as (keyof AppState)[];

let state: AppState;
const listeners = new Set<() => void>();

export async function initState() {
  const raw = await window.lumina.store.getAll();
  const s: any = { settings: { ...defaultSettings, ...(raw.settings ?? {}) }, auth: raw.auth?.token ? raw.auth : null };
  // Where updates come from is built in. (Until 1.0.19 it could be changed, and mistyped.)
  s.settings.updateFeed = defaultSettings.updateFeed;
  // 0.5.4: finishing a chapter goes straight on to the next one by default.
  if (!raw.settings?.readerAutoNextV2) s.settings = { ...s.settings, readerAutoNext: true, readerAutoNextV2: true };
  // 0.7.0: with 18+ on, adult covers show plainly (blurring stays available in Settings).
  if (!raw.settings?.blurAdultV2) s.settings = { ...s.settings, blurAdult: false, blurAdultV2: true };
  // 1.0.19: the speech model is part of the app, so subtitles that say what the Dub says are the default.
  if (!raw.settings?.dubSubsV2) s.settings = { ...s.settings, dubSubs: 'voices', dubSubsV2: true };
  // Incognito ends with the app, as in a browser (see lib/incognito.ts).
  if (s.settings.incognito) {
    s.settings = { ...s.settings, incognito: false };
    endedIncognito = true;
    void window.lumina.store.set('settings', s.settings);
  }
  for (const [k, v] of Object.entries(DEFAULTS)) s[k] = raw[k] ?? v;
  takeSpot(raw.spot, s);
  // 0.8.5: settings changed before they were synced count as old changes (any newer one on another device wins).
  if (!raw.syncStamps) {
    const stamps: Record<string, number> = {};
    for (const [k, v] of Object.entries(s.settings)) if (JSON.stringify(v) !== JSON.stringify((defaultSettings as any)[k])) stamps['s:' + k] = 1;
    s.syncStamps = stamps;
    void window.lumina.store.set('syncStamps', stamps);
  }
  // What was taken off History long ago: no device still has it. (The recaps leave it out too, so it's known for two years.)
  const old = Object.entries(s.syncStamps as Record<string, number>).filter(([k, at]) => k.startsWith('-h:') && at < Date.now() - 800 * 24 * 3600_000);
  if (old.length) {
    s.syncStamps = { ...s.syncStamps };
    for (const [k] of old) delete s.syncStamps[k];
  }
  // 0.9.9: the PIN syncs too. Devices without one get it, so a switch it guards is guarded everywhere.
  if (s.settings.pinHash && !s.syncStamps['s:pinHash']) {
    s.syncStamps = { ...s.syncStamps, 's:pinHash': 1 };
    void window.lumina.store.set('syncStamps', s.syncStamps);
  }
  // Remember who's logged in, for one-click "Continue as …" if the login is ever lost.
  if (s.auth?.user && !s.lastAniUser) {
    s.lastAniUser = s.auth.user;
    void window.lumina.store.set('lastAniUser', s.auth.user);
  }
  state = s;
}

export const getState = () => state;
let endedIncognito = false;
/** Incognito was on when the app was closed, and this start ended it. */
export const incognitoEnded = () => endedIncognito;

/**
 * Settings that belong to one device and are never synced to the others: the text size and sidebar (screens
 * differ), your own background's file (it stays on the device), Incognito, what happens to this device's downloads, and what the app itself keeps track of.
 */
export const DEVICE_SETTINGS: (keyof Settings)[] = ['railCollapsed', 'uiScale', 'coverSize', 'anilistClientId', 'updateFeed', 'startWithPc', 'blurAdultV2', 'readerAutoNextV2', 'bgMedia', 'dlCleanDays', 'dlOriginalPages', 'dlMaxHeight', 'dlWifiOnly', 'dlAutoResume', 'dlSchedule', 'coverSpace', 'coverQuality', 'dubSubs', 'dubSubsV2', 'incognito'];
/** Off while device sync writes what another device sent (that keeps its own times). */
let stamping = true;
export function withoutStamps(fn: () => void) {
  stamping = false;
  try {
    fn();
  } finally {
    stamping = true;
  }
}
function stampChanges(prefix: string, before: Record<string, unknown>, after: Record<string, unknown>, skip: string[] = []) {
  const now = Date.now();
  // Always later than the change it replaces, even when that one came from a device whose clock runs ahead.
  const at = (k: string) => Math.max(now, (state.syncStamps[k] ?? 0) + 1);
  let stamps: Record<string, number> | null = null;
  for (const k of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
    if (skip.includes(k) || before?.[k] === after?.[k]) continue;
    if (JSON.stringify(before?.[k]) === JSON.stringify(after?.[k])) continue;
    (stamps ??= { ...state.syncStamps })[prefix + k] = at(prefix + k);
  }
  if (stamps) {
    state = { ...state, syncStamps: stamps };
    void window.lumina.store.set('syncStamps', stamps);
  }
}

/** Notes when something was added or removed by hand ("-…" keys, see AppState.syncStamps). */
export function stampNow(...keys: string[]) {
  const stamps = { ...state.syncStamps };
  for (const k of keys) stamps[k] = Math.max(Date.now(), (stamps[k] ?? 0) + 1);
  state = { ...state, syncStamps: stamps };
  void window.lumina.store.set('syncStamps', stamps);
}
const byId = (list: Category[] = []) => Object.fromEntries(list.map((c) => [c.id, c]));

/** A list as { item: true }, so adding and removing one are both changes with a time. */
export const asFlags = (list: string[] = []): Record<string, true> => Object.fromEntries(list.map((x) => [x, true as const]));
/** Passwords and tokens in extension settings never leave the device. */
export const isSecretSetting = (k: string) => /pass|token|secret|cookie|key|session|auth/i.test(k);
/** Extension settings as { "<extension>\n<setting>": value }. */
export function flatExtSettings(all: AppState['extSettings'] = {}): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const [id, v] of Object.entries(all)) for (const [k, x] of Object.entries(v ?? {})) if (!isSecretSetting(k)) out[`${id}\n${k}`] = x;
  return out;
}

export function setState<K extends keyof AppState>(key: K, value: AppState[K], persist = true) {
  if (stamping && state) {
    if (key === 'settings') stampChanges('s:', state.settings as any, value as any, DEVICE_SETTINGS);
    else if (key === 'mappings') stampChanges('m:', state.mappings, value as any);
    else if (key === 'preferredSource') stampChanges('p:', state.preferredSource, value as any);
    else if (key === 'manualSource') stampChanges('a:', state.manualSource, value as any);
    else if (key === 'readerSeries') stampChanges('r:', state.readerSeries, value as any);
    else if (key === 'disabledExts') stampChanges('d:', asFlags(state.disabledExts), asFlags(value as string[]));
    else if (key === 'entryCategories') stampChanges('e:', state.entryCategories, value as any);
    else if (key === 'categories') stampChanges('c:', byId(state.categories), byId(value as any));
    else if (key === 'extSettings') stampChanges('x:', flatExtSettings(state.extSettings), flatExtSettings(value as any));
  }
  state = { ...state, [key]: value };
  listeners.forEach((l) => l());
  if (persist) void window.lumina.store.set(key, value);
}

/**
 * Writes these keys to disk right away (desktop: before returning). For the last save when the window closes or
 * the app goes to the background, when an ordinary save might not finish.
 */
export function persistNow(...keys: (keyof AppState)[]) {
  for (const k of keys) {
    try {
      if (window.lumina.store.setNow) window.lumina.store.setNow(k, state[k]);
      else void window.lumina.store.set(k, state[k]);
    } catch {
      void window.lumina.store.set(k, state[k]);
    }
  }
}

/** The furthest episode watched on this device (kept with or without AniList, synced to your other devices). */
export function markWatchedLocal(mediaId: number, episode: number) {
  if (isIncognito() || !(episode > 0)) return;
  const cur = state.watchLocal[mediaId] ?? 0;
  if (Math.floor(episode) > cur) setState('watchLocal', { ...state.watchLocal, [mediaId]: Math.floor(episode) });
}

/**
 * The furthest episode of a show watched on this device or your others: the local mark, plus any resume spot
 * that is marked watched or past the "counts as watched" point (saves from before the local mark existed).
 */
export function watchedUpTo(s: AppState, mediaId: number): number {
  let max = s.watchLocal?.[mediaId] ?? 0;
  const prefix = `${mediaId}:`;
  for (const [k, w] of Object.entries(s.watch)) {
    if (!k.startsWith(prefix) || !w) continue;
    const ep = Number(k.slice(prefix.length));
    if (ep > max && (w.c || (w.d > 0 && w.t / w.d >= s.settings.syncThreshold))) max = Math.floor(ep);
  }
  return max;
}

/** Turned off, on all your devices or only on this one. */
export const isExtOff = (s: Pick<AppState, 'disabledExts' | 'offHere'>, id: string) => s.disabledExts.includes(id) || s.offHere.includes(id);

export function updateSettings(patch: Partial<Settings>) {
  setState('settings', { ...state.settings, ...patch });
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
/** Calls `l` after every state change. Returns the unsubscribe function. */
export const subscribeState = (l: () => void) => subscribe(l);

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

/** True while Incognito is on: watching and reading leave no trace. */
export const isIncognito = () => !!state.settings.incognito;

/** Takes titles off History, here and on your other devices. */
export function removeHistory(which: (h: HistoryItem) => boolean) {
  const gone = state.history.filter(which);
  if (!gone.length) return;
  stampNow(...gone.map((h) => '-h:' + h.key));
  setState('history', state.history.filter((h) => !which(h)));
}

export function addHistory(item: Omit<HistoryItem, 'key' | 'at'>) {
  // Private sources never show up in History.
  if (item.extId && (state.settings.historyHiddenExts ?? []).includes(item.extId)) return;
  if (isIncognito()) return shelveHistory(item);
  const key = `${item.mediaId}:${item.kind}`;
  const next = [{ ...item, key, at: Date.now() }, ...state.history.filter((h) => h.key !== key)].slice(0, 300);
  setState('history', next);
}
