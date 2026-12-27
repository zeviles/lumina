// The place you're at right now, written every second to a small file of its own (desktop: spot.json, Android: one
// preference). The big store is only written every few seconds and when you leave; this is for when Lumina never gets
// that far: a crash, an ended task, an empty battery. Put away when you leave normally, so finding one at the start
// means the last time ended unexpectedly.
import { getState, type AppState, type ReadPos, type WatchPos } from '../state';

export type Spot = { mediaId: number; title: string; number: number; manga?: boolean; id: string } & (
  | { key: 'watch'; pos: WatchPos }
  | { key: 'readPos'; pos: ReadPos }
);

let last = 0;
let timer: number | undefined;
const write = (s: Spot | null) => {
  if (window.lumina.store.spot) window.lumina.store.spot(s);
  else void window.lumina.store.set('spot', s).catch(() => {});
};
/** Call as often as you like; it's written at most once a second, the last one always. */
export function noteSpot(s: () => Spot | null) {
  if (getState().settings.incognito) return;
  clearTimeout(timer);
  const now = Date.now();
  if (now - last < 1000) return void (timer = window.setTimeout(() => noteSpot(s), 1000 - (now - last)));
  const v = s();
  if (!v) return;
  last = now;
  write(v);
}
/** The place is in the store and on disk. */
export function clearSpot() {
  clearTimeout(timer);
  if (!last) return;
  last = 0;
  write(null);
}

let lost: Spot | null = null;
/** At the start: puts a place that never reached the store where it belongs. */
export function takeSpot(raw: unknown, s: AppState) {
  const x = raw as Spot | null | undefined;
  if (!x || !x.id || (x.key !== 'watch' && x.key !== 'readPos') || typeof x.pos?.at !== 'number') return;
  write(null);
  const map = s[x.key] as Record<string, { at: number }>;
  if ((map[x.id]?.at ?? 0) < x.pos.at) {
    (s as any)[x.key] = { ...map, [x.id]: x.pos };
    void window.lumina.store.set(x.key, s[x.key]);
  }
  // A day later nobody remembers the crash.
  if (Date.now() - x.pos.at < 24 * 3600_000) lost = x;
}
/** What you were in the middle of when Lumina ended unexpectedly (once). */
export function takeLost(): Spot | null {
  const x = lost;
  lost = null;
  return x;
}
