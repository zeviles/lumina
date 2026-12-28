// Types shared by the Electron main process, the Android bridge and the renderer.

export type Audio = 'sub' | 'dub';
/** What a source provides. "multi" extensions can do both. */
export type ContentType = 'anime' | 'manga' | 'multi';

/** One extension as listed in a repository's index.json. */
export interface ExtMeta {
  id: string;
  name: string;
  version: string;
  lang: string;
  /** anime (episodes + video streams), manga (chapters + page images) or multi. */
  type: ContentType;
  /** true = 18+ extension. Hidden unless "Show 18+ content" is on. */
  nsfw: boolean;
  icon?: string;
  description?: string;
  /** Absolute URL of the extension's script. */
  script: string;
  /** Hex SHA-256 of the script. When present, the download must match it. */
  sha256?: string;
  /** The repository URL this extension came from. */
  repo: string;
  repoName?: string;
  installedAt?: number;
  /** Set for entries from an Aniyomi/Mihon/Tachiyomi repository: `script` is an Android APK that Lumina can list but not run. */
  apk?: 'Aniyomi' | 'Mihon/Tachiyomi';
  /** Written for another app: run through its adapter (src/extRuntime). */
  format?: ForeignFormat;
  /** What the repository says about it that the adapter needs (the site's address, how its script is called…). */
  info?: Record<string, any>;
}
export type ForeignFormat = 'sora' | 'mangayomi' | 'miru' | 'seanime' | 'stremio';

export interface RepoResult {
  url: string;
  name: string;
  maintainer?: string;
  website?: string;
  icon?: string;
  version?: string;
  error?: string;
  /** Set when this is an Aniyomi/Mihon/Tachiyomi repository of Android APK plugins. */
  apk?: 'Aniyomi' | 'Mihon/Tachiyomi';
  extensions: ExtMeta[];
}

/** A title on a source. */
export interface ExtSearchItem {
  id: string;
  title: string;
  cover?: string;
  /** Headers needed to load the cover (e.g. auth for self-hosted servers). */
  coverHeaders?: Record<string, string>;
  year?: number;
  nsfw?: boolean;
}

/** Paged list result. Extensions may also return a plain array (= one page, no more). */
export interface ExtPage {
  items: ExtSearchItem[];
  hasNextPage: boolean;
}

export interface ExtDetails {
  id: string;
  title: string;
  cover?: string;
  coverHeaders?: Record<string, string>;
  banner?: string;
  description?: string;
  authors?: string[];
  studios?: string[];
  genres?: string[];
  status?: string;
  nsfw?: boolean;
}

export interface ExtFilter {
  key: string;
  label: string;
  type: 'select' | 'toggle' | 'text';
  options?: { value: string; label: string }[];
  /** What the source itself starts with, when that isn't its first choice or "off". */
  default?: string | boolean;
}

export interface ExtEpisode {
  id: string;
  number: number;
  title?: string;
  thumbnail?: string;
  /** Which audio versions this episode has. Omitted = unknown / both. */
  audio?: Audio[];
  season?: number;
  date?: number;
  /** Short plot summary of the episode. */
  summary?: string;
  /** From another source than the rest of the list (lib/mix.ts). */
  via?: string;
  /** Filler (non-canon) episode. */
  filler?: boolean;
}

export interface ExtChapter {
  id: string;
  number: number;
  title?: string;
  volume?: number;
  /** Release / scanlation group. */
  group?: string;
  /** From another source than the rest of the list (lib/mix.ts). */
  via?: string;
  /** Upload date, ms since epoch. */
  date?: number;
}

export interface ExtPageImage {
  url: string;
  headers?: Record<string, string>;
}

export interface ExtSubtitle {
  url: string;
  lang?: string;
  label?: string;
}

/** 'dual': both audios in one video. */
export type StreamAudio = Audio | 'dual';
export interface ExtStream {
  url: string;
  type: 'hls' | 'mp4';
  /** A DASH video (.mpd): played as HLS, see streamUrl in extensions.ts. */
  dash?: boolean;
  quality?: string;
  audio?: StreamAudio;
  /** Extra request headers (e.g. Referer) needed to load the stream. */
  headers?: Record<string, string>;
  subtitles?: ExtSubtitle[];
  /** The sound, when `url` has only the picture (soundTracks.ts). */
  audioTracks?: ExtSubtitle[];
  /** Opening / ending (and recap) times the source knows for this exact video, in seconds. */
  skips?: { type: 'op' | 'ed' | 'recap'; start: number; end: number }[];
}

export interface ExtSettingField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'toggle';
  placeholder?: string;
  /** A switch the extension has on until you turn it off. */
  default?: boolean;
}

export type DownloadStatus = 'queued' | 'downloading' | 'done' | 'error' | 'canceled';

export interface DownloadTask {
  id: string;
  mediaId: number;
  /** 'manga' for chapter downloads. Missing = anime (older downloads). */
  mediaType?: 'anime' | 'manga';
  title: string;
  /** Episode or chapter number. */
  episode: number;
  episodeTitle?: string;
  cover?: string;
  audio?: Audio;
  totalEpisodes?: number | null;
  kind: 'hls' | 'mp4' | 'images';
  status: DownloadStatus;
  progress: number;
  bytes: number;
  error?: string;
  /** File inside the task folder to play (index.m3u8 or video.mp4). */
  entry?: string;
  /** Chapter downloads: the page files in reading order. */
  pages?: string[];
  subtitles: { file: string; label?: string; lang?: string }[];
  createdAt: number;
  /** What the source calls this video's quality ("1080p"), when it says. */
  quality?: string;
  /** The tallest picture you allowed for it (0 or missing = the best there is). */
  maxHeight?: number;
  /** Where it came from, so a failed download can be retried with fresh links. */
  source?: DownloadSource;
  /** What the files on disk belong to (page count / playlist); a retry that differs starts clean. */
  resumeSig?: string;
}

export interface DownloadSource {
  extId: string;
  /** The source's title id. */
  itemId?: string;
  /** The episode or chapter id on the source. */
  unitId: string;
}

export interface DownloadRequest {
  mediaId: number;
  mediaType?: 'anime' | 'manga';
  title: string;
  episode: number;
  episodeTitle?: string;
  cover?: string;
  audio?: Audio;
  totalEpisodes?: number | null;
  /** Video download. */
  stream?: ExtStream;
  /** The episode's other servers (same audio), tried in this order when the first doesn't work. */
  others?: ExtStream[];
  /** Chapter download. */
  pages?: ExtPageImage[];
  /** Chapter download: keep the pages exactly as the source sends them (no smaller JPEG copies). */
  original?: boolean;
  /** Video download: nothing taller than this, to save space (0 = the best there is). */
  maxHeight?: number;
  source?: DownloadSource;
  /** Retry this existing download in place (its finished files are kept). */
  retryId?: string;
}
