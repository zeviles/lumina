import { useSyncExternalStore } from 'react';
import { getState } from '../state';
import type {
  Audio,
  ContentType,
  ExtChapter,
  ExtDetails,
  ExtEpisode,
  ExtFilter,
  ExtMeta,
  ExtPage,
  ExtPageImage,
  ExtSearchItem,
  ExtStream,
} from '../types';
import type { Media } from './anilist';

// ───────────── Error log (per extension, newest first) ─────────────
export interface ExtLogEntry {
  at: number;
  method: string;
  args: string;
  error: string;
}
const LOG_KEY = 'lumina.extlog';
let extLog: Record<string, ExtLogEntry[]> = (() => {
  try {
    return JSON.parse(localStorage.getItem(LOG_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
const logListeners = new Set<() => void>();
function logError(id: string, method: string, args: unknown[], error: string) {
  const entry = { at: Date.now(), method, args: JSON.stringify(args).slice(0, 200), error };
  extLog = { ...extLog, [id]: [entry, ...(extLog[id] ?? [])].slice(0, 50) };
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(extLog));
  } catch {
    /* storage full: ignore */
  }
  logListeners.forEach((l) => l());
}
export function clearExtLog(id: string) {
  extLog = { ...extLog, [id]: [] };
  localStorage.setItem(LOG_KEY, JSON.stringify(extLog));
  logListeners.forEach((l) => l());
}
export const useExtLog = (id: string) =>
  useSyncExternalStore(
    (l) => (logListeners.add(l), () => logListeners.delete(l)),
    () => extLog[id] ?? EMPTY,
  );
const EMPTY: ExtLogEntry[] = [];

// ───────────── Health (last 10 call results per extension) ─────────────
export type ExtHealth = 'unknown' | 'ok' | 'unstable' | 'down';
const HEALTH_KEY = 'lumina.exthealth';
let outcomes: Record<string, boolean[]> = (() => {
  try {
    return JSON.parse(localStorage.getItem(HEALTH_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
const healthListeners = new Set<() => void>();
function recordOutcome(id: string, ok: boolean) {
  const prev = outcomes[id] ?? [];
  // Avoid re-rendering on every successful call of a healthy source.
  if (ok && prev.length >= 10 && prev.every(Boolean)) return;
  outcomes = { ...outcomes, [id]: [ok, ...prev].slice(0, 10) };
  try {
    localStorage.setItem(HEALTH_KEY, JSON.stringify(outcomes));
  } catch {
    /* storage full: ignore */
  }
  healthListeners.forEach((l) => l());
}
/** down: the last 3 calls failed. unstable: 3+ of the last 10 failed. */
export function healthOf(id: string): ExtHealth {
  const o = outcomes[id] ?? [];
  if (!o.length) return 'unknown';
  if (o.length >= 3 && o.slice(0, 3).every((x) => !x)) return 'down';
  if (o.filter((x) => !x).length >= 3) return 'unstable';
  return 'ok';
}
export const useExtHealth = (id: string) =>
  useSyncExternalStore(
    (l) => (healthListeners.add(l), () => healthListeners.delete(l)),
    () => healthOf(id),
  );

// ───────────── Calls ─────────────
export async function callExt<T>(id: string, method: string, args: unknown[], audio?: Audio): Promise<T> {
  const tracked = !method.startsWith('__');
  try {
    const r = await window.lumina.ext.call(id, method, args, { audio: audio ?? getState().settings.audio });
    if (tracked) recordOutcome(id, true);
    return r;
  } catch (e: any) {
    const msg = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    logError(id, method, args, msg);
    if (tracked) recordOutcome(id, false);
    throw new Error(msg);
  }
}

function toPage(r: unknown): ExtPage {
  if (Array.isArray(r)) return { items: r as ExtSearchItem[], hasNextPage: false };
  const o = (r ?? {}) as Partial<ExtPage>;
  return { items: Array.isArray(o.items) ? o.items : [], hasNextPage: !!o.hasNextPage };
}

export const searchSourcePage = async (id: string, query: string, page = 1, filters: Record<string, unknown> = {}) =>
  toPage(await callExt(id, 'search', [query, page, filters]));
export const searchSource = async (id: string, query: string) => (await searchSourcePage(id, query)).items;
export const popularPage = async (id: string, page = 1) => toPage(await callExt(id, 'getPopular', [page]));
export const latestPage = async (id: string, page = 1) => toPage(await callExt(id, 'getLatest', [page]));
export const sourceFilters = (id: string) => callExt<ExtFilter[]>(id, 'getFilters', []).catch(() => [] as ExtFilter[]);
export const sourceDetails = (id: string, itemId: string) => callExt<ExtDetails>(id, 'getDetails', [itemId]);
export const sourceEpisodes = (id: string, itemId: string, audio?: Audio) =>
  callExt<ExtEpisode[]>(id, 'getEpisodes', [itemId], audio);
export const sourceChapters = (id: string, itemId: string) => callExt<ExtChapter[]>(id, 'getChapters', [itemId]);
export const sourcePages = (id: string, chapterId: string) => callExt<ExtPageImage[]>(id, 'getPages', [chapterId]);

/** Which optional methods an installed extension implements (cached). */
const methodCache = new Map<string, Promise<string[]>>();
export function extMethods(meta: ExtMeta): Promise<string[]> {
  const key = `${meta.id}@${meta.version}@${meta.installedAt}`;
  if (!methodCache.has(key)) {
    methodCache.set(
      key,
      window.lumina.ext.call(meta.id, '__methods', [], {}).then(
        (m) => (Array.isArray(m) ? m : []),
        () => [],
      ),
    );
  }
  return methodCache.get(key)!;
}

// Streams are cached briefly so "next episode" can be resolved ahead of time.
const streamCache = new Map<string, { at: number; p: Promise<ExtStream[]> }>();
export function sourceStreams(id: string, episodeId: string, audio?: Audio): Promise<ExtStream[]> {
  const a = audio ?? getState().settings.audio;
  const key = `${id}\u0000${episodeId}\u0000${a}`;
  const hit = streamCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.p;
  const p = callExt<ExtStream[]>(id, 'getStreams', [episodeId], a);
  streamCache.set(key, { at: Date.now(), p });
  p.catch(() => streamCache.delete(key));
  return p;
}

export const supports = (e: ExtMeta, kind: 'anime' | 'manga') => (e.type ?? 'anime') === kind || e.type === 'multi';

/** Installed, enabled extensions the user may see (18+ ones hidden unless enabled), 18+ last. */
export function usableExtensions(installed: Record<string, ExtMeta>, showAdult: boolean, kind?: ContentType): ExtMeta[] {
  const disabled = getState().disabledExts;
  return Object.values(installed)
    .filter((e) => (showAdult || !e.nsfw) && !disabled.includes(e.id))
    .filter((e) => !kind || kind === 'multi' || supports(e, kind))
    .sort((a, b) => Number(a.nsfw) - Number(b.nsfw) || a.name.localeCompare(b.name));
}

/** URL the player / reader can load: goes through the local proxy, which adds headers and CORS. */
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

// ───────────── Subtitles ─────────────
const ts = (t: string) => {
  // ASS "h:mm:ss.cc" → "hh:mm:ss.mmm"
  const m = /(\d+):(\d\d):(\d\d)[.,](\d+)/.exec(t.trim());
  if (!m) return '00:00:00.000';
  const ms = m[4].padEnd(3, '0').slice(0, 3);
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}.${ms}`;
};

/** Converts SRT / ASS / SSA / VTT text to WebVTT. ASS styling is dropped (text only). */
export function toVtt(text: string): string {
  text = text.replace(/^\uFEFF/, '').replace(/\r/g, '');
  if (text.trimStart().startsWith('WEBVTT')) return text;
  if (/^\[Script Info\]/im.test(text) || /^Dialogue:/m.test(text)) {
    const format = /^Format:\s*(.*)$/m.exec(text.slice(text.search(/\[Events\]/i)))?.[1]?.split(',').map((s) => s.trim().toLowerCase()) ?? [
      'layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text',
    ];
    const iS = format.indexOf('start');
    const iE = format.indexOf('end');
    const iT = format.indexOf('text');
    const cues: string[] = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('Dialogue:')) continue;
      const parts = line.slice(9).split(',');
      const body = parts.slice(iT).join(',').replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
      if (body) cues.push(`${ts(parts[iS])} --> ${ts(parts[iE])}\n${body}`);
    }
    return 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
  }
  return 'WEBVTT\n\n' + text.replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
}

export function vttBlobUrl(text: string) {
  return URL.createObjectURL(new Blob([toVtt(text)], { type: 'text/vtt' }));
}

export async function loadSubtitle(url: string, headers?: Record<string, string>): Promise<string> {
  const res = await fetch(await playableUrl(url, headers));
  return vttBlobUrl(await res.text());
}
