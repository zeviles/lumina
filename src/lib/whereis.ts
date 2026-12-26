// What is known about a title on each source: its entry there, which episodes or chapters it has, in Sub and in Dub.
// Kept on the device, so a title is found again at once, and Lumina can say what is missing and who has it.
import { idbGet, idbSet } from './idb';

export type Kind = 'anime' | 'manga';
export interface Held {
  at: number;
  /** Not on this source. */
  none?: boolean;
  itemId?: string;
  title?: string;
  /** Whole episode / chapter numbers, as [from, to] stretches. */
  nums?: Stretch[];
  /** The entry and the episodes of the Dub, if they are told apart from the Sub's. */
  dubItem?: string;
  dubNums?: Stretch[];
  /** Seen in this audio; undefined = nobody looked yet. */
  sub?: boolean;
  dub?: boolean;
}
export type Stretch = [number, number];

const HOUR = 3600_000;
const all = new Map<string, Record<string, Held>>();
const loading = new Map<string, Promise<Record<string, Held>>>();
const keyOf = (mediaId: number, kind: Kind) => `where:1:${kind}:${mediaId}`;

export function whereIs(mediaId: number, kind: Kind): Promise<Record<string, Held>> {
  const key = keyOf(mediaId, kind);
  const now = all.get(key);
  if (now) return Promise.resolve(now);
  let p = loading.get(key);
  if (!p) {
    p = idbGet<{ sources: Record<string, Held> }>(key).then((v) => {
      const got = { ...(v?.sources ?? {}), ...(all.get(key) ?? {}) };
      all.set(key, got);
      loading.delete(key);
      if (all.size > 200) all.delete(all.keys().next().value!);
      return got;
    });
    loading.set(key, p);
  }
  return p;
}
export async function noteWhere(mediaId: number, kind: Kind, extId: string, held: Partial<Held>) {
  const now = await whereIs(mediaId, kind);
  const was = now[extId];
  // Found after all, or gone: nothing of what was known before counts.
  const next = held.none || was?.none ? { at: Date.now(), ...held } : { ...was, at: was?.at ?? Date.now(), ...held };
  now[extId] = next;
  void idbSet(keyOf(mediaId, kind), { at: Date.now(), sources: now });
}
/** Still good enough to go by? A finished title hardly changes, a running one gets new episodes. */
export const fresh = (h: Held | undefined, running: boolean) => !!h && Date.now() - h.at < (h.none ? 12 : running ? 3 : 72) * HOUR;

// ───────────── Stretches of numbers ─────────────
/** 1, 2, 3, 7 → [1–3], [7–7]. Parts of a chapter (10.1, 10.2) count as that chapter; an episode 12.5 is an extra. */
export function stretches(numbers: number[], kind: Kind): Stretch[] {
  const whole = kind === 'manga' ? numbers.map(Math.floor) : numbers.filter((n) => Number.isInteger(n));
  const out: Stretch[] = [];
  for (const n of [...new Set(whole)].filter((x) => x > 0).sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && n === last[1] + 1) last[1] = n;
    else out.push([n, n]);
  }
  return out;
}
export const countIn = (s: Stretch[]) => s.reduce((n, [a, b]) => n + b - a + 1, 0);
export const topOf = (s: Stretch[]) => s[s.length - 1]?.[1] ?? 0;
/** What `have` lacks of 1 … `total`. */
export function lacking(have: Stretch[], total: number): Stretch[] {
  if (!total || !have.length) return total ? [[1, total]] : [];
  // A film numbered 0 or 5, or a season numbered on from the one before (13 – 24 of 12): it's all there.
  if (total === 1 || countIn(have) >= total) return [];
  const shift = have[0][0] > total ? have[0][0] - 1 : 0;
  const out: Stretch[] = [];
  let next = 1;
  for (const [a, b] of have) {
    if (a - shift > next) out.push([next, Math.min(total, a - shift - 1)]);
    next = Math.max(next, b - shift + 1);
    if (next > total) break;
  }
  if (next <= total) out.push([next, total]);
  return out.filter(([a, b]) => a <= b);
}
export const minus = (from: Stretch[], take: Stretch[]): Stretch[] => {
  const out: Stretch[] = [];
  for (const [a, b] of from) {
    let at = a;
    for (const [x, y] of take) {
      if (y < at || x > b) continue;
      if (x > at) out.push([at, x - 1]);
      at = y + 1;
    }
    if (at <= b) out.push([at, b]);
  }
  return out;
};
/** "1–12, 14" (long lists are cut short). */
export function sayStretches(s: Stretch[], max = 4): string {
  const say = s.slice(0, max).map(([a, b]) => (a === b ? `${a}` : b === a + 1 ? `${a}, ${b}` : `${a}–${b}`));
  return say.join(', ') + (s.length > max ? ` and ${countIn(s.slice(max))} more` : '');
}
/**
 * How far a source really gets: the highest number that has others right before it. One stray "chapter 1000" among 1 – 80
 * says nothing.
 */
export function lastSolid(s: Stretch[]): number {
  for (let i = s.length - 1; i >= 0; i--) {
    const [a, b] = s[i];
    if (i === 0 || b - a >= 2 || a - s[i - 1][1] <= 5) return b;
  }
  return 0;
}
