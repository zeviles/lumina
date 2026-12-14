// Finding a title on some source, fast: every installed source at once, then (with your OK) the extensions in
// your repositories that you haven't installed yet.
import { fetchMedia, type Media } from './anilist';
import { autoMatch, baseItemId, findMapping, healthOf, isSliced, joinItemId, joinedIds, searchQueries, searchSource, sliceItemId, sliceRange, sortStreams, sourceChapters, sourceEpisodes, sourceStreams, supports, titleScore, usableExtensions } from './extensions';
import { seasonsOf } from './seasons';
import { availableMap, refreshRepos } from './repos';
import { getState, setState } from '../state';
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

/** Looks for the title on one source: the first few names it goes by, at once. */
export async function matchOn(extId: string, media: Media, queries = 3): Promise<ExtSearchItem | null> {
  const audio = getState().settings.audio;
  const hits = await Promise.all(
    searchQueries(media)
      .slice(0, queries)
      .map((q) => searchSource(extId, q).then((r) => autoMatch(r, media, audio) ?? null, () => null)),
  );
  return hits.find(Boolean) ?? null;
}

/** Whether a source's entry really has episodes (anime) or chapters (manga): a title alone isn't enough. */
export async function hasUnits(extId: string, itemId: string, kind: 'anime' | 'manga'): Promise<boolean> {
  const list = await (kind === 'manga' ? sourceChapters(extId, itemId) : sourceEpisodes(extId, itemId)).catch(() => null);
  return !!list?.length;
}

/** Every other installed source, all searched at once: the first that has the title, with something in it. */
export function findOnInstalled(media: Media, sources: ExtMeta[], skip: string) {
  const others = sources.filter((o) => o.id !== skip && healthOf(o.id) !== 'down');
  const kind = media.type === 'MANGA' ? 'manga' : 'anime';
  return firstHit(
    others.map((o) => async () => {
      const hit = await matchOn(o.id, media);
      // An entry with nothing in it (a dead page, an upcoming listing) would leave you with an empty list.
      return hit && (await hasUnits(o.id, hit.id, kind)) ? { ext: o, hit } : null;
    }),
    6,
  );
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
  // Every base is looked for at once (one wait instead of one per season); the nearest that works wins.
  const tries = bases.map(async (j) => {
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
        if (saved && !joinedIds(saved.itemId).length) {
          hit = { id: baseItemId(saved.itemId), title: saved.title } as ExtSearchItem;
          start += (sliceRange(saved.itemId)?.[0] ?? 1) - 1;
        } else {
          base ??= fetchMedia(seasons[j].id).catch(() => null);
          const m = await base;
          hit = m ? await matchOn(o.id, m) : null;
        }
        if (!hit) return null;
        const eps = await sourceEpisodes(o.id, hit.id, audio).catch(() => [] as ExtEpisode[]);
        const top = Math.max(0, ...eps.map((e) => e.number));
        // The entry must carry on past the episodes before this one.
        if (top < start + 1) return null;
        return { ext: o, hit, itemId: sliceItemId(hit.id, start + 1, own ? start + own : 99999) };
      }),
      6,
    );
  });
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
  if (media.type === 'MANGA' || isSliced(itemId) || joinedIds(itemId).length) return null;
  const seasons = await seasonsOf(media.id).catch(() => []);
  const at = seasons.findIndex((x) => x.id === media.id);
  const me = seasons[at];
  if (!me?.part) return null;
  // The other parts of this season, before and after it.
  let offset = 0;
  for (let j = at - 1; j >= 0 && seasons[j].group === me.group && seasons[j].part; j--) {
    if (!seasons[j].episodes) return null; // can't tell where this part starts
    offset += seasons[j].episodes!;
  }
  const isLast = !(seasons[at + 1]?.group === me.group && seasons[at + 1]?.part);
  const own = media.episodes ?? me.episodes ?? 0;
  if (!own && !isLast) return null;
  const eps = await sourceEpisodes(extId, itemId, audio).catch(() => [] as ExtEpisode[]);
  const nums = eps.map((e) => e.number).filter((n) => n > 0);
  if (!nums.length) return null;
  const top = Math.max(...nums);
  const low = Math.min(...nums);
  if (offset === 0) {
    // Part 1 linked to an entry that runs on into the later parts.
    return !isLast && top > own ? sliceItemId(itemId, 1, own) : null;
  }
  // A later part linked to the whole season (numbered from 1), or to its own entry numbered on (13–22).
  if (top < offset + 1 || !(low <= 1 || Math.abs(low - (offset + 1)) < 0.01)) return null;
  if (low <= 1 && own && top <= own) return null; // it's this part alone, already numbered from 1
  return sliceItemId(itemId, offset + 1, own ? offset + own : 99999);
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
  for (const q of searchQueries(media).slice(0, 3)) {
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

// ───────────── One episode on another source ─────────────
/** Where a title is on one source: your saved link, else a match by name, else cut out of an earlier season. */
export async function locateOn(media: Media, ext: ExtMeta, audio: Audio): Promise<{ itemId: string; title: string } | null> {
  const s = getState();
  const saved = findMapping(s.mappings, media.id, ext.id, audio, 'anime');
  if (saved) return { itemId: saved.itemId, title: saved.title };
  const [hit, slice] = await Promise.all([matchOn(ext.id, media).catch(() => null), findSeasonSlice(media, [ext]).catch(() => null)]);
  if (hit) return { itemId: hit.id, title: hit.title };
  if (slice) return { itemId: slice.itemId, title: slice.hit.title };
  return null;
}
export interface EpisodeElsewhere {
  extId: string;
  itemId: string;
  title: string;
  episodes: ExtEpisode[];
  index: number;
  /** The stream list has the audio asked for. */
  audioOk: boolean;
}
/**
 * The same episode on another installed source, all of them asked at once. One with the audio you chose (Dub
 * stays Dub) wins straight away; otherwise the first that plays at all, unless `needAudio` (then null).
 */
export async function findEpisodeElsewhere(media: Media, epNumber: number, audio: Audio, skip: string, needAudio = false): Promise<EpisodeElsewhere | null> {
  const st = getState();
  const others = usableExtensions(st.installed, st.settings.showAdult, 'anime').filter((e) => e.id !== skip && healthOf(e.id) !== 'down');
  if (!others.length) return null;
  const n = Math.floor(epNumber);
  let fallback: EpisodeElsewhere | null = null;
  const best = await firstHit(
    others.map((o) => async () => {
      const at = await locateOn(media, o, audio);
      if (!at) return null;
      const episodes = await sourceEpisodes(o.id, at.itemId, audio);
      const index = episodes.findIndex((e) => Math.floor(e.number) === n);
      if (index < 0) return null;
      const list = sortStreams((await sourceStreams(o.id, episodes[index].id, audio)) ?? [], audio);
      if (!list.length) return null;
      const found = { extId: o.id, itemId: at.itemId, title: at.title, episodes, index, audioOk: !list[0].audio || list[0].audio === audio };
      if (found.audioOk) return found;
      fallback ??= found;
      return null;
    }),
    6,
  );
  return best ?? (needAudio ? null : fallback);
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
const setTrials = (ids: string[]) => localStorage.setItem(TRIALS_KEY, JSON.stringify([...new Set(ids)]));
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
const RANK_LANG = (e: ExtMeta) => (e.lang === 'en' ? 0 : e.lang === 'all' || e.lang === 'multi' ? 1 : 2);

/**
 * Tries the extensions in your repositories that you haven't installed (likeliest first: English, plain scripts
 * before APKs), a few at a time. Resolves with the first one that has the title, still trial-installed.
 */
export async function findInRepos(media: Media, kind: 'anime' | 'manga', alive: () => boolean, max = 24): Promise<RepoFind | null> {
  const s = getState();
  const avail = [...availableMap(await refreshRepos().catch(() => null)).values()];
  const candidates = avail
    .filter((e) => !s.installed[e.id] && supports(e, kind) && (s.settings.showAdult || !e.nsfw) && RANK_LANG(e) < 2)
    .sort((a, b) => RANK_LANG(a) - RANK_LANG(b) || Number(!!a.apk) - Number(!!b.apk) || Number(a.nsfw) - Number(b.nsfw))
    .slice(0, max);
  if (!candidates.length || !alive()) return null;
  return firstHit(
    candidates.map((meta) => async () => {
      if (!alive()) return null;
      setTrials([...trials(), meta.id]);
      let installed: ExtMeta | undefined;
      try {
        installed = (await window.lumina.ext.install(meta))[meta.id];
      } catch {
        void dropTrial(meta.id);
        return null;
      }
      // By name, or (anime) cut out of an earlier season this extension lists, like the installed ones.
      let hit: ExtSearchItem | null = null;
      if (installed && alive()) {
        const [named, slice] = await Promise.all([
          matchOn(meta.id, media, 2).catch(() => null),
          kind === 'anime' ? findSeasonSlice(media, [installed]).catch(() => null) : Promise.resolve(null),
        ]);
        hit = named && (await hasUnits(meta.id, named.id, kind)) ? named : slice ? { ...slice.hit, id: slice.itemId } : null;
      }
      if (!hit || !installed || !alive()) {
        void dropTrial(meta.id);
        return null;
      }
      return { meta, installed, hit };
    }),
    4,
    // A second find after the first one won: not needed.
    (r) => void dropTrial(r.meta.id),
  );
}
