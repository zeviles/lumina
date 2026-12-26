// Is this title on a source the show we're looking for? Sites name the same show in many ways: English, romaji, both at
// once, spelled differently, words in another order, "2nd Season" / "S2" / "II", with or without the subtitle. This file
// is pure (no network, no state), so it can be measured against thousands of real names.

export interface Named {
  id?: number;
  type?: string | null;
  format?: string | null;
  seasonYear?: number | null;
  startDate?: { year?: number | null } | null;
  title: { english?: string | null; romaji?: string | null; native?: string | null; userPreferred?: string | null };
  synonyms?: string[] | null;
  /** Known to follow another entry: the series' plain name isn't this one's. */
  sequel?: boolean;
}

// ───────────── Reading a title ─────────────
const ORD: Record<string, string> = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5', sixth: '6', seventh: '7', eighth: '8', ninth: '9', tenth: '10' };
const CARD = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const ROMAN: Record<string, string> = { i: '1', ii: '2', iii: '3', iv: '4', v: '5', vi: '6', vii: '7', viii: '8', ix: '9', x: '10' };
const KANJI: Record<string, string> = { 一: '1', 二: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9', 十: '10' };
/** Words that say little on their own. */
const SMALL = new Set(['a', 'an', 'of', 'to', 'and', 'in', 'on', 'at', 'for', 'is', 'no', 'wa', 'ga', 'o', 'ni', 'de', 'e', 'mo', 'ka', 'x', 'kara', 'desu', 'da']);

export interface Parsed {
  raw: string;
  /** The name's own words, spelled one way. */
  words: string[];
  joined: string;
  /** 0: the title names no season. */
  season: number;
  part: number;
  /** Which half of the ending: "The Final Chapters Special 2", "Kanketsu-hen Kouhen". */
  half: number;
  final: boolean;
  /** "Movie", "OVA", "Special" written in the title. */
  kind: '' | 'movie' | 'ova' | 'special';
  /** "Movie 14", "OVA 07". */
  kindNo: number;
  /** Says "(TV)". */
  tv: boolean;
  year: number;
  /** A bare 2 – 9 at the end, which may be a season ("Kaguya-sama 2") or part of the name ("Area 88"). */
  tail: number;
}

const DUB = /[([]\s*(?:eng(?:lish)?\s*)?(?:dub(?:bed)?|sub(?:bed)?)\s*[)\]]|\b(?:english )?(?:dub(?:bed)?|sub(?:bed)?)\b/gi;

/** One spelling for words that are romanised in several ways: "Shoujo / Shojo / Shōjo", "wo / o", "Senpai / Sempai". */
export function foldWord(w: string): string {
  if (w === 'wo') return 'o';
  return w
    .replace(/ou|oo|oh(?=[^aeiou]|$)/g, 'o')
    .replace(/uu/g, 'u')
    .replace(/dzu|du(?=$)/g, 'zu')
    .replace(/m(?=[bp])/g, 'n')
    .replace(/cch/g, 'tch');
}

const parsed = new Map<string, Parsed>();
export function parseTitle(title: string): Parsed {
  const hit = parsed.get(title);
  if (hit) return hit;
  let s = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(DUB, ' ')
    .replace(/[×✕✖]/g, 'x')
    .replace(/&/g, ' and ')
    .replace(/(?<=\p{L})\+(?=\s|$)/gu, ' plus')
    .replace(/(?<=[a-z])@(?=[a-z])/g, 'a')
    .replace(/['’‘`´ʼ]/g, '');
  let year = 0;
  s = s.replace(/[([]\s*((?:19|20)\d\d)\s*[)\]]/g, (_m, y: string) => ((year = +y), ' '));
  // 第2期, 2期, 第二季, シーズン2, 第2クール; 시즌 2, 2기
  let season = 0;
  let part = 0;
  const n = (x: string) => +(KANJI[x] ?? x);
  s = s
    .replace(/第?\s*(\d{1,2}|[一二三四五六七八九十])\s*(?:期|季|シーズン)|(?:シーズン|시즌)\s*(\d{1,2})|(\d{1,2})기(?=\s|$)/g, (_m, a: string, b: string, c: string) => ((season = n(a ?? b ?? c)), ' '))
    .replace(/第\s*(\d{1,2}|[一二三四五六七八九十])\s*(?:クール|部分?)/g, (_m, a: string) => ((part = n(a)), ' '));
  s = s.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
  s = s.replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?= (?:season|part|cour|stage|series)\b)/g, (w) => ORD[w]);
  s = s.replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1');
  s = s.replace(/(?<=\b(?:season|part|cour) )(one|two|three|four|five|six|seven|eight|nine|ten)\b/g, (w) => String(CARD.indexOf(w) + 1));
  const R = '(\\d{1,2}|viii|vii|vi|iv|ix|iii|ii|i|v|x)';
  const num = (x: string) => +(ROMAN[x] ?? x);
  // The ending as its own entry: "Kanketsu-hen", "THE FINAL CHAPTERS". Its halves are called part or special 1 and 2, or
  // zenpen and kouhen; none of these is a part of the season.
  let half = 0;
  s = s.replace(new RegExp(`\\b(?:kanketsu ?hen|(?:the )?final (?:chapters?|arc|act|part(?! ${R}\\b)))\\b(?: (?:(?:part|special|cour|pt) ${R}\\b|(zenpen|kouhen|kohen)\\b|special\\b))?`, 'g'), (_m, _not: string, a: string, b: string) => {
    half = a ? num(a) : b ? (b === 'zenpen' ? 1 : 2) : half;
    return ' kanketsu ';
  }).replace(/ {2,}/g, ' ').trim();
  // "Season 3 Part 2" isn't "3 part".
  s = s.replace(new RegExp(`\\b(?:part|cour|pt) ${R}\\b|(?<!\\b(?:season|saison|temporada|staffel|stagione|part|cour) )\\b(\\d{1,2}) (?:part|cour)\\b(?! ${R}\\b)`, 'g'), (_m, a: string, b: string) => ((part = num(a ?? b)), ' '));
  let final = false;
  s = s.replace(/\b(?:the )?(?:final|last) season\b/g, () => ((final = true), ' '));
  s = s.replace(new RegExp(`\\b(?:season|saison|temporada|staffel|stagione) ${R}\\b|\\b(\\d{1,2}) (?:season|saison|temporada|staffel|stagione)\\b|\\b(?:dai )?(\\d{1,2}) ki\\b|\\bs ?0?(\\d{1,2})\\b`, 'g'), (_m, a: string, b: string, c: string, d: string) => ((season = num(a ?? b ?? c ?? d)), ' '));
  // "Overlord II", "Mob Psycho 100 III": a Roman number at the end, or before a subtitle's words.
  if (!season) s = s.replace(/(?<=[\p{L}\p{N}] )(viii|vii|vi|iv|ix|iii|ii)\b/u, (w) => ((season = num(w)), ' '));
  let kind: Parsed['kind'] = '';
  let kindNo = 0;
  const is = (k: Parsed['kind']) => (_m: string, no?: string) => {
    kind ||= k;
    if (no) kindNo = +no;
    return ' ';
  };
  s = s.replace(/\b(?:the )?(?:movie|film|gekijouban|gekijoban)\b(?: 0?(\d{1,2})\b)?/g, is('movie')).replace(/劇場版|극장판/g, () => is('movie')(''));
  s = s.replace(/\b(?:ova|oav|oad)s?\b(?: 0?(\d{1,2})\b)?/g, is('ova')).replace(/\bspecials?\b(?: 0?(\d{1,2})\b)?/g, is('special'));
  const all = s.split(' ').filter(Boolean);
  const kept = all.filter((w) => !/^(?:the|tv|ona|season|uncensored|uncut|official|anime)$/.test(w));
  const words = (kept.length ? kept : all).map(foldWord);
  const last = words[words.length - 1];
  const tail = !season && words.length > 1 && /^[2-9]$/.test(last) && !/^\d+$/.test(words[words.length - 2]) ? +last : 0;
  const out: Parsed = { raw: title, words, joined: words.join(''), season, part, half, final, kind, kindNo, tv: / tv\b/.test(` ${s}`), year, tail };
  parsed.set(title, out);
  if (parsed.size > 20_000) parsed.delete(parsed.keys().next().value!);
  return out;
}

// ───────────── Comparing two names ─────────────
const weight = (w: string) => (/^\d+$/.test(w) ? 1.2 : SMALL.has(w) ? 0.25 : Math.min(1.3, 0.45 + w.length * 0.1));
const sum = (l: string[]) => l.reduce((a, w) => a + weight(w), 0);

/** Letters that differ, up to `max` (then max + 1). Two letters swapped count as one. */
function edits(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], before[j - 2] + 1);
      low = Math.min(low, cur[j]);
    }
    if (low > max) return max + 1;
    before = prev;
    prev = cur;
  }
  return prev[b.length];
}
const slack = (w: string) => (/\d/.test(w) ? 0 : w.length >= 9 ? 2 : w.length >= 5 ? 1 : 0);
const near = (a: string, b: string) => {
  const k = Math.min(slack(a), slack(b));
  return k > 0 && a[0] === b[0] && edits(a, b, k) <= k;
};

/** Two to four words of `l` in a row that make `w` when written together: the first and last of them (the last such run). */
function run(l: string[], w: string): [number, number] | null {
  for (let i = l.length - 2; i >= 0; i--) {
    if (!w.startsWith(l[i])) continue;
    let s = l[i];
    for (let j = i + 1; j < l.length && j < i + 4 && s.length < w.length; j++) {
      s += l[j];
      if (s === w) return [i, j];
    }
  }
  return null;
}

/** Which words of `a` are found in `b`, in any order; words written together on one side count ("Re Zero" / "ReZero"). */
function covered(a: string[], b: string[]): { hit: Set<number>; soft: number } {
  const hit = new Set<number>();
  let soft = 0;
  const free = new Map<string, number>();
  for (const w of b) free.set(w, (free.get(w) ?? 0) + 1);
  a.forEach((w, i) => {
    const n = free.get(w);
    if (n) {
      hit.add(i);
      free.set(w, n - 1);
    }
  });
  if (hit.size === a.length) return { hit, soft };
  const left = [...free].flatMap(([w, n]) => (n > 1 ? Array.from({ length: n }, () => w) : n ? [w] : []));
  if (left.length) {
    for (const w of left) {
      const at = run(a, w);
      if (at) for (let i = at[0]; i <= at[1]; i++) hit.add(i);
    }
    a.forEach((w, i) => !hit.has(i) && run(b, w) && hit.add(i));
    a.forEach((w, i) => {
      if (hit.has(i)) return;
      const at = left.findIndex((x) => near(w, x));
      if (at >= 0) {
        hit.add(i);
        left.splice(at, 1);
        soft += weight(w);
      }
    });
  }
  return { hit, soft };
}

/** How alike two names are (0..1), seasons and the like left aside. */
function alike(a: Parsed, b: Parsed, wa = a.words, wb = b.words): number {
  const ja = wa === a.words ? a.joined : wa.join('');
  const jb = wb === b.words ? b.joined : wb.join('');
  if (!ja || !jb) return 0;
  if (ja === jb) return 1;
  const A = covered(wa, wb);
  const B = covered(wb, wa);
  const ta = sum(wa);
  const tb = sum(wb);
  const ha = sum(wa.filter((_, i) => A.hit.has(i)));
  const hb = sum(wb.filter((_, i) => B.hit.has(i)));
  const missed = [...wa.filter((_, i) => !A.hit.has(i)), ...wb.filter((_, i) => !B.hit.has(i))];
  // The same words in another order, or differing in a letter or a small word.
  if (!missed.length) return 0.98 - 0.08 * Math.min(1, (A.soft + B.soft) / (ta + tb));
  let s = ((ha + hb - (A.soft + B.soft) * 0.15) / (ta + tb)) * 0.97;
  // A number only one of them has is another entry ("Gundam 00"), whatever the rest says.
  if (missed.some((w) => /^\d+$/.test(w))) s = Math.min(s, 0.6);
  return s;
}

const ENDING = foldWord('kanketsu');
/** Season, part, final and year have to agree, each written in whatever way. */
function sameEntry(a: Parsed, b: Parsed): false | [string[], string[]] {
  if ((a.part > 1 ? a.part : 0) !== (b.part > 1 ? b.part : 0)) return false;
  if ((a.half > 1 ? a.half : 0) !== (b.half > 1 ? b.half : 0)) return false;
  // "The Final Chapters" without "Final Season" in front is still the same ending.
  if (a.final !== b.final && !(a.words.includes(ENDING) && b.words.includes(ENDING))) return false;
  if (a.year && b.year && Math.abs(a.year - b.year) > 1) return false;
  let wa = a.words;
  let wb = b.words;
  let sa = a.season > 1 ? a.season : 0;
  let sb = b.season > 1 ? b.season : 0;
  // "Kaguya-sama 2" on one side, "… Season 2" on the other: a bare number at the end is the season.
  if (sa !== sb) {
    if (!sa && a.tail === sb) ((sa = sb), (wa = wa.slice(0, -1)));
    else if (!sb && b.tail === sa) ((sb = sa), (wb = wb.slice(0, -1)));
  }
  return sa === sb && [wa, wb];
}

/** How alike two titles are (0..1), with season and part numbers that must agree. */
export function titleScore(a: string, b: string): number {
  const x = parseTitle(a);
  const y = parseTitle(b);
  const w = sameEntry(x, y);
  return w ? alike(x, y, ...w) : 0;
}

// ───────────── A show against a source's title ─────────────
/** A title reduced to letters and digits in any script, for exact native-title matches. */
const nativeKey = (t: string) => t.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** "Frieren: Beyond Journey's End" → "Frieren". */
export const mainTitle = (t: string) => t.split(/\s*[:：]\s+|\s+[-–—~−]\s*|\s*[~〜]\s*|(?<=[^\s:]{4}):(?=[^\s\d])/)[0].trim();
/** "Attack on Titan Season 3 Part 2", "Overlord II" → the show's name alone, which finds it however a site counts. */
const N = '(?:\\d{1,2}|viii|vii|vi|iv|ix|iii|ii|v)';
const COUNT = new RegExp(`[\\s:,-]+(?:(?:the )?final season|(?:season|part|cour)\\s+${N}|(?:\\d{1,2}(?:st|nd|rd|th)|second|third|fourth|fifth|sixth)\\s+(?:season|part|cour)|[2-9]|viii|vii|vi|iv|ix|iii|ii)(?=$|[\\s:,(-]).*$`, 'i');
export const showName = (t: string) => {
  if (!COUNT.test(stripYear(t))) return t;
  const s = stripYear(t).replace(COUNT, '').replace(/[\s:,-]+$/, '').trim();
  return s.length >= 4 ? s : t;
};
const stripYear = (t: string) => t.replace(/\s*[([](?:19|20)\d\d[)\]]\s*$/, '');
export const namesOf = (m: Named): string[] => [...new Set([m.title.english, m.title.romaji, m.title.userPreferred, ...(m.synonyms ?? [])].filter((t): t is string => !!t?.trim()))];
const yearOf = (m: Named) => m.seasonYear ?? m.startDate?.year ?? 0;

/** True when a site's title only fits once the year is left out, so it could be the other version: check further. */
export function fitsWithoutYear(m: Named, title: string) {
  const names = namesOf(m);
  return names.some((n) => stripYear(n) !== n && titleScore(stripYear(n), title) >= 0.97) && !names.some((n) => stripYear(n) === n && titleScore(n, title) >= 0.95);
}

const scores = new WeakMap<Named, Map<string, number>>();
/** `against` for another entry of the series, remembered: the same few are asked for every result. */
function rivalFit(r: Named, title: string): number {
  let m = scores.get(r);
  if (!m) scores.set(r, (m = new Map()));
  let v = m.get(title);
  if (v === undefined) {
    if (m.size > 500) m.clear();
    m.set(title, (v = against(r, namesOf(r), title)));
  }
  return v;
}

function against(m: Named, names: string[], title: string): number {
  const t = parseTitle(title);
  const native = m.title.native ? nativeKey(m.title.native) : '';
  if (native && nativeKey(title) === native) return 1;
  let best = 0;
  const entry: Parsed[] = [];
  // "JoJo Part 7: Steel Ball Run" when only one of its names says Part 7: that holds for all its names.
  const all = names.map(parseTitle);
  const season = t.season > 1 && all.some((p) => p.season === t.season) ? t.season : 0;
  const part = t.part > 1 && all.some((p) => p.part === t.part) ? t.part : 0;
  for (const [i, n] of names.entries()) {
    let p = all[i];
    if ((season && !p.season) || (part && !p.part)) {
      const words = season && p.tail === season ? p.words.slice(0, -1) : p.words;
      p = { ...p, season: p.season || season, part: p.part || part, words, joined: words.join('') };
    }
    const w = sameEntry(p, t);
    if (!w) continue;
    entry.push(p);
    let s = alike(p, t, ...w);
    if (stripYear(n) !== n && !t.year) s = Math.min(s, 0.9);
    // "… OVA" is not the show itself, and film 2 is not film 1.
    if (p.kind && !t.kind) s = Math.min(s, 0.8);
    if (p.kind && t.kind && p.kind !== t.kind) s = Math.min(s, 0.84);
    if (p.kind && t.kind && p.kindNo !== t.kindNo && (p.kindNo > 1 || t.kindNo > 1)) s = Math.min(s, p.kindNo && t.kindNo ? 0.6 : 0.84);
    if (s > best) best = s;
  }
  // "Demon Slayer: Kimetsu no Yaiba": two of its names in one, or a name with words from another. All of the title is
  // accounted for and one whole name is in it.
  if (best < 0.95 && entry.length > 1 && (t.kind || !entry.some((p) => p.kind))) {
    const union = [...new Set(entry.flatMap((p) => p.words))];
    if (covered(t.words, union).hit.size === t.words.length && !t.kindNo && entry.some((p) => (!p.kind || p.kind === t.kind) && sum(p.words) >= 0.8 && covered(p.words, t.words).hit.size === p.words.length)) best = 0.95;
  }
  if (!best) return 0;
  // It is told apart by its year ("Fruits Basket (2019)"), and the site's title has none.
  if (!t.year && spelled(m, title) < 2 && [m.title.english, m.title.romaji].some((n) => n && stripYear(n) !== n)) best = Math.min(best, 0.95);
  // Film, OVA or special in the title: only if that's what this is.
  if (t.kind && !names.some((n) => parseTitle(n).kind === t.kind)) {
    const is = m.format === 'MOVIE' ? 'movie' : m.format === 'OVA' ? 'ova' : m.format === 'SPECIAL' ? 'special' : '';
    if (m.format && is !== t.kind && !(is && t.kind !== 'movie' && is !== 'movie')) best = Math.min(best, 0.6);
  }
  return best;
}

const literal = (t: string) => t.normalize('NFKC').toLowerCase().replace(/[☆★♥♡×]/g, (c) => (c === '×' ? 'x' : '-')).replace(/[\s.,:;\-–—~]+/g, '');
/** 2: written exactly like one of its own names, 1: like a synonym. */
const spelled = (m: Named, title: string) => {
  const t = literal(title);
  if ([m.title.english, m.title.romaji, m.title.userPreferred].some((n) => n && literal(n) === t)) return 2;
  return (m.synonyms ?? []).some((n) => literal(n) === t) ? 1 : 0;
};
const seriesWords = new WeakMap<Named[], Set<string>>();
/**
 * "Demon Slayer: Entertainment District Arc" for "Demon Slayer: Kimetsu no Yaiba Entertainment District Arc": only words
 * the whole series shares are left out, and all that sets this entry apart is there.
 */
function withoutSeriesName(names: string[], t: Parsed, rivals: Named[]): number {
  let shared = seriesWords.get(rivals);
  if (!shared) {
    // In at least two of five entries: "Kimetsu no Yaiba" is, "Mugen Train" (a film and an arc) isn't.
    const count = new Map<string, number>();
    for (const r of rivals) for (const w of new Set([r.title.english, r.title.romaji].flatMap((n) => (n ? parseTitle(n).words : [])))) count.set(w, (count.get(w) ?? 0) + 1);
    seriesWords.set(rivals, (shared = new Set([...count].filter(([, n]) => n >= rivals.length * 0.4).map(([w]) => w))));
  }
  for (const n of names) {
    const p = parseTitle(n);
    if (p.kind !== t.kind) continue;
    const w = sameEntry(p, t);
    if (!w || w[1].length >= w[0].length) continue;
    const own = w[0].filter((x) => !shared!.has(x));
    if (sum(own) < 0.9 || covered(w[1], w[0]).hit.size < w[1].length || covered(own, w[1]).hit.size < own.length) continue;
    const { hit } = covered(w[0], w[1]);
    if (w[0].every((x, i) => hit.has(i) || shared!.has(x))) return 0.93;
  }
  return 0;
}
const EXTRA = new Set(['MOVIE', 'OVA', 'SPECIAL', 'ONE_SHOT', 'MUSIC']);
/** Names from other catalogues without those that are another entry's: such lists link a wrong season now and then. */
export function ownNames(m: Named, more: string[], rivals: Named[]): string[] {
  const names = namesOf(m);
  return more.filter((t) => against(m, names, t) >= 0.95 || !rivals.some((r) => rivalFit(r, t) >= 0.95));
}

/**
 * How well a source's title fits a show, 0..1. `rivals`: other entries of the same series (sequels, films, the original):
 * a title that fits one of them better is theirs. null when they aren't known.
 */
export function fitOf(m: Named, title: string, rivals: Named[] | null, year?: number): number {
  // The same results come back for every name that is searched, on every source.
  let lists = fits.get(m);
  if (!lists) fits.set(m, (lists = new WeakMap()));
  let had = lists.get(rivals ?? ALONE);
  if (!had || had.size > 3000) lists.set(rivals ?? ALONE, (had = new Map()));
  const key = `${year ?? ''}|${title}`;
  let s = had.get(key);
  if (s === undefined) had.set(key, (s = fit(m, title, rivals, year)));
  return s;
}
const ALONE = {};
const fits = new WeakMap<Named, WeakMap<object, Map<string, number>>>();
function fit(m: Named, title: string, rivals: Named[] | null, year?: number): number {
  const names = namesOf(m);
  let s = against(m, names, title);
  const t = parseTitle(title);
  // Only the first half of the name ("Frieren", "Re:Zero"): fine when nothing else in the series goes by that.
  if (s < 0.88 && !t.season && !t.part && !t.half && !t.final && !t.kind) {
    const short = names.slice(0, 4).some((n) => {
      const h = mainTitle(n);
      return h !== n && h.length >= 4 && parseTitle(h).joined === t.joined;
    });
    const whole = !EXTRA.has(m.format ?? '') || rivals?.length === 0;
    // A sequel named by its arc: the plain name is the first one's, whether or not that one is spelled the same.
    const mains = new Set(names.slice(0, 3).map((n) => parseTitle(mainTitle(n)).joined));
    const own = yearOf(m) || 9999;
    const later = !!rivals?.some((r) => !EXTRA.has(r.format ?? '') && (yearOf(r) || 9999) < own && [r.title.english, r.title.romaji].some((n) => n && mains.has(parseTitle(mainTitle(n)).joined)));
    const numbered = m.sequel || names.some((n) => parseTitle(n).season > 1 || parseTitle(n).tail > 1);
    if (short && whole && !later && !numbered) s = Math.max(s, rivals ? 0.88 : 0.8);
  }
  if (s < 0.9 && rivals?.length) s = Math.max(s, withoutSeriesName(names, t, rivals));
  if (s >= 0.83 && rivals?.length) {
    const theirs = rivals.map((r) => rivalFit(r, title));
    const other = Math.max(...theirs);
    // Two entries go by this name: it belongs to the one that is spelled exactly so ("K-ON!" / "K-ON!!", "Gintama'"),
    // and a plain name to the show rather than its film or OVA.
    const mine = spelled(m, title);
    if (rivals.some((r, i) => theirs[i] >= s - 0.01 && (spelled(r, title) > mine || (mine < 2 && EXTRA.has(m.format ?? '') && !t.kind && !EXTRA.has(r.format ?? ''))))) s = Math.min(s, 0.8);
    if (s < 0.97 && other >= 0.97) s = Math.min(s, 0.6);
    else if (other > s + 0.02) s = Math.min(s, 0.8);
  }
  // A site with only one of two versions often leaves the year out. Which one it is shows in its year or its episodes
  // (`fitsWithoutYear` in autoSource.ts).
  if (s > 0.5 && s < 0.9 && !t.year && !t.kind && fitsWithoutYear(m, title)) s = 0.9;
  if (s >= 0.9 && t.tv && m.format === 'TV') s += 0.01;
  const own = yearOf(m);
  const y = t.year || year || 0;
  // Same name, years apart: the other version. (Manga sites list the year of their translation.)
  if (s && own && y && m.type !== 'MANGA') {
    const off = Math.abs(own - y);
    if (off >= 3) s = Math.min(s - 0.1, 0.8);
    else if (off >= 2) s -= 0.03;
  }
  return Math.max(0, s);
}

/**
 * The entry of the series a title names when it isn't this one: "Attack on Titan Season 2" under The Final Chapters.
 * Only when it clearly does; a title that merely fits badly (a nickname, another language) says nothing.
 */
export function otherEntry(m: Named, title: string, rivals: Named[] | null): Named | null {
  if (!rivals?.length || fitOf(m, title, rivals) >= 0.85) return null;
  let best: Named | null = null;
  let top = 0.9;
  for (const r of rivals) {
    const s = fitOf(r, title, [m, ...rivals.filter((x) => x !== r)]);
    if (s >= top) [best, top] = [r, s + 1e-6];
  }
  return best;
}

/**
 * Without the rest of the series: a title of the same show with a season, part or ending half that none of this one's
 * names has ("Attack on Titan Season 2" under The Final Chapters Special 2). A title without numbers says nothing.
 */
export function numberClash(m: Named, title: string): boolean {
  const t = parseTitle(title);
  if (!(t.season > 1 || t.part > 1 || t.half > 1) || fitOf(m, title, null) > 0) return false;
  const names = namesOf(m);
  const own = names.map(parseTitle);
  if (own.some((p) => (t.season > 1 && p.season === t.season) || (t.part > 1 && p.part === t.part) || (t.half > 1 && p.half === t.half))) return false;
  const show = parseTitle(showName(title)).joined;
  return show.length >= 4 && names.some((n) => parseTitle(showName(n)).joined === show || parseTitle(mainTitle(n)).joined === show);
}

// ───────────── What to type into a source's search ─────────────
const tidy = (t: string) => t.replace(/[‘’´`]/g, "'").replace(/[“”"]/g, '').replace(/×/g, 'x').replace(/[:!?~〜★☆♥♡]/g, ' ').replace(/\s+/g, ' ').trim();
const latin = (t: string) => /[a-z]/i.test(t) && !/[\u0400-\u{10ffff}]/u.test(t.replace(/[\u2010-\u2030★☆♥♡×]/g, ''));

/** A name without the edition other catalogues add to it: "(Fan Colored)", "- Digital Colored Comics". */
const plainEdition = (t: string) =>
  t.replace(/\s*[([][^()[\]]*\b(?:official|fan|digital|full|colou?r(?:ed)?|volumes?)\b[^()[\]]*[)\]]\s*$/i, '').replace(/\s*[-–:]\s*(?:official|fan|digital|full)\s+colou?r(?:ed)?\b.*$/i, '').trim() || t;

/**
 * Search words for a show in two rounds. The first: its names, as a person would type them. The second, when that found
 * nothing sure: other catalogues' names for it, then less and less of the name (its first words, its rarest word),
 * because many sites only find titles that contain exactly what was typed. The results are judged by `fitOf` either way.
 */
export function searchRounds(m: Named, more: string[] = []): [string[], string[]] {
  const seen = new Set<string>();
  const add = (list: string[], t?: string | null) => {
    const q = t ? tidy(t) : '';
    if (q.length < 2 || seen.has(q.toLowerCase())) return;
    seen.add(q.toLowerCase());
    list.push(q);
  };
  const { english, romaji, native } = m.title;
  const other = (m.synonyms ?? []).filter((t) => latin(t) && t.replace(/[^a-z0-9]/gi, '').length > 3);
  const first: string[] = [];
  for (const t of [english, romaji]) if (t) (add(first, t), add(first, stripYear(t)));
  for (const t of [english, romaji]) if (t) add(first, showName(t));
  for (const t of [romaji, english]) if (t && mainTitle(t).length >= 3) add(first, mainTitle(t));
  for (const t of other.slice(0, 2)) add(first, t);
  if (m.type === 'MANGA') add(first, native);
  const second: string[] = [];
  // "… (Official Colored)" finds nothing its plain name doesn't.
  const others = more.filter(latin).map(plainEdition).filter((t) => !seen.has(tidy(t).toLowerCase()));
  for (const t of others.slice(0, 4)) add(second, t);
  for (const t of [english, romaji, ...others.slice(0, 1)]) {
    if (!t) continue;
    const words = tidy(mainTitle(t)).split(' ').filter((w) => !/^(?:the|season|part|\d+(?:st|nd|rd|th))$/i.test(w));
    const big = words.filter((w) => !SMALL.has(w.toLowerCase()));
    // Up to the second word that means something: "Sousou no Frieren Beyond" → "Sousou no Frieren".
    const until = big.length > 2 ? words.indexOf(big[1]) + 1 : 0;
    if (until) add(second, words.slice(0, until).join(' '));
    const rare = [...big].sort((a, b) => b.length - a.length)[0];
    if (rare && rare.length >= 5) add(second, rare.replace(/'s?$/, ''));
  }
  for (const t of other.slice(2, 4)) add(second, t);
  if (m.type !== 'MANGA') add(second, native);
  return [first, second];
}
