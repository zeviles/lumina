// Which episodes of a source's entry belong to this title? Sites split a series differently from AniList: both halves
// of a season in one entry, every season numbered on, or a later part that starts at episode 60. Pure, so it can be
// tested without sources.

export interface Piece {
  group: string;
  part?: number;
  episodes?: number | null;
}

/**
 * The stretch [from, to] of an entry with these episode numbers that is `seasons[at]`, or null when the entry is fine as
 * it is (or nothing certain can be said). Only for an entry that was matched by name.
 */
export function cutFor(seasons: Piece[], at: number, numbers: number[], own = seasons[at]?.episodes ?? 0): [number, number] | null {
  const me = seasons[at];
  const nums = numbers.filter((n) => n > 0);
  if (!me || !nums.length) return null;
  const top = Math.max(...nums);
  const low = Math.min(...nums);
  /** Episodes of the entries from `a` up to (not including) `b`; NaN when one isn't known. */
  const count = (a: number, b: number) => seasons.slice(a, b).reduce((n, s) => n + (s.episodes || NaN), 0);
  const inGroup = (i: number) => i === at || (!!me.part && seasons[i]?.group === me.group && !!seasons[i].part);
  let first = at;
  while (first > 0 && inGroup(first - 1)) first--;
  let last = at;
  while (last < seasons.length - 1 && inGroup(last + 1)) last++;
  if (!own && at !== last) return null;
  // Every season in one entry, found under the first one's name: the later seasons are titles of their own here.
  if (at === 0 && at === last && own && seasons[1]?.episodes && top >= own + seasons[1].episodes * 0.6) return low <= own ? [1, own] : null;
  const cut = (before: number): [number, number] | null => {
    const from = low + before;
    return from <= top ? [from, own ? from + own - 1 : 99999] : null;
  };
  if (low > 1) {
    // Numbered on from an earlier entry: from season 1 ("60 – 87") or within this season ("13 – 22").
    for (let j = at; j >= first; j--) if (low - 1 === count(0, j) || (j > first && low - 1 === count(first, j))) return cut(count(j, at));
    return null;
  }
  if (own && top <= own) return null; // this one alone
  // The whole season from its first part on.
  const before = count(first, at);
  if (first < at && top > before) return cut(before);
  if (first === at) return at !== last ? [low, low + own - 1] : null;
  // Only some of the parts together ("The Final Season Part 3" holds the two last specials).
  for (let j = at; j > first; j--) for (let k = at; k <= last; k++) if (count(j, k + 1) === top) return cut(count(j, at));
  return null;
}

/** The entry only has later seasons ("Re:Zero" with episodes 39 – 85 isn't season 1). */
export function startsLater(seasons: Piece[], at: number, numbers: number[]): boolean {
  const nums = numbers.filter((n) => n > 0);
  const end = seasons.slice(0, at + 1).reduce((n, s) => n + (s.episodes || NaN), 0);
  return at >= 0 && at < seasons.length - 1 && nums.length > 0 && Math.min(...nums) > end;
}

/**
 * An entry of the same name that can't be this title: the film of a series (one episode against 25), or the series
 * instead of its film. Only said of finished titles; a short list is normal while a show is airing.
 */
export function wrongLength(m: { type?: string | null; status?: string | null; episodes?: number | null }, numbers: number[]): boolean {
  if (m.type === 'MANGA' || m.status !== 'FINISHED' || !m.episodes || !numbers.length) return false;
  const n = new Set(numbers.map(Math.floor)).size;
  return (n === 1 && m.episodes >= 6) || (m.episodes === 1 && n >= 8);
}
