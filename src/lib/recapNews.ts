// When a recap is offered on Home, and when a new badge is told.
import { openRecap, navigate } from '../nav';
import { getState } from '../state';
import { badgesOf, labelOf, recapId, recapList, TIERS } from './recap';
import { toast } from './toast';

const SEEN = 'lumina.recapSeen.v1';
const read = <T,>(k: string, none: T): T => {
  try {
    return (JSON.parse(localStorage.getItem(k) ?? 'null') as T) ?? none;
  } catch {
    return none;
  }
};
const write = (k: string, v: unknown) => {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* told once more */
  }
};
export function markRecapSeen(id: string) {
  const seen = read<string[]>(SEEN, []);
  if (!seen.includes(id)) write(SEEN, [...seen, id].slice(-60));
}

/** The recap that is due: the year from 10 December to the end of January, last month in the first week of a month. */
export function dueRecap(now = new Date()): { id: string; label: string } | null {
  const y = now.getFullYear();
  const m = now.getMonth();
  const id = m === 11 && now.getDate() >= 10 ? recapId(y) : m === 0 ? recapId(y - 1) : now.getDate() <= 7 ? recapId(y, m - 1) : '';
  if (!id || read<string[]>(SEEN, []).includes(id)) return null;
  return recapList(getState()).find((x) => x.id === id)?.enough ? { id, label: labelOf(id) } : null;
}

const BADGES = 'lumina.badges.v1';
/** After watching or reading: a badge that is new is told, once. What was there the first time is not news. */
export function tellBadges() {
  const had = read<Record<string, number> | null>(BADGES, null);
  const now = badgesOf(getState());
  const next = { ...had };
  const fresh = now.filter((b) => b.tier > (had?.[b.id] ?? 0));
  for (const b of fresh) next[b.id] = b.tier;
  if (!had || fresh.length) write(BADGES, next);
  if (!had || !fresh.length) return;
  const b = fresh.sort((a, z) => z.tier - a.tier)[0];
  toast(fresh.length > 1 ? `${fresh.length} new badges, among them “${b.name}” in ${TIERS[b.tier]}` : `New badge: “${b.name}” in ${TIERS[b.tier]}`, 'success', { label: 'Show', run: () => navigate({ name: 'stats' }) });
}
export { openRecap };
