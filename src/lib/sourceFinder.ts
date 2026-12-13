// Finding a title on some source, fast: every installed source at once, then (with your OK) the extensions in
// your repositories that you haven't installed yet.
import { fetchMedia, type Media } from './anilist';
import { autoMatch, healthOf, searchQueries, searchSource, sliceItemId, sourceEpisodes, supports } from './extensions';
import { seasonsOf } from './seasons';
import { availableMap, refreshRepos } from './repos';
import { getState, setState } from '../state';
import type { ExtEpisode, ExtMeta, ExtSearchItem } from '../types';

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

/** Every other installed source, all searched at once: the first that has the title. */
export function findOnInstalled(media: Media, sources: ExtMeta[], skip: string) {
  const others = sources.filter((o) => o.id !== skip && healthOf(o.id) !== 'down');
  return firstHit(
    others.map((o) => async () => {
      const hit = await matchOn(o.id, media);
      return hit ? { ext: o, hit } : null;
    }),
    6,
  );
}

// ───────────── Later seasons listed under the first one ─────────────
/**
 * Many sites list every season under one title and number on (season 2 = episodes 13–24). When a later season
 * isn't on any source under its own name, the first season's title is looked for instead, and if that entry
 * has enough episodes, the season's own episodes are cut out of it.
 */
export async function findSeasonSlice(media: Media, sources: ExtMeta[]): Promise<{ ext: ExtMeta; hit: ExtSearchItem; itemId: string } | null> {
  if (media.type === 'MANGA') return null;
  const seasons = await seasonsOf(media.id).catch(() => []);
  const at = seasons.findIndex((x) => x.id === media.id);
  if (at <= 0) return null;
  // Episodes of the seasons before this one. An unknown count means the numbering can't be worked out.
  let before = 0;
  for (const x of seasons.slice(0, at)) {
    if (!x.episodes) return null;
    before += x.episodes;
  }
  const own = media.episodes ?? seasons[at].episodes ?? 0;
  const first = seasons[0];
  const base = await fetchMedia(first.id).catch(() => null);
  if (!base) return null;
  const audio = getState().settings.audio;
  return firstHit(
    sources
      .filter((o) => healthOf(o.id) !== 'down' && supports(o, 'anime'))
      .map((o) => async () => {
        const hit = await matchOn(o.id, base);
        if (!hit) return null;
        const eps = await sourceEpisodes(o.id, hit.id, audio).catch(() => [] as ExtEpisode[]);
        const top = Math.max(0, ...eps.map((e) => e.number));
        // The entry must carry on past the earlier seasons.
        if (top < before + 1) return null;
        return { ext: o, hit, itemId: sliceItemId(hit.id, before + 1, own ? before + own : 99999) };
      }),
    6,
  );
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
      const hit = installed && alive() ? await matchOn(meta.id, media, 2) : null;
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
