// What happens to downloads by themselves: deletions planned on the calendar, cleaning up what was watched or read
// to the end (Downloads → Auto clean-up), and scheduled clean-ups (all downloads, or the watched ones, once or every
// day / week / month). All belong to this device. They run while Lumina is open (or in the tray); what came due while
// it was closed goes at the next start. A title open in the player or reader waits, and nothing still downloading goes.
import type { DownloadTask } from '../types';
import { getState, setState, subscribeState, updateSettings, useAppState, type AppState, type DlSchedule, type DownloadRule } from '../state';
import { downloadsLoaded, getDownloadTasks, isActive, kindOf, removeDownloads } from './downloads';
import { isTitleOpen } from '../nav';
import { formatBytes } from './util';
import { toast } from './toast';

const DAY = 86400_000;

export const useDownloadRules = () => useAppState((s) => s.downloadRules);

function patchRules(ids: string[], change: (r: DownloadRule) => DownloadRule) {
  const next = { ...getState().downloadRules };
  for (const id of ids) {
    const r = change({ ...next[id] });
    if (r.deleteAt || r.keep) next[id] = r;
    else delete next[id];
  }
  setState('downloadRules', next);
}

/** Plans the deletion of these downloads; null takes the plan away. A plan replaces "Keep". */
export const scheduleDelete = (ids: string[], at: number | null) => patchRules(ids, ({ keep }) => (at ? { deleteAt: at } : { keep }));
/** Kept downloads are never cleaned up by themselves (and lose a planned deletion). */
export const setKeep = (ids: string[], keep: boolean) => patchRules(ids, ({ deleteAt }) => (keep ? { keep: true } : { deleteAt }));

/** When this download was watched or read to the end (after it was downloaded), or 0. */
export function finishedAt(t: DownloadTask, s: Pick<AppState, 'watch' | 'readPos' | 'settings'>): number {
  let at = 0;
  if (kindOf(t) === 'manga') {
    const p = s.readPos[`${t.mediaId}:c${t.episode}`];
    // Two-page spreads stop on the page before the last.
    if (p && p.total > 0 && (p.page + 1 >= p.total - (p.total > 2 ? 1 : 0) || (p.page + 1) / p.total >= s.settings.readThreshold)) at = p.at;
  } else {
    const w = s.watch[`${t.mediaId}:${t.episode}`];
    if (w && (w.c || (w.d > 0 && w.t / w.d >= s.settings.syncThreshold))) at = w.at;
  }
  // Downloaded again to see it again: an older viewing doesn't count.
  return at > t.createdAt ? at : 0;
}

/** When a download goes away by itself and why, or null when it stays. */
export function deletionOf(t: DownloadTask, s: Pick<AppState, 'watch' | 'readPos' | 'settings' | 'downloadRules'>): { at: number; why: 'planned' | 'finished' } | null {
  const rule = s.downloadRules[t.id];
  if (rule?.deleteAt) return { at: rule.deleteAt, why: 'planned' };
  const days = s.settings.dlCleanDays ?? -1;
  if (rule?.keep || days < 0 || t.status !== 'done') return null;
  const done = finishedAt(t, s);
  return done ? { at: done + days * DAY, why: 'finished' } : null;
}

// ───── Scheduled clean-ups ─────
export const useDlSchedules = () => useAppState((s) => s.settings.dlSchedule ?? []);

/** The next time after `now` a repeating clean-up runs (same time of day), or null for one that ran once. */
export function nextRun(s: DlSchedule, now = Date.now()): number | null {
  if (s.repeat === 'once') return null;
  const d = new Date(s.at);
  const day = d.getDate();
  let n = 0;
  for (;;) {
    n++;
    const x = new Date(d);
    if (s.repeat === 'daily') x.setDate(day + n);
    else if (s.repeat === 'weekly') x.setDate(day + 7 * n);
    else {
      // The 31st every month: the last day of shorter months.
      x.setDate(1);
      x.setMonth(d.getMonth() + n);
      x.setDate(Math.min(day, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
    }
    if (x.getTime() > now) return x.getTime();
    if (n > 5000) return null;
  }
}

export function addSchedule(s: Omit<DlSchedule, 'id'>) {
  const id = Math.random().toString(36).slice(2, 10);
  updateSettings({ dlSchedule: [...(getState().settings.dlSchedule ?? []), { ...s, id }] });
}
export const removeSchedule = (id: string) => updateSettings({ dlSchedule: (getState().settings.dlSchedule ?? []).filter((x) => x.id !== id) });

/** What a clean-up takes now: never one still downloading or open, nor a Kept one when it spares those. */
export function scheduleTakes(s: DlSchedule, tasks: DownloadTask[], st: Pick<AppState, 'watch' | 'readPos' | 'settings' | 'downloadRules'>): DownloadTask[] {
  return tasks.filter((t) => {
    if (isActive(t) || isTitleOpen(t.mediaId)) return false;
    if (s.spareKept && st.downloadRules[t.id]?.keep) return false;
    if (s.what === 'watched') return t.status === 'done' && finishedAt(t, st) > 0;
    return true;
  });
}

async function runSchedules(): Promise<number> {
  const list = getState().settings.dlSchedule ?? [];
  const now = Date.now();
  const due = list.filter((x) => x.at <= now);
  if (!due.length) return 0;
  let freed = 0;
  let count = 0;
  for (const s of due) {
    const r = await removeDownloads(scheduleTakes(s, getDownloadTasks(), getState()));
    count += r.count;
    freed += r.bytes;
  }
  // Ones that ran once go; repeating ones move on to their next time.
  const ran = new Set(due.map((x) => x.id));
  const next = (getState().settings.dlSchedule ?? []).flatMap((x) => {
    if (!ran.has(x.id)) return [x];
    const at = nextRun(x, now);
    return at ? [{ ...x, at }] : [];
  });
  updateSettings({ dlSchedule: next });
  if (count) toast(`Scheduled clean-up: ${count} download${count > 1 ? 's' : ''} deleted, ${formatBytes(freed)} freed`, 'success');
  return count;
}

let sweeping = false;
async function sweep() {
  if (sweeping) return;
  sweeping = true;
  try {
    await downloadsLoaded;
    await runSchedules();
    const tasks = getDownloadTasks();
    const s = getState();
    // Plans of downloads that are gone.
    const known = new Set(tasks.map((t) => t.id));
    const stale = Object.keys(s.downloadRules).filter((id) => !known.has(id));
    if (stale.length) patchRules(stale, () => ({}));
    const now = Date.now();
    const due = tasks.filter((t) => {
      const d = deletionOf(t, s);
      return !!d && d.at <= now && !isTitleOpen(t.mediaId);
    });
    if (!due.length) return;
    const { count, bytes } = await removeDownloads(due);
    if (!count) return;
    const left = new Set(getDownloadTasks().map((t) => t.id));
    patchRules(due.filter((t) => !left.has(t.id)).map((t) => t.id), () => ({}));
    toast(`Cleaned up ${count} download${count > 1 ? 's' : ''}: ${formatBytes(bytes)} freed`, 'success');
  } finally {
    sweeping = false;
  }
}

export function startDownloadCleanup() {
  const run = () => void sweep().catch((e) => console.warn('Download clean-up failed', e));
  const first = setTimeout(run, 3000);
  const timer = setInterval(run, 30_000);
  const onBack = () => document.visibilityState === 'visible' && run();
  document.addEventListener('visibilitychange', onBack);
  // Turning the clean-up on (or shortening it) counts at once, not at the next round.
  let days = getState().settings.dlCleanDays;
  const off = subscribeState(() => {
    const d = getState().settings.dlCleanDays;
    if (d !== days) {
      days = d;
      setTimeout(run, 0);
    }
  });
  return () => {
    clearTimeout(first);
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onBack);
    off();
  };
}
