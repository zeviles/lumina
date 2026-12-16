// Offline downloads as one shared list, plus starting, de-duplicating and retrying them.
// A chapter or episode is never downloaded twice: one that is finished or running is left alone, and one that
// failed (a dropped connection, a source that timed out) is retried in place, keeping the pages or segments
// it already saved. Retrying asks the source for fresh links first, since old ones often expire.
import { useSyncExternalStore } from 'react';
import type { Audio, DownloadRequest, DownloadTask, ExtChapter, ExtEpisode, ExtStream } from '../types';
import { findMapping, sortStreams, sourcePages, sourceStreams } from './extensions';
import { qualityNum, splitAudio } from './audio';
import { getState } from '../state';

let tasks: DownloadTask[] = [];
let started = false;
/** Deleted ones: a last update from a download that was still stopping must not bring it back. */
const removed = new Set<string>();
let loaded: () => void;
/** Resolves once the list was read from the device. */
export const downloadsLoaded = new Promise<void>((r) => (loaded = r));

interface Pace {
  at: number;
  bytes: number;
  progress: number;
  /** Bytes and share of the whole per second, smoothed. */
  bps: number;
  pps: number;
}
const paces = new Map<string, Pace>();
function measure(t: DownloadTask) {
  if (t.status !== 'downloading') return void paces.delete(t.id);
  const now = Date.now();
  const p = paces.get(t.id);
  if (!p) return void paces.set(t.id, { at: now, bytes: t.bytes, progress: t.progress, bps: 0, pps: 0 });
  const s = (now - p.at) / 1000;
  if (s < 1) return;
  const bps = Math.max(0, t.bytes - p.bytes) / s;
  const pps = Math.max(0, t.progress - p.progress) / s;
  const mix = (old: number, v: number) => (old ? old * 0.7 + v * 0.3 : v);
  paces.set(t.id, { at: now, bytes: t.bytes, progress: t.progress, bps: mix(p.bps, bps), pps: mix(p.pps, pps) });
}
/** How fast a running download goes, and about how many seconds are left. Null when not known (yet). */
export function downloadPace(t: DownloadTask): { bps: number; left: number | null } | null {
  const p = paces.get(t.id);
  if (!p?.bps || Date.now() - p.at > 8000) return null;
  return { bps: p.bps, left: p.pps > 0 ? (1 - t.progress) / p.pps : null };
}
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function ensure() {
  if (started) return;
  started = true;
  void window.lumina.dl.list().then((l) => {
    tasks = l.filter((t) => !removed.has(t.id));
    emit();
    loaded();
  });
  window.lumina.dl.onUpdate((t) => {
    if (removed.has(t.id)) return;
    measure(t);
    tasks = tasks.some((p) => p.id === t.id) ? tasks.map((p) => (p.id === t.id ? t : p)) : [t, ...tasks];
    emit();
  });
}

export function useDownloadTasks(): DownloadTask[] {
  ensure();
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => tasks,
  );
}
export const getDownloadTasks = () => (ensure(), tasks);
export const onDownloadsChanged = (l: () => void) => (ensure(), listeners.add(l), () => void listeners.delete(l));
/** Deletes downloads with their files. Returns how many went and the bytes that freed. */
export async function removeDownloads(list: DownloadTask[]): Promise<{ count: number; bytes: number }> {
  let count = 0;
  let bytes = 0;
  for (const t of list) {
    removed.add(t.id);
    try {
      await window.lumina.dl.remove(t.id);
    } catch (e) {
      removed.delete(t.id);
      console.warn('Could not delete download', t.id, e);
      continue;
    }
    count++;
    bytes += t.bytes;
    paces.delete(t.id);
    tasks = tasks.filter((x) => x.id !== t.id);
    emit();
  }
  return { count, bytes };
}

export const kindOf = (t: DownloadTask) => t.mediaType ?? (t.kind === 'images' ? 'manga' : 'anime');
/** One title's downloads belong together: an anime and its manga are two groups. */
export const downloadGroup = (t: DownloadTask) => `${t.mediaId}:${kindOf(t)}`;
/** The download of this episode / chapter, if there is one. */
export function findDownload(mediaId: number, type: 'anime' | 'manga', n: number) {
  return tasks.find((t) => t.mediaId === mediaId && kindOf(t) === type && t.episode === n);
}
export const isActive = (t?: DownloadTask) => !!t && (t.status === 'queued' || t.status === 'downloading');
export const isFailed = (t?: DownloadTask) => !!t && (t.status === 'error' || t.status === 'canceled');

export interface DownloadTarget {
  extId: string;
  itemId?: string;
  mediaId: number;
  title: string;
  cover?: string;
  total?: number | null;
}

export type StartResult = 'started' | 'retried' | 'skipped';

async function send(req: DownloadRequest, prev?: DownloadTask): Promise<StartResult> {
  const task = await window.lumina.dl.start(prev ? { ...req, retryId: prev.id } : req);
  tasks = tasks.some((p) => p.id === task.id) ? tasks.map((p) => (p.id === task.id ? task : p)) : [task, ...tasks];
  emit();
  return prev ? 'retried' : 'started';
}

export async function downloadChapter(t: DownloadTarget, ch: ExtChapter): Promise<StartResult> {
  ensure();
  const prev = findDownload(t.mediaId, 'manga', ch.number);
  if (prev && !isFailed(prev)) return 'skipped';
  const pages = await sourcePages(t.extId, ch.id);
  if (!pages?.length) throw new Error('No pages found');
  return send(
    {
      mediaId: t.mediaId,
      mediaType: 'manga',
      title: t.title,
      episode: ch.number,
      episodeTitle: ch.title,
      cover: t.cover,
      totalEpisodes: t.total,
      pages,
      original: getState().settings.dlOriginalPages,
      source: { extId: t.extId, itemId: t.itemId, unitId: ch.id },
    },
    prev,
  );
}

/**
 * On Wi-Fi (or a wired PC), not on mobile data or with Data Saver on. Phones that don't say which network
 * they're on count as mobile data, to be safe.
 */
export function onUnmeteredNetwork(): boolean {
  const c = (navigator as any).connection;
  if (navigator.onLine === false) return false;
  if (c?.saveData) return false;
  const type: string | undefined = c?.type;
  if (type) return type === 'wifi' || type === 'ethernet';
  return window.lumina.platform !== 'android';
}

/** After an episode: the next few (by number) download in the background, quietly, on Wi-Fi only. */
export async function downloadAhead(t: DownloadTarget, episodes: ExtEpisode[], after: number, audio: Audio = getState().settings.audio): Promise<number> {
  const n = getState().settings.autoDownloadNext ?? 0;
  if (n <= 0 || !onUnmeteredNetwork()) return 0;
  const seen = new Set<number>();
  const next = episodes
    .filter((e) => Math.floor(e.number) > Math.floor(after))
    .sort((a, b) => a.number - b.number)
    .filter((e) => !seen.has(Math.floor(e.number)) && seen.add(Math.floor(e.number)))
    .slice(0, n);
  let started = 0;
  for (const ep of next) {
    try {
      if ((await downloadEpisode(t, ep, audio)) !== 'skipped') started++;
    } catch {
      /* this one has no stream right now: the rest still go */
    }
  }
  return started;
}

/**
 * The best stream no taller than `maxHeight` (0 = any). One that doesn't say its height may still hold smaller
 * versions inside; when all are taller, the smallest.
 */
export function streamUnder(streams: ExtStream[], audio: Audio, maxHeight: number): ExtStream | undefined {
  const sorted = sortStreams(streams, audio);
  if (!maxHeight) return sorted[0];
  const h = (s: ExtStream) => qualityNum(s.quality);
  return (
    sorted.find((s) => h(s) > 0 && h(s) <= maxHeight) ??
    sorted.find((s) => !h(s)) ??
    sorted.reduce<ExtStream | undefined>((a, s) => (!a || h(s) < h(a) ? s : a), undefined)
  );
}

export async function downloadEpisode(t: DownloadTarget, ep: ExtEpisode, audio: Audio = getState().settings.audio, maxHeight: number = getState().settings.dlMaxHeight): Promise<StartResult> {
  ensure();
  const prev = findDownload(t.mediaId, 'anime', ep.number);
  if (prev && !isFailed(prev)) return 'skipped';
  const all = (await sourceStreams(t.extId, ep.id, audio)) ?? [];
  if (!all.length) throw new Error('No streams found');
  const link = findMapping(getState().mappings, t.mediaId, t.extId, audio);
  const { ok, unknown } = splitAudio(all, audio, [link?.itemId === t.itemId ? link?.title : '', ep.title], ep.audio);
  // Never the other audio without you knowing.
  if (!ok.length) throw new Error(unknown.length ? `This source doesn't say whether episode ${ep.number} is dubbed` : `This source has no ${audio === 'dub' ? 'Dub' : 'Sub'} of episode ${ep.number}`);
  return send(
    {
      mediaId: t.mediaId,
      mediaType: 'anime',
      title: t.title,
      episode: ep.number,
      episodeTitle: ep.title,
      cover: t.cover,
      audio,
      totalEpisodes: t.total,
      stream: streamUnder(ok, audio, maxHeight),
      maxHeight,
      source: { extId: t.extId, itemId: t.itemId, unitId: ep.id },
    },
    prev,
  );
}

/** Retries a failed or canceled download with fresh links from its source. */
export async function retryDownload(task: DownloadTask): Promise<StartResult> {
  const src = task.source;
  if (!src) throw new Error('This download is from an older version of Lumina: download it again from its page.');
  if (!getState().installed[src.extId]) throw new Error('Its source is no longer installed.');
  const target: DownloadTarget = { extId: src.extId, itemId: src.itemId, mediaId: task.mediaId, title: task.title, cover: task.cover, total: task.totalEpisodes };
  if (kindOf(task) === 'manga') return downloadChapter(target, { id: src.unitId, number: task.episode, title: task.episodeTitle });
  return downloadEpisode(target, { id: src.unitId, number: task.episode, title: task.episodeTitle }, task.audio, task.maxHeight ?? 0);
}

/** Retries every failed download (of one title, or all), two at a time. Returns how many restarted and failed. */
export async function retryFailed(mediaId?: number, onlyErrors = false): Promise<{ ok: number; failed: number; errors: string[] }> {
  const todo = getDownloadTasks().filter((t) => (onlyErrors ? t.status === 'error' : isFailed(t)) && (mediaId == null || t.mediaId === mediaId));
  let ok = 0;
  const errors: string[] = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(2, todo.length) }, async () => {
      while (i < todo.length) {
        const t = todo[i++];
        try {
          await retryDownload(t);
          ok++;
        } catch (e: any) {
          errors.push(`${t.title} ${t.kind === 'images' ? 'ch.' : 'ep.'} ${t.episode}: ${e.message}`);
        }
      }
    }),
  );
  return { ok, failed: errors.length, errors };
}
