// Progress of downloaded titles, the same offline and online. What you finish offline is queued for AniList
// (anilist.ts) and sent to your other devices (devices.ts) once the connection is back. The other way round, AniList's
// progress for every downloaded title is kept here, so downloads know what you watched or read elsewhere.
import { getState, setState, watchedUpTo, type AppState } from '../state';
import type { DownloadTask } from '../types';
import { fetchProgress, flushPendingSync } from './anilist';
import { downloadsLoaded, getDownloadTasks, kindOf, onDownloadsChanged } from './downloads';

/** The episode or chapter you're up to in a downloaded title, as far as this device knows. */
export function seenUpTo(t: DownloadTask, s: AppState): number {
  const ani = s.auth ? s.aniSeen[t.mediaId] : undefined;
  const waiting = s.pendingSync.filter((p) => p.auto && p.mediaId === t.mediaId).map((p) => Number(p.patch.progress ?? 0));
  if (ani !== undefined) return Math.max(ani, ...waiting);
  return Math.max(kindOf(t) === 'manga' ? (s.readLocal[t.mediaId] ?? 0) : watchedUpTo(s, t.mediaId), ...waiting);
}

const EVERY = 15 * 60_000;
let last = 0;
let busy = false;
async function refresh(force = false) {
  if (busy || !getState().auth || navigator.onLine === false || (!force && Date.now() - last < EVERY)) return;
  busy = true;
  try {
    await downloadsLoaded;
    // What was done offline goes first, so the answer already has it.
    await flushPendingSync();
    const ids = [...new Set(getDownloadTasks().map((t) => t.mediaId))].filter((id) => id > 0);
    const got = ids.length ? await fetchProgress(ids) : {};
    last = Date.now();
    if (JSON.stringify(got) !== JSON.stringify(getState().aniSeen)) setState('aniSeen', got);
  } catch (e) {
    console.warn('[offline] progress not refreshed', e);
  } finally {
    busy = false;
  }
}

export function startOfflineProgress(): () => void {
  const first = setTimeout(() => void refresh(true), 5000);
  const timer = setInterval(() => void refresh(), 60_000);
  const online = () => void setTimeout(() => void refresh(true), 1500);
  // Back in the app: fresh enough if it was looked up in the last few minutes.
  const onVis = () => document.visibilityState === 'visible' && Date.now() - last > 3 * 60_000 && void refresh(true);
  // A title downloaded for the first time.
  const offTasks = onDownloadsChanged(() => {
    const seen = getState().aniSeen;
    if (!busy && Date.now() - last > 20_000 && getDownloadTasks().some((t) => t.mediaId > 0 && seen[t.mediaId] === undefined)) void refresh(true);
  });
  const onEntry = (e: Event) => {
    const d = (e as CustomEvent<{ mediaId: number; entry: { progress: number; pending?: boolean } | null }>).detail;
    const seen = getState().aniSeen;
    if (d?.entry && !d.entry.pending && seen[d.mediaId] !== undefined && seen[d.mediaId] !== d.entry.progress) setState('aniSeen', { ...seen, [d.mediaId]: d.entry.progress });
  };
  window.addEventListener('online', online);
  window.addEventListener('lumina:entry', onEntry);
  document.addEventListener('visibilitychange', onVis);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    offTasks();
    window.removeEventListener('online', online);
    window.removeEventListener('lumina:entry', onEntry);
    document.removeEventListener('visibilitychange', onVis);
  };
}
