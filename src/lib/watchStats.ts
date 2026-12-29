// What History knows about your watching and reading, in a few numbers.
import type { getState } from '../state';

type S = Pick<ReturnType<typeof getState>, 'watch' | 'readPos'>;
export interface WatchStats {
  seconds: number;
  week: number;
  episodes: number;
  chapters: number;
}

export function watchStats(s: S, now = Date.now()): WatchStats {
  const out = { seconds: 0, week: 0, episodes: 0, chapters: 0 };
  for (const w of Object.values(s.watch)) {
    if (!(w.d > 0)) continue;
    const done = !!w.c || w.t >= w.d - 60;
    const secs = done ? w.d : Math.max(0, Math.min(w.t, w.d));
    out.seconds += secs;
    if (now - w.at < 7 * 86400_000) out.week += secs;
    if (done) out.episodes++;
  }
  for (const r of Object.values(s.readPos)) if (r.total > 0 && r.page >= r.total - 1) out.chapters++;
  return out;
}

export function spell(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return h < 100 && m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}
