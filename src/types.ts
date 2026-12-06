// Types shared by the Electron main process and the renderer.

export type Audio = 'sub' | 'dub';

/** One extension as listed in a repository's index.json. */
export interface ExtMeta {
  id: string;
  name: string;
  version: string;
  lang: string;
  /** true = 18+ extension. Hidden unless "Show 18+ content" is on. */
  nsfw: boolean;
  icon?: string;
  description?: string;
  /** Absolute URL of the extension's script. */
  script: string;
  /** The repository URL this extension came from. */
  repo: string;
  repoName?: string;
  installedAt?: number;
}

export interface RepoResult {
  url: string;
  name: string;
  error?: string;
  extensions: ExtMeta[];
}

export interface ExtSearchItem {
  id: string;
  title: string;
  cover?: string;
  year?: number;
}

export interface ExtEpisode {
  id: string;
  number: number;
  title?: string;
  thumbnail?: string;
  /** Which audio versions this episode has. Omitted = unknown / both. */
  audio?: Audio[];
}

export interface ExtSubtitle {
  url: string;
  lang?: string;
  label?: string;
}

export interface ExtStream {
  url: string;
  type: 'hls' | 'mp4';
  quality?: string;
  audio?: Audio;
  /** Extra request headers (e.g. Referer) needed to load the stream. */
  headers?: Record<string, string>;
  subtitles?: ExtSubtitle[];
}

export interface ExtSettingField {
  key: string;
  label: string;
  type: 'text' | 'password' | 'toggle';
  placeholder?: string;
}

export type DownloadStatus = 'queued' | 'downloading' | 'done' | 'error' | 'canceled';

export interface DownloadTask {
  id: string;
  mediaId: number;
  title: string;
  episode: number;
  episodeTitle?: string;
  cover?: string;
  audio?: Audio;
  totalEpisodes?: number | null;
  kind: 'hls' | 'mp4';
  status: DownloadStatus;
  progress: number;
  bytes: number;
  error?: string;
  /** File inside the task folder to play (index.m3u8 or video.mp4). */
  entry?: string;
  subtitles: { file: string; label?: string; lang?: string }[];
  createdAt: number;
}

export interface DownloadRequest {
  mediaId: number;
  title: string;
  episode: number;
  episodeTitle?: string;
  cover?: string;
  audio?: Audio;
  totalEpisodes?: number | null;
  stream: ExtStream;
}
