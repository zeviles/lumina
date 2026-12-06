import { getState } from '../state';
import type { Audio, ExtEpisode, ExtMeta, ExtSearchItem, ExtStream } from '../types';
import type { Media } from './anilist';

export function callExt<T>(id: string, method: string, args: unknown[], audio?: Audio): Promise<T> {
  return window.lumina.ext.call(id, method, args, { audio: audio ?? getState().settings.audio });
}

export const searchSource = (id: string, query: string) => callExt<ExtSearchItem[]>(id, 'search', [query]);
export const sourceEpisodes = (id: string, itemId: string, audio?: Audio) =>
  callExt<ExtEpisode[]>(id, 'getEpisodes', [itemId], audio);
export const sourceStreams = (id: string, episodeId: string, audio?: Audio) =>
  callExt<ExtStream[]>(id, 'getStreams', [episodeId], audio);

/** Installed extensions the user may see (18+ ones hidden unless enabled). */
export function usableExtensions(installed: Record<string, ExtMeta>, showAdult: boolean): ExtMeta[] {
  return Object.values(installed)
    .filter((e) => showAdult || !e.nsfw)
    .sort((a, b) => Number(a.nsfw) - Number(b.nsfw) || a.name.localeCompare(b.name));
}

/** URL the player can load: goes through the main-process proxy, which adds headers and CORS. */
export async function playableUrl(url: string, headers?: Record<string, string>) {
  if (!/^https?:\/\//.test(url)) return url;
  const key = await window.lumina.net.register(headers ?? {});
  return `${window.lumina.proxyBase}?k=${key}&u=${encodeURIComponent(url)}`;
}

const qualityNum = (q?: string) => parseInt(q ?? '', 10) || 0;

export function sortStreams(streams: ExtStream[], audio: Audio): ExtStream[] {
  return [...streams].sort((a, b) => {
    const am = !a.audio || a.audio === audio ? 1 : 0;
    const bm = !b.audio || b.audio === audio ? 1 : 0;
    if (am !== bm) return bm - am;
    return qualityNum(b.quality) - qualityNum(a.quality);
  });
}

export const normalizeTitle = (t: string) =>
  t
    .toLowerCase()
    .replace(/\b(season|the|tv|dub|sub)\b/g, '')
    .replace(/[^a-z0-9]+/g, '');

export function autoMatch(results: ExtSearchItem[], media: Media): ExtSearchItem | undefined {
  const names = [media.title.english, media.title.romaji, media.title.userPreferred, ...(media.synonyms ?? [])]
    .filter(Boolean)
    .map((t) => normalizeTitle(t!));
  return results.find((r) => names.includes(normalizeTitle(r.title)));
}

export function compareVersions(a: string, b: string) {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export async function loadSubtitle(url: string, headers?: Record<string, string>): Promise<string> {
  const res = await fetch(await playableUrl(url, headers));
  let text = await res.text();
  if (!text.trimStart().startsWith('WEBVTT')) {
    text = 'WEBVTT\n\n' + text.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
  }
  return URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
}
