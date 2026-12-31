// Works out a whole series from AniList's links: which entries are its seasons, what their numbers are, which
// films and specials sit between them, and the order to watch it all in. Nothing here depends on a title saying
// "Season 2": AniList's PREQUEL / SEQUEL links decide what belongs together, whatever each entry is called, so new
// seasons turn up by themselves. No network in this file (seasons.ts loads the entries).

import { parseTitle } from './titleMatch';
export interface StoryTitle {
  romaji?: string | null;
  english?: string | null;
  native?: string | null;
  userPreferred?: string | null;
}
export interface StoryNode {
  id: number;
  type?: string | null;
  format?: string | null;
  status?: string | null;
  isAdult?: boolean | null;
  duration?: number | null;
  episodes?: number | null;
  chapters?: number | null;
  popularity?: number | null;
  seasonYear?: number | null;
  startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
  title: StoryTitle;
  synonyms?: string[] | null;
  countryOfOrigin?: string | null;
  coverImage?: { large?: string | null } | null;
  relations?: { edges: { relationType: string; node: StoryNode }[] };
}

export interface Season {
  id: number;
  /** "Season 1", "Season 3 Part 2"… */
  label: string;
  /** The season an entry belongs to ("Season 3" for "Season 3 Part 2"); parts of one season share it. */
  group: string;
  /** 1, 2, … when the season is split into parts or cours on AniList; undefined for a whole season. */
  part?: number;
  /** What this season is called besides its number ("Stone Wars", "Entertainment District Arc"). */
  arc?: string;
  title: string;
  year?: number | null;
  episodes?: number | null;
  status?: string | null;
  isAdult?: boolean;
}
export type StoryKind = 'season' | 'movie' | 'ova' | 'special' | 'short' | 'recap' | 'version' | 'spinoff';
/** One entry of the series, in watch order. */
export interface StoryEntry {
  id: number;
  kind: StoryKind;
  /** Part of the story itself. The rest (side stories, recaps, spin-offs, other versions) can be skipped. */
  main: boolean;
  label: string;
  title: string;
  cover?: string;
  year?: number | null;
  episodes?: number | null;
  chapters?: number | null;
  duration?: number | null;
  status?: string | null;
  format?: string | null;
  country?: string | null;
  isAdult?: boolean;
  /** For a recap or another version: the season it retells. */
  of?: number;
}
export interface Story {
  /** The show's own name, without any season. */
  name: string;
  seasons: Season[];
  /** Everything, in watch order: seasons with the films, OVAs and specials where they belong. */
  entries: StoryEntry[];
  /** The same story in other forms, and what is loosely tied to it: the manga of an anime, novels, crossovers. */
  kin?: Kin[];
  /** A comic that hangs off a bigger one (a spin-off, a side story): the main one. */
  parent?: number;
}
/** Something tied to the series that isn't part of its own watch or reading order. */
export interface Kin {
  id: number;
  type: 'ANIME' | 'MANGA';
  format?: string | null;
  country?: string | null;
  /** How it's tied to it, in AniList's words (ADAPTATION, SPIN_OFF, CHARACTER…). */
  rel: string;
  title: StoryTitle;
  cover?: string;
  year?: number | null;
  /** 20130821, for putting novels in their place. */
  date: number;
  status?: string | null;
  popularity?: number | null;
  isAdult?: boolean;
}
/** What a comic is called where it comes from. */
export const comicName = (country?: string | null) => (country === 'KR' ? 'Manhwa' : country === 'CN' || country === 'TW' || country === 'HK' ? 'Manhua' : 'Manga');

const SEASON_FORMATS = new Set(['TV', 'TV_SHORT', 'ONA']);
const CHAIN = new Set(['PREQUEL', 'SEQUEL']);
const EXTRA = new Set(['SIDE_STORY', 'SUMMARY', 'COMPILATION', 'ALTERNATIVE', 'SPIN_OFF', 'PARENT', 'CONTAINS']);
export const kindOf = (n: Pick<StoryNode, 'type' | 'format'>) => (n.type === 'MANGA' ? 'manga' : 'anime');
const skipped = (n: StoryNode) => n.format === 'MUSIC' || n.format === 'NOVEL';

/** Links worth following from an entry: the ones the story runs through, of the same kind. */
export const chainLinks = (n: StoryNode): number[] =>
  (n.relations?.edges ?? []).filter((e) => CHAIN.has(e.relationType) && kindOf(e.node) === kindOf(n) && !skipped(e.node)).map((e) => e.node.id);
/** The series an OVA, film or side story without seasons of its own belongs to. */
export const parentOf = (n: StoryNode): number | undefined =>
  (n.relations?.edges ?? []).find((e) => ['PARENT', 'SIDE_STORY', 'ALTERNATIVE'].includes(e.relationType) && kindOf(e.node) === kindOf(n) && (SEASON_FORMATS.has(e.node.format ?? '') || (e.node.type === 'MANGA' && !skipped(e.node))))?.node.id;

// ───────────── Dates ─────────────
const dateOf = (n: StoryNode): number => {
  const d = n.startDate;
  const y = d?.year ?? n.seasonYear;
  return y ? y * 10000 + (d?.month ?? 12) * 100 + (d?.day ?? 28) : 0;
};
/** Release order, which is the order to watch in. An entry without a date comes right after what it continues. */
function inOrder(list: StoryNode[]): StoryNode[] {
  const byId = new Map(list.map((n) => [n.id, n]));
  const memo = new Map<number, number>();
  const when = (n: StoryNode, depth = 0): number => {
    const hit = memo.get(n.id);
    if (hit !== undefined) return hit;
    let at = dateOf(n);
    if (!at) {
      memo.set(n.id, 99999999);
      const before = (n.relations?.edges ?? []).filter((e) => e.relationType === 'PREQUEL' && byId.has(e.node.id)).map((e) => byId.get(e.node.id)!);
      at = before.length && depth < 20 ? Math.max(...before.map((b) => when(b, depth + 1))) + 0.01 : 99999999;
    }
    memo.set(n.id, at);
    return at;
  };
  // Same day: the one that continues the other comes second.
  const follows = (a: StoryNode, b: StoryNode) => !!a.relations?.edges.some((e) => e.relationType === 'PREQUEL' && e.node.id === b.id);
  return [...list].sort((a, b) => when(a) - when(b) || (follows(a, b) ? 1 : follows(b, a) ? -1 : a.id - b.id));
}

// ───────────── Names and numbers ─────────────
const WORDS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10 };
const ROMAN: Record<string, number> = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
const KANJI: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
const num = (w?: string): number | undefined => {
  const k = (w ?? '').toLowerCase();
  return Number(k) || WORDS[k] || ROMAN[k] || KANJI[k] || undefined;
};
const NUM = '(\\d{1,2}|x|ix|iv|v?i{1,3}|v)';
const ORD = '(\\d{1,2}(?=st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)(?:st|nd|rd|th)?';
const SEASON_RE = [new RegExp(`\\bseason\\s*${NUM}\\b`, 'i'), new RegExp(`\\b${ORD}[\\s-]+season\\b`, 'i'), /第\s*(\d{1,2}|[一二三四五六七八九十])\s*[期季]/, /\b(?:dai\s+)?(\d{1,2})[\s-]*ki\b/i, /(?:^|\s)S(\d{1,2})\b/];
const PART_RE = [new RegExp(`\\b(?:part|cour)\\.?\\s*${NUM}\\b`, 'i'), new RegExp(`\\b${ORD}[\\s-]+(?:part|cour)\\b`, 'i'), /第\s*(\d{1,2}|[一二三四五六七八九十])\s*(?:クール|部分)/];
const find = (text: string, res: RegExp[]): number | undefined => {
  for (const re of res) {
    const n = num(re.exec(text)?.[1]);
    if (n) return n;
  }
  return undefined;
};

const key = (w: string) => w.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
/** What a title adds to the show's name ("Dr. STONE: STONE WARS" → "STONE WARS"), and how much of the name it had. */
export function afterName(title: string, name: string): { rest: string; shared: number; full: boolean } {
  const words = title.trim().split(/\s+/);
  const base = name.trim().split(/\s+/).map(key).filter(Boolean);
  let w = 0;
  let b = 0;
  while (w < words.length && b < base.length) {
    const k = key(words[w]);
    if (!k) w++;
    else if (k === base[b]) {
      w++;
      b++;
    } else {
      // "Dr.STONE:" is "Dr. STONE" written as one word.
      let n = 1;
      let joined = base[b];
      while (joined.length < k.length && b + n < base.length) joined += base[b + n++];
      if (joined === k && n > 1) {
        w++;
        b += n;
        continue;
      }
      // "Tokyo Ghoul:re": the name ends in the middle of the word.
      const cut = words[w].search(/[:：]/);
      if (cut < 1 || key(words[w].slice(0, cut)) !== base[b]) break;
      words[w] = words[w].slice(cut + 1);
      b++;
    }
  }
  // A word of the name cut in half ("Re:" / "Re:ZERO") isn't shared; a lone "the" isn't a name.
  const real = b > 1 || (b === 1 && base[0].length > 2);
  return real ? { rest: words.slice(w).join(' '), shared: b, full: b === base.length } : { rest: title.trim(), shared: 0, full: false };
}
/** Takes "(TV)", years, season and part numbers and loose punctuation off, leaving the name of the arc. */
function arcName(rest: string): string {
  let s = rest.replace(/\((?:TV|ONA|OVA|\d{4})\)/gi, ' ');
  for (const re of [...SEASON_RE, ...PART_RE]) s = s.replace(re, ' ');
  s = s.replace(/^\s*(?:II|III|IV|V|VI|VII|VIII|IX|[2-9])(?=$|[\s:\-–—])/, ' ');
  return s
    .replace(/\(\s*\)/g, ' ')
    .replace(/^[\s:;,.~–—\-・|/'°!?]+/, '')
    .replace(/[\s:;,~–—\-・|/(]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface Numbers {
  season?: number;
  /** The title itself says it (not just one of its other names). */
  sure: boolean;
  part?: number;
  sureP: boolean;
}
const most = (list: (number | undefined)[]): number | undefined => {
  const count = new Map<number, number>();
  for (const n of list) if (n) count.set(n, (count.get(n) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
};
export function numbersOf(n: StoryNode, first: StoryNode, before?: StoryNode): Numbers {
  const names = [first.title.english, first.title.romaji].filter((t): t is string => !!t);
  // "Boruto … Part 2" shares nothing with "Naruto", but it does with the entry before it.
  const last = [before?.title.english, before?.title.romaji].filter((t): t is string => !!t);
  const against = (text: string, list: string[]) => list.map((x) => afterName(text, x)).sort((a, b) => b.shared - a.shared)[0] ?? { rest: text, shared: 0, full: false };
  const read = (t: string) => {
    const text = t.normalize('NFKC');
    let best = against(text, names);
    if (!best.shared) best = against(text, last);
    let season = find(best.rest, SEASON_RE);
    // "Overlord II", "Mob Psycho 100 III", "Dr. STONE 2": a number right after the whole name.
    if (!season && best.full) season = num(/^\s*(II|III|IV|V|VI|VII|VIII|IX|[2-9])(?=$|\s*[:\-–—(]|\s+(?:part|cour)\b)/.exec(best.rest)?.[1]);
    return { season, part: best.shared ? find(best.rest, PART_RE) : undefined };
  };
  const own = [n.title.english, n.title.romaji].filter((t): t is string => !!t).map(read);
  const other = [n.title.native, ...(n.synonyms ?? [])].filter((t): t is string => !!t).map(read);
  const season = most(own.map((x) => x.season));
  const part = most(own.map((x) => x.part));
  return { season: season ?? most(other.map((x) => x.season)), sure: !!season, part: part ?? most(other.map((x) => x.part)), sureP: !!part };
}

// ───────────── Putting it together ─────────────
const LABEL: Record<string, string> = { MOVIE: 'Movie', OVA: 'OVA', SPECIAL: 'Special', ONA: 'ONA', TV: 'TV', TV_SHORT: 'Shorts', MANGA: 'Manga', ONE_SHOT: 'One shot' };

/** The whole series `id` is in. `nodes`: every entry loaded so far, with its links. */
export function buildStory(nodes: Map<number, StoryNode>, id: number, titleOf: (t: StoryTitle) => string): Story | null {
  const start = nodes.get(id);
  if (!start) return null;
  const manga = kindOf(start) === 'manga';
  const walk = (from: number) => {
    const seen = new Map<number, StoryNode>();
    const todo = [from];
    while (todo.length) {
      const n = nodes.get(todo.pop()!);
      if (!n || seen.has(n.id) || skipped(n)) continue;
      seen.set(n.id, n);
      todo.push(...chainLinks(n));
    }
    return seen;
  };
  const hasSeason = (m: Map<number, StoryNode>) => [...m.values()].some((n) => manga || SEASON_FORMATS.has(n.format ?? ''));
  let chain = walk(id);
  // An OVA or film off to the side: the series is the one it belongs to.
  if (!hasSeason(chain)) {
    const parent = [...chain.values()].map(parentOf).find((p) => p && nodes.has(p));
    if (parent) chain = walk(parent);
  }
  const list = inOrder([...chain.values()]);

  // Which of them are seasons. A web series or short next to full-length seasons is an extra (a 3-minute gag
  // series between two seasons), and so is a single web episode.
  const minutes = list.filter((n) => n.format === 'TV' && n.duration).map((n) => n.duration!);
  const usual = minutes.length ? Math.max(...minutes) : 0;
  const announced = (n: StoryNode) => !n.format && n.status === 'NOT_YET_RELEASED';
  const isSeason = (n: StoryNode) =>
    manga
      ? n.format !== 'ONE_SHOT'
      : n.format === 'TV' || announced(n) || (SEASON_FORMATS.has(n.format ?? '') && !(usual >= 15 && n.duration && n.duration < usual / 2) && !(n.episodes === 1 && list.some((x) => x.format === 'TV')));
  // A special, OVA or web episode that carries on a season by its own name ("The Final Season Part 3" after "… Part 2",
  // "Season 3" after "Season 2") is the next part of it, whatever its format says.
  const readings = (n: StoryNode) => [n.title.english, n.title.romaji, ...(n.synonyms ?? [])].flatMap((t) => (t ? [parseTitle(t)] : [])).filter((p) => !p.kind && p.words.length);
  const carriesOn = (n: StoryNode, prev: StoryNode) => {
    if (n.format === 'MOVIE' || (usual && n.duration && n.duration < usual / 2)) return false;
    const had = readings(prev);
    return readings(n).some((p) =>
      had.some((q) => p.joined === q.joined && p.final === q.final && ((p.season === q.season && p.part > 1 && p.part === Math.max(1, q.part) + 1) || (p.part < 2 && p.season > 1 && p.season === Math.max(1, q.season) + 1))),
    );
  };
  let chosen: StoryNode[] = [];
  for (const n of list) {
    const prev = chosen[chosen.length - 1];
    if (isSeason(n) || (!manga && prev && carriesOn(n, prev))) chosen.push(n);
  }
  // No TV at all (Hellsing Ultimate): the OVA series, or failing that the films, are what there is.
  if (!chosen.length) chosen = list.filter((n) => n.format === 'OVA' && (n.episodes ?? 2) > 1);

  // The first full season calls itself season 2 (Saiki K.): the shorts before it were season 1.
  const startsAt = Math.max(0, ...[chosen[0]?.title.english, chosen[0]?.title.romaji].map((t) => (t && !manga ? (find(t, SEASON_RE) ?? 0) : 0)));
  if (startsAt === 2) chosen = [...list.slice(0, list.indexOf(chosen[0])).filter((n) => SEASON_FORMATS.has(n.format ?? '') && (n.episodes ?? 0) > 3), ...chosen];

  const first = chosen[0] ?? list[0] ?? start;
  const shown = (n: StoryNode) => (titleOf(n.title) || n.title.romaji || '').trim();
  const firstNames = [first.title.english, first.title.romaji, shown(first)].filter((t): t is string => !!t);
  const arcOf = (n: StoryNode) => {
    const t = shown(n);
    const rest = firstNames.map((x) => afterName(t, x)).sort((a, b) => b.shared - a.shared)[0];
    if (rest && !rest.shared) {
      // The show's name isn't always in front ("STEEL BALL RUN JoJo's Bizarre Adventure").
      for (const x of firstNames.map((f) => f.replace(/\s*\([^)]*\)\s*$/, ''))) {
        const at = t.toLowerCase().indexOf(x.toLowerCase());
        if (at > 0 && x.length > 4) return arcName(`${t.slice(0, at).trim()} ${t.slice(at + x.length).trim()}`) || undefined;
      }
    }
    return (rest && arcName(rest.rest)) || undefined;
  };

  const seasons: (Season & { no: number; named: boolean })[] = [];
  let count = 0;
  // Comics that count their own parts ("JoJo … Part 7–Steel Ball Run"): those numbers are the ones people know. What
  // came out in between without one isn't a part.
  const stated = new Map(manga ? chosen.flatMap((n) => [n.title.english, n.title.romaji, ...(n.synonyms ?? [])].flatMap((t) => (/\bpart\s*(\d{1,2})\b/i.exec(t ?? '')?.[1] ? [[n.id, Number(/\bpart\s*(\d{1,2})\b/i.exec(t!)![1])] as const] : [])).slice(0, 1)) : []);
  const theirs = stated.size > 2 && stated.size * 2 > chosen.length && new Set(stated.values()).size === stated.size;
  chosen.forEach((n, i) => {
    const x: Numbers = i ? numbersOf(n, first, chosen[i - 1]) : { sure: false, sureP: false };
    const prev = seasons[seasons.length - 1];
    // ("Tokyo Ghoul:re": two letters say nothing by themselves.)
    const arc = i ? ((a) => (manga && a && a.length < 3 ? undefined : a))(arcOf(n)) : undefined;
    const base = {
      id: n.id,
      arc,
      title: shown(n),
      year: n.seasonYear ?? n.startDate?.year ?? null,
      episodes: n.episodes ?? null,
      status: n.status ?? null,
      isAdult: !!n.isAdult,
    };
    if (manga) {
      count++;
      const no = theirs ? stated.get(n.id) : count;
      const label = no ? `Part ${no}` : comicName(n.countryOfOrigin);
      seasons.push({ ...base, label, group: no ? label : base.title, no: count, named: false });
      return;
    }
    const sameSeason = !x.season || x.season === count || (!x.sure && x.season < count);
    const nextPart = (prev?.part ?? 1) + 1;
    const isPart =
      !!prev &&
      ((!!x.part && x.part >= 2 && sameSeason && (x.sureP || x.part === nextPart)) ||
        // "Season IV: … " twice: two halves of season 4.
        (!!x.season && x.season === count && prev.named && !x.part));
    if (isPart) {
      prev.part ??= 1;
      const part = Math.max(nextPart, x.part ?? 0);
      seasons.push({ ...base, label: `${prev.group} Part ${part}`, group: prev.group, part, no: count, named: true });
      return;
    }
    if (x.season && x.sure && x.season > 1 && x.season <= count) {
      // Entries in between that don't count as seasons (the title says this is season 2, so the arc before wasn't).
      for (const s of seasons) if (s.no >= x.season && !s.named) ((s.group = s.arc && s.arc.length <= 40 ? s.arc : s.title), (s.label = s.part ? `${s.group} Part ${s.part}` : s.group), (s.no = 0));
      count = x.season;
      // Numbering that starts over belongs to the arc, not the whole show: "Fate/Zero Season 2".
      const own = arc && seasons.some((s) => s.arc === arc) ? `${arc} Season ${count}` : '';
      if (own) {
        seasons.push({ ...base, label: own, group: own, no: count, named: true });
        return;
      }
    } else count = x.season && (x.sure ? x.season > count : x.season === count + 1) ? x.season : count + 1;
    const group = `Season ${count}`;
    seasons.push({ ...base, label: group, group, part: x.part === 1 && x.sureP ? 1 : undefined, no: count, named: !!x.season && x.season === count });
  });
  for (const s of seasons) if (s.part) s.label = `${s.group} Part ${s.part}`;

  // Everything else: what sits on the chain (films and specials the story runs through), then what hangs off it.
  const seasonIds = new Set(seasons.map((s) => s.id));
  const other = new Map<number, { n: StoryNode; rel: string; of?: number }>();
  for (const n of list) if (!seasonIds.has(n.id)) other.set(n.id, { n, rel: 'CHAIN' });
  for (const n of list)
    for (const { relationType, node } of n.relations?.edges ?? []) {
      if (!EXTRA.has(relationType) || kindOf(node) !== kindOf(first) || skipped(node) || seasonIds.has(node.id)) continue;
      const cur = other.get(node.id);
      // A film that retells a season (Mugen Train) is another version of it, not the next thing to watch.
      const retells = relationType === 'ALTERNATIVE' || relationType === 'SUMMARY' || relationType === 'COMPILATION';
      const of = retells && seasonIds.has(n.id) ? n.id : undefined;
      if (!cur) other.set(node.id, { n: nodes.get(node.id) ?? node, rel: relationType, of });
      else {
        if (cur.rel === 'CHAIN' && of) cur.rel = relationType;
        if (of) cur.of = of;
      }
    }
  const kindFor = (n: StoryNode, rel: string): StoryKind =>
    rel === 'SPIN_OFF' || rel === 'PARENT' || rel === 'CONTAINS'
      ? 'spinoff'
      : rel === 'ALTERNATIVE'
        ? 'version'
        : rel === 'SUMMARY' || rel === 'COMPILATION'
          ? 'recap'
          : n.format === 'MOVIE'
            ? 'movie'
            : n.format === 'OVA'
              ? 'ova'
              : n.format === 'SPECIAL' || n.format === 'ONE_SHOT'
                ? 'special'
                : rel === 'SIDE_STORY' && (n.format === 'TV' || manga)
                  ? 'spinoff'
                  : 'short';
  const comic = comicName(first.countryOfOrigin);
  /** Comics: said the way a reading order says it. Anime keeps its own words. */
  const extraLabel = (n: StoryNode, rel: string): string | undefined => {
    if (!manga) return undefined;
    if (rel === 'SIDE_STORY') return 'Side story';
    if (rel === 'PARENT' && (n.popularity ?? 0) <= (first.popularity ?? 0)) return 'Spin-off';
    // A one shot from before it is what the series grew out of; a later one is somebody's own take on it.
    if (rel === 'ALTERNATIVE') return n.format === 'ONE_SHOT' && dateOf(n) < dateOf(first) ? 'First version' : 'Other version';
    return rel === 'CHAIN' && n.format !== 'ONE_SHOT' ? comic : undefined;
  };
  const entries = new Map<number, StoryEntry>();
  const everything = inOrder([...chosen, ...[...other.values()].map((o) => o.n)]);
  for (const n of everything) {
    const s = seasons.find((x) => x.id === n.id);
    const rel = other.get(n.id)?.rel ?? '';
    const kind: StoryKind = s ? 'season' : kindFor(n, rel);
    entries.set(n.id, {
      id: n.id,
      kind,
      main: !!s || rel === 'CHAIN',
      label: (manga && s && seasons.length === 1 ? 'Main story' : s?.label) ?? extraLabel(n, rel) ?? (kind === 'recap' ? 'Recap' : kind === 'version' ? 'Other version' : kind === 'spinoff' ? (rel === 'PARENT' ? 'Main series' : 'Spin-off') : kind === 'short' && n.episodes === 1 ? 'Special' : LABEL[n.format ?? ''] ?? 'Extra'),
      title: shown(n),
      cover: n.coverImage?.large ?? undefined,
      year: n.seasonYear ?? n.startDate?.year ?? null,
      episodes: n.episodes ?? null,
      chapters: n.chapters ?? null,
      duration: n.duration ?? null,
      status: n.status ?? null,
      format: n.format ?? null,
      country: n.countryOfOrigin ?? null,
      isAdult: !!n.isAdult,
      of: other.get(n.id)?.of,
    });
  }
  return { name: shown(first), seasons: seasons.map(({ no: _no, named: _named, ...s }) => s), entries: [...entries.values()] };
}

/** The links worth showing around a series, the closest first. */
const TIES: Record<string, number> = { ADAPTATION: 0, SOURCE: 0, SEQUEL: 1, PREQUEL: 1, ALTERNATIVE: 2, SIDE_STORY: 3, PARENT: 3, SPIN_OFF: 4, SUMMARY: 5, COMPILATION: 5, CONTAINS: 5, OTHER: 7, CHARACTER: 8 };
export const looseTie = (rel: string) => (TIES[rel] ?? 9) >= 7;
/** Everything AniList ties to the main entries of a series that isn't in its own order already. */
export function kinOf(nodes: Map<number, StoryNode>, story: Story): Kin[] {
  const have = new Set(story.entries.map((e) => e.id));
  const out = new Map<number, Kin>();
  const add = (n: StoryNode, rel: string) => {
    if (!(rel in TIES) || have.has(n.id) || n.format === 'MUSIC' || !(n.title.romaji || n.title.english || n.title.native)) return;
    const cur = out.get(n.id);
    if (cur && TIES[cur.rel] <= TIES[rel]) return;
    out.set(n.id, { id: n.id, type: n.type === 'MANGA' ? 'MANGA' : 'ANIME', format: n.format, country: n.countryOfOrigin, rel, title: n.title, cover: n.coverImage?.large ?? undefined, year: n.seasonYear ?? n.startDate?.year ?? null, date: dateOf(n), status: n.status, popularity: n.popularity, isAdult: !!n.isAdult });
  };
  for (const e of story.entries.filter((x) => x.main).slice(0, 14))
    for (const { relationType, node } of nodes.get(e.id)?.relations?.edges ?? []) {
      add(node, relationType);
      // The manga of the anime goes on in a second one; the novel both come from has a manga too.
      if (TIES[relationType] === 0)
        for (const x of nodes.get(node.id)?.relations?.edges ?? []) if (CHAIN.has(x.relationType) || x.relationType === 'ADAPTATION') add(x.node, 'ADAPTATION');
    }
  // The full shows and comics in the order they came out, then films and specials; the loose ends by how known they are.
  const full = (k: Kin) => (k.format === 'TV' || k.format === 'MANGA' ? 0 : 1);
  return [...out.values()].sort((a, b) => TIES[a.rel] - TIES[b.rel] || (TIES[a.rel] ? (b.popularity ?? 0) - (a.popularity ?? 0) : full(a) - full(b) || (a.date || 99999999) - (b.date || 99999999))).slice(0, 30);
}
/** The main comic a spin-off or side story belongs to: the one AniList calls its parent, when more people read that. */
export function mainOf(nodes: Map<number, StoryNode>, id: number): number | undefined {
  const n = nodes.get(id);
  if (!n || kindOf(n) !== 'manga') return undefined;
  return (n.relations?.edges ?? [])
    .filter((e) => e.relationType === 'PARENT' && kindOf(e.node) === 'manga' && !skipped(e.node) && (e.node.popularity ?? 0) > (n.popularity ?? 0))
    .sort((a, b) => (b.node.popularity ?? 0) - (a.node.popularity ?? 0))[0]?.node.id;
}

/** What to watch after `id`: the next entry of the story that's out. Recaps, side stories and spin-offs are skipped. */
export function nextInStory(story: Story, id: number, allowed: (e: StoryEntry) => boolean = () => true): StoryEntry | null {
  const here = story.entries.findIndex((e) => e.id === id);
  if (here < 0 || story.entries[here].status === 'RELEASING') return null; // still going: its next episode comes first
  const e = story.entries[here];
  // Comics: after the one shot a series grew out of comes the series; after a spin-off, nothing follows by itself.
  if (!e.main && (e.format === 'MANGA' || e.format === 'ONE_SHOT')) return story.entries.find((x) => x.id === e.of && x.main && x.status !== 'NOT_YET_RELEASED' && allowed(x)) ?? null;
  // After a film that retells a season (Mugen Train) comes what follows that season, not the same story again.
  const at = Math.max(here, story.entries.findIndex((e) => e.id === story.entries[here].of));
  return story.entries.slice(at + 1).find((e) => e.main && e.status !== 'NOT_YET_RELEASED' && allowed(e)) ?? null;
}

/** A season AniList hasn't linked to the others yet: the same name with a season number nobody else has. */
export function unlinked(nodes: Map<number, StoryNode>, story: Story, found: StoryNode[]): StoryNode[] {
  const first = nodes.get(story.seasons[0]?.id ?? 0);
  if (!first || kindOf(first) === 'manga') return [];
  const have = new Set(story.entries.map((e) => e.id));
  const taken = new Set(story.seasons.map((s) => s.group));
  return found.filter((n) => {
    if (have.has(n.id) || kindOf(n) === 'manga' || !(n.format === 'TV' || n.format === 'ONA' || (!n.format && n.status === 'NOT_YET_RELEASED'))) return false;
    if ((n.relations?.edges ?? []).some((e) => CHAIN.has(e.relationType) || e.relationType === 'PARENT' || e.relationType === 'ALTERNATIVE')) return false;
    const fits = [first.title.english, first.title.romaji].some((name) => name && [n.title.english, n.title.romaji].some((t) => t && afterName(t, name).full));
    const x = numbersOf(n, first);
    return fits && x.sure && (x.season ?? 0) >= 2 && !taken.has(`Season ${x.season}`) && dateOf(n) >= 0;
  });
}
