// Finding a title on some source, fast: every installed source at once, then (with your OK) the extensions in
// your repositories that you haven't installed yet.
import { fetchMedia, type Media } from './anilist';
import { adultOnly, autoMatch, baseItemId, findMapping, healthOf, isSliced, joinItemId, joinedIds, searchFor, searchQueries, searchSource, rankMatches, sliceItemId, sliceRange, ownChapters as sourceChapters, ownEpisodes as sourceEpisodes, supports, titleScore } from './extensions';
import { directPages } from './otherNames';
import { cutFor, startsLater, wrongLength } from './episodeFit';
import { namesAnother } from './savedLinks';
import { peekNodes, seasonsOf } from './seasons';
import { availableMap, refreshRepos } from './repos';
import { getState, setState } from '../state';
import { fitsLang } from './lang';
import { slowLine } from './images';
import { type Held, countIn, fresh, noteWhere, stretches, whereIs } from './whereis';
import type { Audio, ExtEpisode, ExtMeta, ExtSearchItem } from '../types';

/** Runs jobs a few at a time and resolves with the first non-null answer (the rest are left to finish). */
export function firstHit<T>(jobs: (() => Promise<T | null>)[], parallel = 4, late?: (r: T) => void): Promise<T | null> {
  return new Promise((resolve) => {
    let next = 0;
    let running = 0;
    let done = false;
    const pump = () => {
      if (done) return;
      if (next >= jobs.length && running === 0) {
        done = true;
        return resolve(null);
      }
      while (!done && running < parallel && next < jobs.length) {
        const job = jobs[next++];
        running++;
        job()
          .catch(() => null)
          .then((r) => {
            running--;
            if (done) return void (r != null && late?.(r));
            if (r != null) {
              done = true;
              return resolve(r);
            }
            pump();
          });
      }
    };
    pump();
  });
}

/** Looks for the title on one source. `quick`: only under its main names (many extensions are being tried). */
export async function matchOn(extId: string, media: Media, quick = false): Promise<ExtSearchItem | null> {
  const audio = getState().settings.audio;
  const kind = media.type === 'MANGA' ? 'manga' : 'anime';
  // Found there before: no search needed, if it's still there.
  const h = (await whereIs(media.id, kind))[extId];
  const id = h && !h.none && fresh(h, false) ? ((audio === 'dub' && h.dubItem) || h.itemId) : undefined;
  if (id && (await hasUnits(extId, id, kind))) return { id, title: h!.title ?? '' } as ExtSearchItem;
  const { pool } = await searchFor(extId, media, quick ? { audio, first: 3, second: 2 } : { audio });
  return bestEntry(extId, pool, media, audio);
}

/** The seasons, for something that is waited for before playing: a slow AniList mustn't hold that up. */
const seasonsSoon = (id: number) => Promise.race([seasonsOf(id).catch(() => []), new Promise<Awaited<ReturnType<typeof seasonsOf>>>((ok) => setTimeout(() => ok([]), 6000))]);

/** Whether an entry with these episodes can be this title (an empty list says nothing). */
export async function holds(media: Media, extId: string, itemId: string, eps: ExtEpisode[], audio: Audio): Promise<boolean> {
  const nums = eps.map((e) => e.number);
  if (wrongLength(media, nums)) return isSliced(itemId) || !!(await fitToPart(media, extId, itemId, audio).catch(() => null));
  if (media.type === 'MANGA' || isSliced(itemId) || !nums.some((n) => n > 0) || nums.some((n) => n > 0 && n < 2)) return true;
  const seasons = await seasonsSoon(media.id);
  return !startsLater(seasons, seasons.findIndex((x) => x.id === media.id), nums);
}

/** Whether a saved link still makes sense now that its episodes are known. */
export async function rightEntry(media: Media, link: { itemId: string; title: string }, eps: ExtEpisode[], extId: string, audio: Audio): Promise<boolean> {
  if (!(await holds(media, extId, link.itemId, eps, audio))) return false;
  if (isSliced(link.itemId) || joinedIds(link.itemId).length || media.status !== 'FINISHED' || !media.episodes) return true;
  // Named like another part of the same season: right only with this part's number of episodes.
  return !namesAnother(media.id, link.title, media) || new Set(eps.map((e) => Math.floor(e.number))).size === media.episodes || !!(await fitToPart(media, extId, link.itemId, audio).catch(() => null));
}

/**
 * The entry that is this title. Of a finished series the episodes are counted too: a live-action film of the same
 * name fits by title, but has one where 25 belong.
 */
export async function bestEntry(extId: string, pool: ExtSearchItem[], media: Media, audio: Audio): Promise<ExtSearchItem | null> {
  if (media.type === 'MANGA' || media.status !== 'FINISHED' || !media.episodes) return autoMatch(pool, media, audio) ?? null;
  for (const { item } of rankMatches(pool, media, audio).filter((x) => x.fit >= 0.85).slice(0, 3)) {
    const eps = await sourceEpisodes(extId, item.id, audio).catch(() => [] as ExtEpisode[]);
    if (await holds(media, extId, item.id, eps, audio)) return item;
  }
  return null;
}

/** Whether a source's entry really has episodes (anime) or chapters (manga): a title alone isn't enough. */
export async function hasUnits(extId: string, itemId: string, kind: 'anime' | 'manga'): Promise<boolean> {
  const list = await (kind === 'manga' ? sourceChapters(extId, itemId) : sourceEpisodes(extId, itemId)).catch(() => null);
  return !!list?.length;
}

/** Longest wait for a fuller source, once one with only a few chapters was found. */
const FULLER_MS = 2500;
/** Different chapters in a list (several groups can have the same one). */
const chapterCount = (l: { number: number }[]) => new Set(l.map((c) => Math.floor(c.number))).size;

/** The title by its known addresses on a source: no search at all. Some have a coloured edition next to the plain one. */
async function byAddress(o: ExtMeta, media: Media): Promise<ExtSearchItem[]> {
  const pages = await directPages(o, media).catch(() => []);
  return rankMatches(pages as ExtSearchItem[], media).filter((x) => x.fit >= 0.85).slice(0, 3).map((x) => x.item);
}

/**
 * Every other installed source, all searched at once: the first that has the title, with something in it. A manga source
 * with only a few of the chapters waits a moment for one that has more.
 */
export async function findOnInstalled(media: Media, sources: ExtMeta[], skip: string): Promise<{ ext: ExtMeta; hit: ExtSearchItem } | null> {
  const kind = media.type === 'MANGA' ? 'manga' : 'anime';
  const known = await whereIs(media.id, kind);
  // Where it was found before first, where it wasn't last.
  const order = (o: ExtMeta) => (known[o.id]?.nums?.length ? 0 : known[o.id]?.none && fresh(known[o.id], false) ? 2 : 1);
  const others = sources.filter((o) => o.id !== skip && healthOf(o.id) !== 'down' && (media.isAdult || !adultOnly(o))).sort((a, b) => order(a) - order(b));
  const lanes = slowLine() ? 4 : 10;
  if (kind === 'anime')
    return firstHit(
      others.map((o) => async () => {
        const hit = await matchOn(o.id, media);
        // An entry with nothing in it (a dead page, an upcoming listing) would leave you with an empty list.
        return hit && (await hasUnits(o.id, hit.id, kind)) ? { ext: o, hit } : null;
      }),
      lanes,
    );
  const enough = media.chapters ? media.chapters * 0.6 : 15;
  type Found = { ext: ExtMeta; hit: ExtSearchItem; n: number };
  let most = null as Found | null;
  let hurry = () => {};
  const waited = new Promise<null>((r) => (hurry = () => setTimeout(r, FULLER_MS, null)));
  const look = async (o: ExtMeta, hit: ExtSearchItem | null): Promise<Found | null> => {
    const n = hit ? chapterCount((await sourceChapters(o.id, hit.id).catch(() => null)) ?? []) : 0;
    if (!hit || !n) return null;
    if (n >= enough) return { ext: o, hit, n };
    if (!most) hurry();
    if (!most || n > most.n) most = { ext: o, hit, n };
    return null;
  };
  const full = await Promise.race([
    firstHit(
      others.map((o) => async () => {
        // Its address is known: nothing to search, unless that turns out empty.
        const at = known[o.id]?.nums?.length ? [] : await byAddress(o, media);
        const direct = at.length ? await firstHit(at.map((h) => () => look(o, h)), at.length) : null;
        return direct ?? look(o, await matchOn(o.id, media));
      }),
      lanes,
    ),
    waited,
  ]);
  return full ?? most;
}

// ───────────── Later seasons and parts listed under an earlier entry ─────────────
/**
 * Many sites list a split season as one title ("Season 3" holds Part 1 and Part 2, episodes 1–22), and some list
 * every season under one title and number on (season 2 = episodes 13–24). When a season or part isn't on any
 * source under its own name, the entries before it are looked for, nearest first (Part 1, then the season
 * before, … then season 1), and the first that runs on far enough has this one's episodes cut out of it.
 */
const SLICE_BASES = 4;
export async function findSeasonSlice(media: Media, sources: ExtMeta[]): Promise<{ ext: ExtMeta; hit: ExtSearchItem; itemId: string } | null> {
  if (media.type === 'MANGA') return null;
  const seasons = await seasonsOf(media.id).catch(() => []);
  const at = seasons.findIndex((x) => x.id === media.id);
  if (at <= 0) return null;
  const own = media.episodes ?? seasons[at].episodes ?? 0;
  const audio = getState().settings.audio;
  const usable = sources.filter((o) => healthOf(o.id) !== 'down' && supports(o, 'anime'));
  // Bases nearest first, then season 1 (sites that number every season on under the first title).
  const bases: number[] = [];
  for (let j = at - 1; j >= 0 && bases.length < SLICE_BASES - 1; j--) bases.push(j);
  if (!bases.includes(0)) bases.push(0);
  // Parts of the same season ("The Final Season Part 3" holding both last specials) turn up when this title itself is
  // searched, so they are picked from those results. Asking for every earlier season by name as well took a slow source
  // 50 s, longer than it is given.
  const nodes = peekNodes(media.id);
  const part = (j: number) => !!seasons[at].part && !!seasons[j].part && seasons[j].group === seasons[at].group;
  const near = bases.filter(part);
  const fits = (pool: ExtSearchItem[], j: number) => {
    const m = nodes.find((n) => n.id === seasons[j].id) as unknown as Media | undefined;
    return (m && rankMatches(pool, m, audio).find((x) => x.fit >= 0.85)?.item) ?? null;
  };
  const pools = new Map<string, Promise<ExtSearchItem[]>>();
  const poolOf = (id: string) => {
    let p = pools.get(id);
    if (!p) pools.set(id, (p = searchFor(id, media, { audio, good: (l) => (near.some((j) => fits(l, j)) ? 'now' : undefined) }).then((r) => r.pool, () => [])));
    return p;
  };
  const wait = (ms: number) => new Promise<null>((ok) => setTimeout(() => ok(null), ms));
  let nearDone: Promise<unknown> = Promise.resolve();
  // Every base is looked for at once (one wait instead of one per season); the nearest that works wins.
  const lookFor = async (j: number) => {
    if (!part(j)) await Promise.race([nearDone, wait(6000)]);
    // Episodes from the base entry up to this one. An unknown count means the numbering can't be worked out.
    let before = 0;
    for (const x of seasons.slice(j, at)) {
      if (!x.episodes) return null;
      before += x.episodes;
    }
    let base: Promise<Media | null> | null = null;
    return firstHit(
      usable.map((o) => async () => {
        // Already linked on this source (you watched that season there): no search needed. A link that is
        // itself cut out of an earlier entry carries on from where its cut starts.
        const saved = findMapping(getState().mappings, seasons[j].id, o.id, audio, 'anime');
        let hit: ExtSearchItem | null = null;
        let start = before;
        if (saved && !joinedIds(saved.itemId).length && (saved.by === 'you' || isSliced(saved.itemId) || !namesAnother(seasons[j].id, saved.title))) {
          hit = { id: baseItemId(saved.itemId), title: saved.title } as ExtSearchItem;
          start += (sliceRange(saved.itemId)?.[0] ?? 1) - 1;
        } else {
          if (part(j)) hit = await Promise.race([poolOf(o.id).then((l) => fits(l, j)), wait(8000)]);
          if (!hit) {
            base ??= fetchMedia(seasons[j].id).catch(() => null);
            const m = await base;
            hit = m ? await matchOn(o.id, m) : null;
          }
        }
        if (!hit) return null;
        const eps = await sourceEpisodes(o.id, hit.id, audio).catch(() => [] as ExtEpisode[]);
        const nums = eps.map((e) => e.number).filter((n) => n > 0);
        if (!nums.length) return null;
        // An entry numbered on from season 1 (its first episode is 60) starts counting there.
        const low = Math.min(...nums);
        if (low > 1 && start === before && low - 1 === seasons.slice(0, j).reduce((n, x) => n + (x.episodes || NaN), 0)) start += low - 1;
        // It must carry on past the episodes before this one, with this one in it: a single extra episode at the
        // end of season 1 isn't season 2.
        const mine = nums.filter((n) => n >= start + 1 && (!own || n < start + own + 1)).length;
        if (!mine || (own && media.status === 'FINISHED' && mine < own * 0.6)) return null;
        return { ext: o, hit, itemId: sliceItemId(hit.id, start + 1, own ? start + own : 99999) };
      }),
      6,
    );
  };
  const nearTries = near.map(lookFor);
  if (near.length) nearDone = firstHit(nearTries.map((t) => () => t), near.length).then((r) => (r ? new Promise(() => {}) : null));
  const tries = bases.map((j) => (part(j) ? nearTries[near.indexOf(j)] : lookFor(j)));
  for (const t of tries) {
    const hit = await t.catch(() => null);
    if (hit) return hit;
  }
  return null;
}

/**
 * A source title that doesn't split a season the way AniList does. AniList lists "Season 3" (12 eps) and
 * "Season 3 Part 2" (10 eps) apart, but a site may have one "Season 3" with all 22, or number Part 2 on (13–22).
 * The linked entry is cut to just this part's episodes, numbered from 1, so each part shows only its own and
 * AniList progress lines up. Returns the item id to use instead, or null when the link already fits.
 */
export async function fitToPart(media: Media, extId: string, itemId: string, audio: Audio): Promise<string | null> {
  if (media.type === 'MANGA' || joinedIds(itemId).length) return null;
  if (isSliced(itemId)) {
    // Cut already. Only a cut that holds nothing (older versions miscounted entries that start at 60) is made again.
    if ((await sourceEpisodes(extId, itemId, audio).catch(() => [null])).length) return null;
    itemId = baseItemId(itemId);
  }
  // Both asked at once. An entry that starts at 1 and isn't longer than this title is right as it is, whatever the
  // seasons are (cutFor says the same): waiting for AniList there held a search up by 6 s.
  const soon = seasonsSoon(media.id);
  const eps = await sourceEpisodes(extId, itemId, audio).catch(() => [] as ExtEpisode[]);
  const nums = eps.map((e) => e.number).filter((n) => n > 0);
  if (!nums.length || (media.episodes && Math.min(...nums) <= 1 && Math.max(...nums) <= media.episodes)) return null;
  const seasons = await soon;
  const at = seasons.findIndex((x) => x.id === media.id);
  if (at < 0) return null;
  const cut = cutFor(seasons, at, eps.map((e) => e.number), media.episodes ?? undefined);
  return cut ? sliceItemId(itemId, ...cut) : null;
}

/**
 * The other way round: AniList has one entry, the source splits it ("Spy x Family" and "Spy x Family Part 2",
 * or a manhwa as "Season 1" and "Season 2"). When the linked entry stops short of AniList's count, the source is
 * searched for the entry's next parts and they're joined on, numbered on. Only for finished titles (an airing
 * one is short because it's still airing), at most once every few days per title and source.
 */
const JOIN_TRIED_KEY = 'lumina.joinTried';
const JOIN_RETRY_MS = 3 * 24 * 3600_000;
const MAX_JOIN = 8;
async function joinParts(media: Media, extId: string, itemId: string, audio: Audio, kind: 'anime' | 'manga'): Promise<string | null> {
  const total = kind === 'manga' ? media.chapters : media.episodes;
  if (!total || media.status !== 'FINISHED' || isSliced(itemId)) return null;
  const load = (id: string) => (kind === 'manga' ? sourceChapters(extId, id) : sourceEpisodes(extId, id, audio)).catch(() => [] as { number: number }[]);
  const have = await load(itemId);
  const top = Math.max(0, ...have.map((e) => e.number));
  if (!have.length || top >= total) return null;
  const tag = `${media.id}:${extId}:${kind === 'anime' ? audio : 'm'}`;
  let tried: Record<string, number> = {};
  try {
    tried = JSON.parse(localStorage.getItem(JOIN_TRIED_KEY) ?? '{}');
  } catch {
    /* none */
  }
  if (Date.now() - (tried[tag] ?? 0) < JOIN_RETRY_MS) return null;
  tried[tag] = Date.now();
  for (const k of Object.keys(tried)) if (Date.now() - tried[k] > JOIN_RETRY_MS) delete tried[k];
  try {
    localStorage.setItem(JOIN_TRIED_KEY, JSON.stringify(tried));
  } catch {
    /* only saves a search */
  }
  // A later AniList season is its own entry: a source "Season 2" belongs there, not joined on here.
  let seasonsAllowed = kind === 'manga';
  if (kind === 'anime') {
    const seasons = await seasonsOf(media.id).catch(() => []);
    seasonsAllowed = seasons.length <= 1;
  }
  const names = [media.title.english, media.title.romaji, media.title.userPreferred, ...(media.synonyms ?? [])].filter((t): t is string => !!t);
  const pool = new Map<string, ExtSearchItem>();
  for (const q of searchQueries(media).slice(0, 5)) {
    for (const r of await searchSource(extId, q).catch(() => [] as ExtSearchItem[])) pool.set(r.id, r);
  }
  const base = baseItemId(itemId);
  const used = new Set([base, ...joinedIds(itemId)]);
  const dub = (t: string) => /\bdub(bed)?\b/i.test(t);
  const more: string[] = [];
  let count = top;
  for (let n = 2; n <= MAX_JOIN && count < total; n++) {
    const forms = [`Part ${n}`, `Cour ${n}`, ...(seasonsAllowed ? [`Season ${n}`] : [])];
    let best: { item: ExtSearchItem; score: number } | null = null;
    for (const r of pool.values()) {
      if (used.has(r.id)) continue;
      const score = Math.max(0, ...names.flatMap((name) => forms.map((f) => titleScore(`${name} ${f}`, r.title))));
      const fit = score + (kind === 'anime' && dub(r.title) === (audio === 'dub') ? 0.02 : 0);
      if (score >= 0.85 && (!best || fit > best.score)) best = { item: r, score: fit };
    }
    if (!best) break;
    const list = await load(best.item.id);
    if (!list.length) break;
    used.add(best.item.id);
    more.push(best.item.id);
    count += list.length;
  }
  const already = joinedIds(itemId);
  if (!more.length || (already.length && more.every((x) => already.includes(x)))) return null;
  return joinItemId(base, [...already, ...more.filter((x) => !already.includes(x))]);
}

/**
 * Makes a link line up with AniList, for any show, any source, episodes and chapters: a part cut out of a
 * whole season, or a split entry joined into one. Runs whenever a title is opened, so links saved by older
 * versions are brought up to date too. Returns the item id to use instead, or null when it already fits.
 */
export async function fitLink(media: Media, extId: string, itemId: string, audio: Audio, kind: 'anime' | 'manga'): Promise<string | null> {
  if (kind === 'anime') {
    const cut = await fitToPart(media, extId, itemId, audio).catch(() => null);
    if (cut) return cut;
  }
  return joinParts(media, extId, itemId, audio, kind).catch(() => null);
}

// ───────────── Extensions from your repositories ─────────────
// To know whether an extension has a title it must be installed and asked. These trial installs happen out of
// sight (not in your extension list, not synced to other devices) and are removed again unless you keep one.
const TRIALS_KEY = 'lumina.trialExts';
const trials = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(TRIALS_KEY) ?? '[]');
  } catch {
    return [];
  }
};
const setTrials = (ids: string[]) => {
  try {
    localStorage.setItem(TRIALS_KEY, JSON.stringify([...new Set(ids)]));
  } catch {
    /* storage full: they're removed when their check ends */
  }
};
/** About to be trial-installed: removed at the next start if the app closes before you decide. */
export const addTrial = (id: string) => setTrials([...trials(), id]);
/** Removes a trial extension (unless you've installed it for real since). */
export async function dropTrial(id: string) {
  setTrials(trials().filter((x) => x !== id));
  if (getState().installed[id]) return;
  await window.lumina.ext.uninstall(id).catch(() => {});
}
/** You kept it: it's a normal extension now. */
export function keepTrial(id: string) {
  setTrials(trials().filter((x) => x !== id));
}
/** At start: trial installs left over from last time (the app closed mid-search) are removed. */
export function cleanupTrials() {
  const left = trials();
  if (!left.length) return;
  setTrials([]);
  const inst = { ...getState().installed };
  let changed = false;
  for (const id of left) if (inst[id]) ((delete inst[id]), (changed = true));
  if (changed) setState('installed', inst);
  for (const id of left) void window.lumina.ext.uninstall(id).catch(() => {});
}

export interface RepoFind {
  /** The extension as the repository lists it. */
  meta: ExtMeta;
  /** As installed (what goes into your extension list if you keep it). */
  installed: ExtMeta;
  hit: ExtSearchItem;
}

/** An extension from a repository gets this long to be fetched, started and asked. */
const TRIAL_MS = 25_000;
/** The extensions in your repositories you don't have, likeliest first: your language, seen with this title, scripts before APKs. */
async function repoCandidates(media: Media, kind: 'anime' | 'manga'): Promise<ExtMeta[]> {
  const s = getState();
  const [repos, known] = await Promise.all([refreshRepos().catch(() => null), whereIs(media.id, kind)]);
  const seen = (e: ExtMeta) => (known[e.id]?.nums?.length ? 0 : 1);
  return [...availableMap(repos).values()]
    .filter((e) => !s.installed[e.id] && supports(e, kind) && (s.settings.showAdult || !e.nsfw) && fitsLang(e.lang) < 2)
    .filter((e) => !(known[e.id]?.none && fresh(known[e.id], false)))
    .sort((a, b) => seen(a) - seen(b) || fitsLang(a.lang) - fitsLang(b.lang) || Number(!!a.apk) - Number(!!b.apk) || Number(a.nsfw) - Number(b.nsfw));
}
/** Installs one out of sight and asks it for the title. Without a hit it is removed again. */
async function tryOut(meta: ExtMeta, media: Media, kind: 'anime' | 'manga', alive: () => boolean): Promise<RepoFind | null> {
  if (!alive()) return null;
  addTrial(meta.id);
  let over = false;
  const run = async (): Promise<RepoFind | null> => {
    const installed = (await window.lumina.ext.install(meta))[meta.id];
    // It arrived after its time was up: gone again, or it stayed on the disk for good.
    if (over && !getState().installed[meta.id]) void window.lumina.ext.uninstall(meta.id).catch(() => {});
    if (!installed || !alive() || over) return null;
    // By name, or (anime) cut out of an earlier season this extension lists, like the installed ones.
    const [named, slice] = await Promise.all([
      matchOn(meta.id, media, true).catch(() => null),
      kind === 'anime' ? findSeasonSlice(media, [installed]).catch(() => null) : Promise.resolve(null),
    ]);
    const hit = named && (await hasUnits(meta.id, named.id, kind)) ? named : slice ? { ...slice.hit, id: slice.itemId } : null;
    if (!hit) return void noteWhere(media.id, kind, meta.id, { none: true }), null;
    return { meta, installed, hit };
  };
  const got = await Promise.race([run().catch(() => null), new Promise<null>((r) => setTimeout(r, TRIAL_MS, null))]);
  over = true;
  if (!got || !alive()) {
    await dropTrial(meta.id);
    return null;
  }
  return got;
}
const TRY_AT_ONCE = () => (slowLine() ? 3 : 8);

/** What an entry holds, for the "who has what" list. */
export async function unitsHeld(extId: string, itemId: string, title: string, kind: 'anime' | 'manga'): Promise<Partial<Held> | null> {
  if (kind === 'manga') {
    const nums = stretches((await sourceChapters(extId, itemId)).map((c) => c.number), kind);
    return nums.length ? { itemId, title, nums } : null;
  }
  const eps = await sourceEpisodes(extId, itemId, 'sub');
  const nums = stretches(eps.map((e) => e.number), kind);
  if (!eps.length) return null;
  const told = eps.filter((e) => e.audio?.length);
  const out: Partial<Held> = { itemId, title, nums: nums.length ? nums : [[1, 1]] };
  if (told.length > eps.length / 2) {
    const dubs = stretches(told.filter((e) => e.audio!.includes('dub')).map((e) => e.number), kind);
    out.dub = countIn(dubs) > 0;
    out.sub = told.some((e) => e.audio!.includes('sub'));
    if (dubs.length) out.dubNums = dubs;
  }
  return out;
}

/**
 * Goes through the extensions in your repositories and tells of each one that has the title, with what it holds. None of
 * them stays installed.
 */
export async function askRepos(media: Media, kind: 'anime' | 'manga', alive: () => boolean, max: number, found: (meta: ExtMeta, held: Partial<Held>) => void, step: (done: number, of: number) => void): Promise<number> {
  const list = (await repoCandidates(media, kind)).slice(0, max);
  let done = 0;
  step(0, list.length);
  await firstHit<never>(
    list.map((meta) => async () => {
      const got = await tryOut(meta, media, kind, alive);
      if (got) {
        const held = await unitsHeld(meta.id, got.hit.id, got.hit.title, kind).catch(() => null);
        if (held) {
          void noteWhere(media.id, kind, meta.id, { ...held, at: Date.now() });
        }
        // Gone before anyone hears of it: it may be installed for real right after.
        await dropTrial(meta.id);
        if (held && alive()) found(meta, held);
      }
      if (alive()) step(++done, list.length);
      return null;
    }),
    TRY_AT_ONCE(),
  );
  return list.length;
}

/**
 * Tries the extensions in your repositories that you haven't installed (likeliest first: English, plain scripts
 * before APKs), a few at a time. Resolves with the first one that has the title, still trial-installed.
 * `check` can ask for more than the title (that an episode plays in your audio, say).
 */
export async function findInRepos(media: Media, kind: 'anime' | 'manga', alive: () => boolean, max = 24, check?: (ext: ExtMeta, hit: ExtSearchItem) => Promise<boolean>): Promise<RepoFind | null> {
  const candidates = (await repoCandidates(media, kind)).slice(0, max);
  if (!candidates.length || !alive()) return null;
  return firstHit(
    candidates.map((meta) => async () => {
      const got = await tryOut(meta, media, kind, alive);
      if (got && check && !(await check(got.installed, got.hit).catch(() => false))) return void dropTrial(meta.id), null;
      return got;
    }),
    TRY_AT_ONCE(),
    // A second find after the first one won: not needed.
    (r) => void dropTrial(r.meta.id),
  );
}
