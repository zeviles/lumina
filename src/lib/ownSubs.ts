// Subtitle files you load yourself while watching a download, kept with that download on this device (IndexedDB,
// so it works the same on Windows and Android without touching the download's folder). They come back every time
// the episode plays, and go when you remove them or delete the download.
import { idbGet, idbSet } from './idb';

export interface OwnSub {
  id: string;
  label: string;
  /** WebVTT text. */
  vtt: string;
  at: number;
}
const key = (taskId: string) => `dlsub:${taskId}`;
/** Big enough for any real subtitle file, small enough that a wrong file can't fill the store. */
const MAX_CHARS = 3_000_000;

export async function ownSubs(taskId: string): Promise<OwnSub[]> {
  const v = await idbGet<{ at: number; list: OwnSub[] }>(key(taskId));
  return Array.isArray(v?.list) ? v.list : [];
}
export async function addOwnSub(taskId: string, label: string, vtt: string): Promise<OwnSub> {
  if (vtt.length > MAX_CHARS) throw new Error('that file is too big for a subtitle file');
  const sub: OwnSub = { id: Math.random().toString(36).slice(2, 10), label, vtt, at: Date.now() };
  // `at` far ahead: idbPrune (the AniList cache clean-up) must never drop these.
  await idbSet(key(taskId), { at: Number.MAX_SAFE_INTEGER, list: [...(await ownSubs(taskId)).filter((s) => s.label !== label), sub] });
  return sub;
}
export async function removeOwnSub(taskId: string, id: string) {
  const list = (await ownSubs(taskId)).filter((s) => s.id !== id);
  await idbSet(key(taskId), { at: Number.MAX_SAFE_INTEGER, list });
}
export const dropOwnSubs = (taskId: string) => idbSet(key(taskId), { at: 0, list: [] });

// ───── Subtitle delay, remembered per show and source ─────
// A source's subtitles that are early or late are usually so for every episode: set it once, not each time.
const DELAY_KEY = 'lumina.subDelay.v1';
const readDelays = (): Record<string, number> => {
  try {
    return JSON.parse(localStorage.getItem(DELAY_KEY) ?? '{}');
  } catch {
    return {};
  }
};
export const delayKey = (mediaId: number, source: string) => `${mediaId}:${source}`;
export const savedDelay = (k: string) => Number(readDelays()[k]) || 0;
export function saveDelay(k: string, secs: number) {
  const all = readDelays();
  if (secs) all[k] = secs;
  else delete all[k];
  const keys = Object.keys(all);
  if (keys.length > 300) delete all[keys[0]];
  try {
    localStorage.setItem(DELAY_KEY, JSON.stringify(all));
  } catch {
    /* only a convenience */
  }
}

// ───── What automatic sync found (subSync.ts), so an episode you come back to is right from its first line ─────
const SHIFT_KEY = 'lumina.subShift.v1';
const readShifts = (): Record<string, [number, number]> => {
  try {
    return JSON.parse(localStorage.getItem(SHIFT_KEY) ?? '{}');
  } catch {
    return {};
  }
};
export function savedShift(k: string): { lag: number; scale: number } | null {
  const v = readShifts()[k];
  return Array.isArray(v) && v.every(Number.isFinite) ? { lag: v[0], scale: v[1] } : null;
}
export function saveShift(k: string, s: { lag: number; scale: number }) {
  const all = readShifts();
  delete all[k];
  all[k] = [Math.round(s.lag * 100) / 100, s.scale];
  for (const old of Object.keys(all).slice(0, -400)) delete all[old];
  try {
    localStorage.setItem(SHIFT_KEY, JSON.stringify(all));
  } catch {
    /* only a convenience */
  }
}
