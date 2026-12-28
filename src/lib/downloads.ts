// Offline downloads as one shared list, plus starting, de-duplicating and retrying them.
// A chapter or episode is never downloaded twice: one that is finished or running is left alone, and one that
// failed (a dropped connection, a source that timed out) is retried in place, keeping the pages or segments
// it already saved. Retrying asks the source for fresh links first, since old ones often expire.
import { dropOwnSubs } from './ownSubs';
import { useSyncExternalStore } from 'react';
import type { Audio, DownloadRequest, DownloadTask, ExtChapter, ExtEpisode, ExtStream } from '../types';
import { findMapping, forgetPages, forgetStreams, sortStreams, sourceEpisodes, sourcePages, sourceStreams } from './extensions';
import { qualityNum, splitAudio } from './audio';
import { getState, setState } from '../state';
import { toast } from './toast';
import { savedMedia } from './anilist';
import { findBestSource, isManualSource, tryOn, type FoundSource } from './autoSource';
import { chapterElsewhere } from './coverage';
import { unmix } from './mix';
import { dropTrial, findInRepos, keepTrial } from './sourceFinder';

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
  readList();
  window.lumina.dl.onUpdate((t) => {
    if (removed.has(t.id)) return;
    measure(t);
    const before = tasks.find((p) => p.id === t.id);
    if (t.status === 'done' || t.status === 'canceled') stopHealing(t.id);
    else if (t.status === 'error' && before?.status !== 'error') heal(t);
    tasks = before ? tasks.map((p) => (p === before ? t : p)) : [t, ...tasks];
    emit();
  });
}
/** Until it was read, nothing may take the list for empty (clean-ups, the queue): a failure is tried again. */
function readList(wait = 1000) {
  void window.lumina.dl.list().then((l) => {
    // One started or changed meanwhile is newer than the list.
    const newer = new Set(tasks.map((t) => t.id));
    tasks = [...tasks, ...l.filter((t) => !removed.has(t.id) && !newer.has(t.id))];
    emit();
    loaded();
    // Closed while downloading: carry on where they stopped. Ones you paused stay paused, unless you chose to
    // have them continue by themselves.
    for (const t of tasks) if (t.status === 'error' && /^Interrupted/.test(t.error ?? '')) heal(t, 6000);
    if (autoResume()) setTimeout(() => void resumePaused(), 8000);
  }, (e) => {
    console.warn('[downloads] list', e);
    setTimeout(() => readList(Math.min(wait * 2, 60_000)), wait);
  });
}

export function useDownloadTasks(): DownloadTask[] {
  ensure();
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => tasks,
  );
}
/** How many are downloading or waiting: re-renders only when that changes, not at every bit of progress. */
export function useActiveDownloads(): number {
  ensure();
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => tasks.reduce((n, t) => n + (t.status === 'downloading' || t.status === 'queued' ? 1 : 0), 0),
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
    stopHealing(t.id);
    try {
      await window.lumina.dl.remove(t.id);
    } catch (e) {
      removed.delete(t.id);
      console.warn('Could not delete download', t.id, e);
      continue;
    }
    void dropOwnSubs(t.id); // subtitle files you added to it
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
/** Paused by you (Pause, Pause all). Continues only with Continue, unless "continue by themselves" is on. */
export const isPaused = (t?: DownloadTask) => !!t && t.status === 'canceled';
const autoResume = () => !!getState().settings.dlAutoResume;

/** Pauses a download: it stops, keeps what it saved, and no automatic retry or queue starts it again. */
export function pauseDownload(t: DownloadTask) {
  stopHealing(t.id);
  void window.lumina.dl.cancel(t.id);
}

/** Continues every paused download (only used when "continue by themselves" is on). */
export async function resumePaused() {
  const todo = getDownloadTasks().filter(isPaused);
  for (const t of todo) {
    try {
      await retryDownload(t);
    } catch (e) {
      console.warn('[downloads] resume', t.title, t.episode, e);
    }
  }
}

export interface DownloadTarget {
  extId: string;
  itemId?: string;
  mediaId: number;
  title: string;
  cover?: string;
  total?: number | null;
}

// ── A download that failed is tried again by itself: first with fresh links, then from another source ──
const HEAL_AFTER = [4000, 30_000, 4 * 60_000];
const healing = new Map<string, { tries: number; timer?: ReturnType<typeof setTimeout> }>();
function stopHealing(id: string) {
  clearTimeout(healing.get(id)?.timer);
  healing.delete(id);
}
function heal(t: DownloadTask, wait?: number) {
  const h = healing.get(t.id) ?? { tries: 0 };
  clearTimeout(h.timer);
  h.timer = undefined;
  healing.set(t.id, h);
  if (!t.source || h.tries >= HEAL_AFTER.length || /ENOSPC|no space|EACCES|EPERM/i.test(t.error ?? '')) return;
  h.timer = setTimeout(async () => {
    h.timer = undefined;
    // Offline: coming back online resumes it (see App.tsx).
    if (navigator.onLine === false) return;
    const now = findTask(t.id);
    if (!now || now.status !== 'error') return;
    const n = h.tries++;
    try {
      if (n > 0 && (await fromElsewhere(now).catch(() => false))) return;
      await retryDownload(now);
    } catch (e) {
      console.warn('[downloads] retry', t.title, t.episode, e);
      if (findTask(t.id)?.status === 'error') heal(now);
    } finally {
      emit();
    }
  }, wait ?? HEAL_AFTER[h.tries]);
}
const findTask = (id: string) => tasks.find((t) => t.id === id);
/** True while a failed download is going to be tried again by itself. */
export const willRetry = (t: DownloadTask) => t.status === 'error' && !!healing.get(t.id)?.timer && navigator.onLine !== false;

/** This episode from another source, in Auto: your sources first, then an extension from your repositories, which is added. */
async function episodeElsewhere(mediaId: number, title: string, number: number, audio: Audio, skip: string, alive: () => boolean = () => true): Promise<FoundSource | null> {
  if (mediaId <= 0 || isManualSource(mediaId)) return null;
  const media = await savedMedia(mediaId, title);
  const { best } = await findBestSource(media, number, audio, { skip: [skip] });
  if (best || !alive()) return best;
  let found: FoundSource | null = null;
  const repo = await findInRepos(media, 'anime', alive, 12, async (ext) => {
    const f = await tryOn(media, ext, number, audio);
    if (f) found ??= f;
    return !!f;
  });
  if (!repo) return null;
  const got = found as FoundSource | null;
  if (got?.extId !== repo.meta.id) return void dropTrial(repo.meta.id), null;
  keepTrial(repo.meta.id);
  setState('installed', { ...getState().installed, [repo.meta.id]: repo.installed });
  toast(`${repo.installed.name} was added: it has this episode.`, 'success');
  return got;
}

/** The same episode (same audio) or chapter from another of your sources. Not for titles where you chose the source. */
async function fromElsewhere(t: DownloadTask): Promise<boolean> {
  if (t.mediaId <= 0 || !t.source) return false;
  const from = t.source.extId;
  const base = { mediaId: t.mediaId, title: t.title, cover: t.cover, total: t.totalEpisodes };
  if (kindOf(t) === 'anime') {
    if (isManualSource(t.mediaId)) return false;
    const audio = t.audio ?? getState().settings.audio;
    const best = await episodeElsewhere(t.mediaId, t.title, t.episode, audio, from, () => findTask(t.id)?.status === 'error');
    if (!best || findTask(t.id)?.status !== 'error') return false;
    return (await downloadEpisode({ ...base, extId: best.extId, itemId: best.itemId }, { ...best.episodes[best.index], number: t.episode }, audio, t.maxHeight ?? 0, { here: true })) === 'retried';
  }
  const hit = await chapterElsewhere(t.mediaId, t.title, t.episode, unmix(from, t.source.unitId)[0], () => findTask(t.id)?.status === 'error');
  if (!hit || findTask(t.id)?.status !== 'error') return false;
  return (await downloadChapter({ ...base, extId: hit.ext.id, itemId: hit.itemId }, hit.chapter, { here: true })) === 'retried';
}

/** Why a download stopped, in words that say what can be done. */
export function downloadProblem(t: DownloadTask): string {
  const e = t.error ?? '';
  const status = Number(/HTTP (\d{3})/.exec(e)?.[1] ?? 0);
  const what = kindOf(t) === 'manga' ? 'chapter' : 'episode';
  if (/ENOSPC|no space/i.test(e)) return 'This device is full. Free some space, then resume.';
  if (status === 429 || status === 503) return 'The server is too busy right now. Resume later, or pick another source.';
  if ([401, 403, 410, 451].includes(status)) return 'The server refused the download. Resume to get new links, or pick another source.';
  if (status === 404) return `This ${what} is gone from the server. Pick another source.`;
  if (status >= 500) return 'The server has a problem. Resume later, or pick another source.';
  if (/ERR_INTERNET|ERR_NAME|ERR_NETWORK|ERR_CONNECTION|ERR_TIMED|stopped sending|timeout|timed out|Unable to resolve|failed to connect|unexpected end|reset|Failed to fetch/i.test(e)) return 'The connection was lost. Resume carries on where it stopped.';
  return e;
}

export type StartResult = 'started' | 'retried' | 'skipped';

async function send(req: DownloadRequest, prev?: DownloadTask): Promise<StartResult> {
  const task = await window.lumina.dl.start(prev ? { ...req, retryId: prev.id } : req);
  tasks = tasks.some((p) => p.id === task.id) ? tasks.map((p) => (p.id === task.id ? task : p)) : [task, ...tasks];
  emit();
  return prev ? 'retried' : 'started';
}

/** Options for starting a download. `auto`: started by Lumina (queue, next episodes), not by you. */
export interface StartOpts {
  auto?: boolean;
  /** From this source or not at all (it is the replacement already). */
  here?: boolean;
}
/** A download Lumina may not start on its own: one you paused, while "continue by themselves" is off. */
const leaveAlone = (prev: DownloadTask | undefined, opts?: StartOpts) => !!opts?.auto && isPaused(prev) && !autoResume();

export async function downloadChapter(t: DownloadTarget, ch: ExtChapter, opts?: StartOpts): Promise<StartResult> {
  ensure();
  const prev = findDownload(t.mediaId, 'manga', ch.number);
  if (prev && !isFailed(prev)) return 'skipped';
  if (leaveAlone(prev, opts)) return 'skipped';
  const pages = await sourcePages(t.extId, ch.id).catch((e) => {
    if (opts?.here) throw e;
    return null;
  });
  if (!pages?.length) {
    // The source doesn't work any more: another one that has this chapter.
    const other = opts?.here ? null : await chapterElsewhere(t.mediaId, t.title, ch.number, unmix(t.extId, ch.id)[0]).catch(() => null);
    if (!other) throw new Error('No pages found');
    return downloadChapter({ ...t, extId: other.ext.id, itemId: other.itemId }, other.chapter, { ...opts, here: true });
  }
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
      if ((await downloadEpisode(t, ep, audio, undefined, { auto: true })) !== 'skipped') started++;
    } catch {
      /* this one has no stream right now: the rest still go */
    }
  }
  return started;
}

/**
 * Every server to try, in order: the best one within `maxHeight`, then the others that fit, then those that don't
 * say their size, then taller ones (smallest first). `like`: what a half-finished download used, so it can carry on.
 */
export function downloadOrder(streams: ExtStream[], audio: Audio, maxHeight: number, like?: string): ExtStream[] {
  const h = (s: ExtStream) => qualityNum(s.quality);
  // DASH videos can be watched but not saved: the downloaders only know HLS and plain files.
  const sorted = sortStreams(streams.filter((s) => !s.dash), audio);
  const rank = (s: ExtStream) => (like && s.quality === like ? -1 : !maxHeight || (h(s) > 0 && h(s) <= maxHeight) ? 0 : !h(s) ? 1 : 2);
  const list = sorted.map((s, i) => ({ s, i, r: rank(s) })).sort((a, b) => a.r - b.r || (a.r === 2 ? h(a.s) - h(b.s) : 0) || a.i - b.i);
  return list.map((x) => x.s).filter((s, i, all) => all.findIndex((y) => y.url === s.url) === i).slice(0, 10);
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

export async function downloadEpisode(
  t: DownloadTarget,
  ep: ExtEpisode,
  audio: Audio = getState().settings.audio,
  maxHeight: number = getState().settings.dlMaxHeight,
  opts?: StartOpts,
): Promise<StartResult> {
  ensure();
  const prev = findDownload(t.mediaId, 'anime', ep.number);
  if (prev && !isFailed(prev)) return 'skipped';
  if (leaveAlone(prev, opts)) return 'skipped';
  let why: unknown;
  const all = (await sourceStreams(t.extId, ep.id, audio).catch((e) => ((why = e), null))) ?? [];
  if (!all.length) {
    const other = opts?.here ? null : await episodeElsewhere(t.mediaId, t.title, ep.number, audio, unmix(t.extId, ep.id)[0]).catch(() => null);
    if (!other) throw why ?? new Error('No streams found');
    return downloadEpisode({ ...t, extId: other.extId, itemId: other.itemId }, { ...other.episodes[other.index], number: ep.number }, audio, maxHeight, { ...opts, here: true });
  }
  const link = findMapping(getState().mappings, t.mediaId, t.extId, audio);
  const { ok, unknown } = splitAudio(all, audio, [link?.itemId === t.itemId ? link?.title : '', ep.title], ep.audio);
  // Never the other audio without you knowing.
  if (!ok.length) throw new Error(unknown.length ? `This source doesn't say whether episode ${ep.number} is dubbed` : `This source has no ${audio === 'dub' ? 'Dub' : 'Sub'} of episode ${ep.number}`);
  if (ok.every((s) => s.dash)) throw new Error('This source’s video can be watched but not downloaded. Pick another source to download it.');
  const [stream, ...others] = downloadOrder(ok, audio, maxHeight, prev && prev.progress > 0.1 && prev.source?.extId === t.extId ? prev.quality : undefined);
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
      stream,
      others,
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
  // The links it had ran out or were refused: never reuse them.
  if (kindOf(task) === 'manga') forgetPages(src.extId, src.unitId);
  else forgetStreams(src.extId, src.unitId);
  const target: DownloadTarget = { extId: src.extId, itemId: src.itemId, mediaId: task.mediaId, title: task.title, cover: task.cover, total: task.totalEpisodes };
  if (kindOf(task) === 'manga') return downloadChapter(target, { id: src.unitId, number: task.episode, title: task.episodeTitle });
  // Some sources only say in their episode list that an episode is a Dub, not on the video: without that the retry
  // took it for unknown and refused.
  const listed = task.audio === 'dub' && src.itemId ? (await sourceEpisodes(src.extId, src.itemId, 'dub').catch(() => null))?.find((e) => e.id === src.unitId) : undefined;
  return downloadEpisode(target, { id: src.unitId, number: task.episode, title: task.episodeTitle, audio: listed?.audio }, task.audio, task.maxHeight ?? 0);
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
