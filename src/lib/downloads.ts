// Offline downloads as one shared list, plus starting, de-duplicating and retrying them.
// A chapter or episode is never downloaded twice: one that is finished or running is left alone, and one that
// failed (a dropped connection, a source that timed out) is retried in place, keeping the pages or segments
// it already saved. Retrying asks the source for fresh links first, since old ones often expire.
import { useSyncExternalStore } from 'react';
import type { Audio, DownloadRequest, DownloadTask, ExtChapter, ExtEpisode } from '../types';
import { sortStreams, sourcePages, sourceStreams } from './extensions';
import { getState } from '../state';

let tasks: DownloadTask[] = [];
let started = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function ensure() {
  if (started) return;
  started = true;
  void window.lumina.dl.list().then((l) => {
    tasks = l;
    emit();
  });
  window.lumina.dl.onUpdate((t) => {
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
export function forgetTask(id: string) {
  tasks = tasks.filter((t) => t.id !== id);
  emit();
}

const kindOf = (t: DownloadTask) => t.mediaType ?? (t.kind === 'images' ? 'manga' : 'anime');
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
      source: { extId: t.extId, itemId: t.itemId, unitId: ch.id },
    },
    prev,
  );
}

export async function downloadEpisode(t: DownloadTarget, ep: ExtEpisode, audio: Audio = getState().settings.audio): Promise<StartResult> {
  ensure();
  const prev = findDownload(t.mediaId, 'anime', ep.number);
  if (prev && !isFailed(prev)) return 'skipped';
  const streams = sortStreams((await sourceStreams(t.extId, ep.id, audio)) ?? [], audio);
  if (!streams.length) throw new Error('No streams found');
  return send(
    {
      mediaId: t.mediaId,
      mediaType: 'anime',
      title: t.title,
      episode: ep.number,
      episodeTitle: ep.title,
      cover: t.cover,
      audio: streams[0].audio ?? audio,
      totalEpisodes: t.total,
      stream: streams[0],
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
  return downloadEpisode(target, { id: src.unitId, number: task.episode, title: task.episodeTitle }, task.audio);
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
