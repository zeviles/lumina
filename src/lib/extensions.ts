import { useSyncExternalStore } from 'react';
import { slowLine } from './images';
import { getState, isExtOff } from '../state';
import type {
  Audio,
  ContentType,
  ExtChapter,
  ExtDetails,
  ExtEpisode,
  ExtFilter,
  ExtMeta,
  ExtPage,
  ExtPageImage,
  ExtSearchItem,
  ExtStream,
} from '../types';
import type { Media } from './anilist';
import { withSoundTracks } from './soundTracks';
import { isPlaylist, readSubPlaylist } from './subPlaylist';
import { detectLang } from './subtitles';
import { isDubTitle as isDub, labelStreams, matchesAudio, qualityNum } from './audio';

// ───────────── Error log (per extension, newest first) ─────────────
export interface ExtLogEntry {
  at: number;
  method: string;
  args: string;
  error: string;
  /** How many times in a row. */
  n?: number;
}
const LOG_KEY = 'lumina.extlog';
let extLog: Record<string, ExtLogEntry[]> = (() => {
  try {
    return JSON.parse(localStorage.getItem(LOG_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
const logListeners = new Set<() => void>();
function logError(id: string, method: string, args: unknown[], error: string) {
  const entry: ExtLogEntry = { at: Date.now(), method, args: JSON.stringify(args).slice(0, 200), error };
  const old = extLog[id] ?? [];
  // The same failure again is one line with a count: a site that was gone for a day filled the whole log.
  const same = old.findIndex((e) => e.method === method && e.error === error);
  if (same >= 0) entry.n = (old[same].n ?? 1) + 1;
  extLog = { ...extLog, [id]: [entry, ...old.filter((_, i) => i !== same)].slice(0, 50) };
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(extLog));
  } catch {
    /* storage full: ignore */
  }
  logListeners.forEach((l) => l());
}
export function clearExtLog(id: string) {
  extLog = { ...extLog, [id]: [] };
  localStorage.setItem(LOG_KEY, JSON.stringify(extLog));
  logListeners.forEach((l) => l());
}
export const useExtLog = (id: string) =>
  useSyncExternalStore(
    (l) => (logListeners.add(l), () => logListeners.delete(l)),
    () => extLog[id] ?? EMPTY,
  );
const EMPTY: ExtLogEntry[] = [];

// ───────────── Health (last 10 call results per extension) ─────────────
export type ExtHealth = 'unknown' | 'ok' | 'unstable' | 'down';
const HEALTH_KEY = 'lumina.exthealth';
let outcomes: Record<string, boolean[]> = (() => {
  try {
    return JSON.parse(localStorage.getItem(HEALTH_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
const healthListeners = new Set<() => void>();
const NOT_AN_OUTAGE = /only gives torrents|User token is required|token in extension settings|has no (latest|popular|filter)|not supported|unsupported|isn.t supported|url (is )?required|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|log ?in (is )?required|needs a quick check first/i;
function recordOutcome(id: string, ok: boolean) {
  const prev = outcomes[id] ?? [];
  // Avoid re-rendering on every successful call of a healthy source.
  if (ok && prev.length >= 10 && prev.every(Boolean)) return;
  outcomes = { ...outcomes, [id]: [ok, ...prev].slice(0, 10) };
  try {
    localStorage.setItem(HEALTH_KEY, JSON.stringify(outcomes));
  } catch {
    /* storage full: ignore */
  }
  healthListeners.forEach((l) => l());
}
/** An episode was opened on this source, and the video played or didn't. Its lists working says nothing about that. */
export const notePlayback = (id: string, ok: boolean) => recordOutcome(id, ok);
/** down: the last 3 calls failed. unstable: 3+ of the last 10 failed. */
export function healthOf(id: string): ExtHealth {
  const o = outcomes[id] ?? [];
  if (!o.length) return 'unknown';
  if (o.length >= 3 && o.slice(0, 3).every((x) => !x)) return 'down';
  if (o.filter((x) => !x).length >= 3) return 'unstable';
  return 'ok';
}
export const useExtHealth = (id: string) =>
  useSyncExternalStore(
    (l) => (healthListeners.add(l), () => healthListeners.delete(l)),
    () => healthOf(id),
  );

// ───────────── Cloudflare checks ─────────────
/** A site's check that wants a click is only shown right after Retry on that source: never while watching or searching. */
export const NEEDS_CHECK = /needs a quick check first/i;
/** Only for the site named in the error, when there is one: other searches still running don't open theirs. */
export const allowChecks = (error = '') => window.lumina.checks?.allow(/([\w-]+(?:\.[\w-]+)+) needs a quick check first/i.exec(error)?.[1]);
let watching = false;
let quiet = 0;
const tellChecks = () => window.lumina.checks?.watching(watching && !quiet);
export function setWatching(on: boolean) {
  watching = on;
  tellChecks();
}
/** Runs a search over many sources: none of them may put a check in front of you meanwhile. */
export async function withoutChecks<T>(run: () => Promise<T>): Promise<T> {
  quiet++;
  tellChecks();
  try {
    return await run();
  } finally {
    quiet--;
    tellChecks();
  }
}

// ───────────── Is it the site, or this connection? ─────────────
/** Something a source simply doesn't have: not an error. */
const NOT_OFFERED = /does not implement (getFilters|getLatest|getPopular)/i;
const NO_HOST = /no such host|enotfound|eai_again|name_not_resolved|unable to resolve host|no address associated/i;
/** Sources that couldn't find their site in the last moments. Several at once: it's this connection, not the sites. */
const lost = new Map<string, number>();
const LOST_MS = 30_000;
function lineIsDown(id: string) {
  const now = Date.now();
  lost.set(id, now);
  for (const [k, at] of lost) if (now - at > LOST_MS) lost.delete(k);
  return navigator.onLine === false || lost.size > 1;
}
/** Java only gives the name of a site it couldn't find ("weebcentral.com"): say what that means. */
const plainError = (msg: string) => (/^[\w-]+(\.[\w-]+)+$/.test(msg.trim()) ? `No such host is known (${msg.trim()})` : msg);
// Back online: what failed meanwhile says nothing about the sites.
window.addEventListener('online', () => {
  lost.clear();
  for (const [id, d] of downUntil) if (NO_HOST.test(d.why)) (downUntil.delete(id), strikes.delete(id));
});

// ───────────── Calls ─────────────
export async function callExt<T>(id: string, method: string, args: unknown[], audio?: Audio): Promise<T> {
  const tracked = !method.startsWith('__');
  try {
    const r = await window.lumina.ext.call(id, method, args, { audio: audio ?? getState().settings.audio });
    if (tracked) recordOutcome(id, true);
    return r;
  } catch (e: any) {
    const raw = String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    const msg = plainError(/[\w.-]+ needs a quick check first.*/i.exec(raw)?.[0] ?? raw);
    if (NO_HOST.test(msg)) {
      // Looked at a moment later: by then it's clear whether other sources are lost too.
      const down = lineIsDown(id);
      setTimeout(() => {
        if (down || lost.size > 1 || navigator.onLine === false) return;
        logError(id, method, args, msg);
        if (tracked) recordOutcome(id, false);
      }, 4000);
      throw new Error(msg);
    }
    // A site's check is something to do, not a fault: the source page says so and has the button.
    if (!NEEDS_CHECK.test(msg) && !NOT_OFFERED.test(msg) && navigator.onLine !== false) logError(id, method, args, msg);
    // Being offline, a feature the source doesn't have, or a setting you haven't filled in isn't an outage.
    if (tracked && navigator.onLine !== false && !NOT_AN_OUTAGE.test(msg)) recordOutcome(id, false);
    throw new Error(msg);
  }
}

function toPage(r: unknown): ExtPage {
  if (Array.isArray(r)) return { items: r as ExtSearchItem[], hasNextPage: false };
  const o = (r ?? {}) as Partial<ExtPage>;
  return { items: Array.isArray(o.items) ? o.items : [], hasNextPage: !!o.hasNextPage };
}

/** One slow or broken site shouldn't hold up a search across many sources (20 s: an extension starting cold on
 * Android, or a busy site, took longer than 15 s and was counted as down). */
const SEARCH_TIMEOUT_MS = 20_000;

/**
 * Sites that are down (no DNS, 5xx, Cloudflare block, too slow) are remembered for 10 minutes, and searches on
 * them fail at once instead of making every search wait for the same dead site again.
 */
const DOWN_MS = 10 * 60_000;
const downUntil = new Map<string, { until: number; why: string }>();
const DOWN_ERROR = /no such host|enotfound|eai_again|econnrefused|econnreset|etimedout|http error 5\d\d|\b5(?:02|03|04|20|21|22|23|24|30)\b|blocking lumina|took too long|timed out|the check took/i;
export function sourceDown(id: string): string | null {
  const d = downUntil.get(id);
  if (!d) return null;
  if (Date.now() > d.until) return (downUntil.delete(id), null);
  return d.why;
}
/** Forget that a source was down (the user pressed Retry). */
export function clearSourceDown(id: string, error?: string) {
  allowChecks(error);
  downUntil.delete(id);
  strikes.delete(id);
  for (const k of [...searchCache.keys()]) if (k.startsWith(id + '\u0000')) searchCache.delete(k);
  dropShared(id);
  for (const k of [...searchPageCache.keys()]) if (k.startsWith(id + '\u0000')) searchPageCache.delete(k);
}
const withTimeout = <T,>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(`${what} took too long (over ${ms / 1000} s)`)), ms))]);
// First pages of plain searches are cached briefly, so searching again (or from another page) is instant.
const searchPageCache = new Map<string, { at: number; p: Promise<ExtPage> }>();
export function searchSourcePage(id: string, query: string, page = 1, filters: Record<string, unknown> = {}): Promise<ExtPage> {
  const plain = page === 1 && !Object.keys(filters).length;
  const key = `${id}\u0000${query.trim().toLowerCase()}`;
  const hit = plain ? searchPageCache.get(key) : undefined;
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.p;
  const down = sourceDown(id);
  if (down) return Promise.reject(new Error(`Skipped: this site was down a moment ago (${down}). Retry to check again.`));
  const p = withTimeout(callExt(id, 'search', [query, page, filters]), SEARCH_TIMEOUT_MS, 'The search')
    .then(toPage)
    .then((r) => {
      strikes.delete(id);
      return r;
    })
    .catch((e: Error) => {
      if (navigator.onLine && DOWN_ERROR.test(e.message)) strike(id, e.message);
      throw e;
    });
  if (plain) {
    searchPageCache.set(key, { at: Date.now(), p });
    p.catch(() => searchPageCache.delete(key));
    // Nothing found isn't kept long: a busy site sometimes answers empty, and that said "not there" for 10 minutes.
    void p.then((r) => !r.items.length && setTimeout(() => searchPageCache.get(key)?.p === p && searchPageCache.delete(key), EMPTY_KEEP_MS), () => {});
  }
  return p;
}
/** How long an empty answer is reused. */
const EMPTY_KEEP_MS = 45_000;
/**
 * A site only counts as down after two failures in a row (or one that says the name doesn't exist at all): one slow
 * answer used to skip the source in every search for 10 minutes, so it said a title wasn't there when it was.
 */
const strikes = new Map<string, number>();
function strike(id: string, why: string) {
  const hard = /no such host|enotfound|blocking lumina/i.test(why);
  const n = (strikes.get(id) ?? 0) + 1;
  strikes.set(id, n);
  if (hard || n >= 2) downUntil.set(id, { until: Date.now() + DOWN_MS, why: why.slice(0, 90) });
}

/**
 * Loads installed extensions in the background shortly after start, so the first search on each one doesn't
 * wait for it to load (Android APK extensions are converted and started on first use). Two at a time, no network.
 */
export function warmExtensions() {
  const s = getState();
  const list = Object.values(s.installed).filter((e) => !isExtOff(s, e.id));
  let i = 0;
  const next = (): Promise<void> | void => {
    const e = list[i++];
    if (!e) return;
    return callExt(e.id, 'getFilters', []).catch(() => {}).then(next);
  };
  setTimeout(() => {
    void next();
    void next();
  }, 2500);
}
// Searches are cached for 10 minutes, so the manual finder and a second visit reuse the automatic search.
const searchCache = new Map<string, { at: number; p: Promise<ExtSearchItem[]> }>();
export function searchSource(id: string, query: string): Promise<ExtSearchItem[]> {
  const key = id + '\u0000' + query.trim().toLowerCase();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.p;
  const p = searchSourcePage(id, query).then((r) => r.items ?? []);
  p.catch(() => searchCache.delete(key));
  void p.then((l) => !l.length && setTimeout(() => searchCache.get(key)?.p === p && searchCache.delete(key), EMPTY_KEEP_MS), () => {});
  searchCache.set(key, { at: Date.now(), p });
  return p;
}
// ───────────── Shared results (fast on slow connections) ─────────────
// The same request made twice at once runs once; recent results are reused; and the last result of the
// catalog, title and episode/chapter lists is kept on disk so a page shows at once and refreshes behind.
const memo = new Map<string, { at: number; p: Promise<unknown> }>();
const SAVED_KEY = 'lumina.srccache';
const SAVED_MAX = 80;
let saved: Record<string, { at: number; v: unknown }> = (() => {
  try {
    return JSON.parse(localStorage.getItem(SAVED_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
let saveTimer: number | undefined;
function keep(key: string, v: unknown) {
  try {
    if (JSON.stringify(v).length > 300_000) return; // a huge list isn't worth the disk
  } catch {
    return;
  }
  saved[key] = { at: Date.now(), v };
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    const entries = Object.entries(saved).sort((a, b) => b[1].at - a[1].at).slice(0, SAVED_MAX);
    saved = Object.fromEntries(entries);
    for (let n = entries.length; n > 0; n = Math.floor(n * 0.7)) {
      try {
        localStorage.setItem(SAVED_KEY, JSON.stringify(Object.fromEntries(entries.slice(0, n))));
        return;
      } catch {
        /* storage full: keep fewer */
      }
    }
  }, 800);
}
/** The last saved result for a request, shown while a fresh one loads (stale-while-revalidate). */
export function peekSaved<T>(key: string): T | undefined {
  return saved[key]?.v as T | undefined;
}
function shared<T>(key: string, ttl: number, run: () => Promise<T>, persist = false): Promise<T> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.p as Promise<T>;
  const p = run();
  memo.set(key, { at: Date.now(), p });
  p.then((v) => persist && keep(key, v), () => memo.delete(key));
  if (memo.size > 300) memo.delete(memo.keys().next().value!);
  return p;
}
/** Forget the shared results of one source (the user pressed Retry or Refresh). */
export function dropShared(id: string) {
  for (const k of [...memo.keys()]) if (k.includes(`:${id}:`)) memo.delete(k);
}
export const cacheKeys = {
  popular: (id: string, page: number) => `pop:${id}:${page}`,
  latest: (id: string, page: number) => `lat:${id}:${page}`,
  details: (id: string, itemId: string) => `det:${id}:${itemId}`,
  episodes: (id: string, itemId: string, audio: Audio) => `eps:${id}:${itemId}:${audio}`,
  chapters: (id: string, itemId: string) => `chs:${id}:${itemId}`,
};
const MIN = 60_000;
export const popularPage = (id: string, page = 1) =>
  shared(cacheKeys.popular(id, page), 10 * MIN, async () => toPage(await callExt(id, 'getPopular', [page])), page === 1);
export const latestPage = (id: string, page = 1) =>
  shared(cacheKeys.latest(id, page), 5 * MIN, async () => toPage(await callExt(id, 'getLatest', [page])), page === 1);
export const sourceFilters = (id: string) =>
  shared(`flt:${id}:`, 60 * MIN, () => callExt<ExtFilter[]>(id, 'getFilters', []).catch(() => [] as ExtFilter[]));
// ───────────── Linked entries that don't line up with AniList ─────────────
// A source can list a show differently from AniList: one entry for a season AniList splits in parts, or two
// entries ("… Part 2", "Season 2") for what AniList has as one. A link can therefore carry extra instructions
// after the source's own id, which every list of episodes or chapters follows:
//   "#lumina-eps=13-24"            only units 13–24 of the entry, numbered from 1 (a cut);
//   "#lumina-join=<id2>,<id3>"     the entry followed by those entries, numbered on (a join).
// Both work for episodes and chapters. Links saved by older versions (cuts only) still read the same, and an
// id with something unknown after it is used as it is.
const SLICE = /#lumina-eps=(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/;
const JOIN = /#lumina-join=([^#]*)$/;
/** The source's own id for a (possibly cut or joined) item. */
export const baseItemId = (itemId: string) => itemId.replace(SLICE, '').replace(JOIN, '');
export const sliceItemId = (itemId: string, from: number, to: number) => `${baseItemId(itemId)}#lumina-eps=${from}-${to}`;
export const joinItemId = (itemId: string, more: string[]) =>
  more.length ? `${baseItemId(itemId)}#lumina-join=${more.map((x) => encodeURIComponent(baseItemId(x))).join(',')}` : baseItemId(itemId);
/** The range a cut item id keeps ([from, to]), or null for a plain or joined one. */
export const sliceRange = (itemId: string): [number, number] | null => {
  const m = SLICE.exec(itemId);
  return m ? [Number(m[1]), Number(m[2])] : null;
};
/** Whether an item id is already cut down to some of its episodes. */
export const isSliced = (itemId: string) => SLICE.test(itemId);
/** The extra entries a joined item id adds after its own (none for a plain or cut id). */
export const joinedIds = (itemId: string): string[] => {
  const m = JOIN.exec(itemId);
  return m ? m[1].split(',').filter(Boolean).map((x) => decodeURIComponent(x)) : [];
};
const round = (n: number) => Math.round(n * 100) / 100;
/** Episodes or chapters of a (possibly cut or joined) item: `load` fetches one plain entry. */
function units<T extends { number: number }>(itemId: string, load: (plainId: string) => Promise<T[]>): Promise<T[]> {
  const cut = SLICE.exec(itemId);
  if (cut) {
    const from = Number(cut[1]);
    const to = Number(cut[2]);
    return load(baseItemId(itemId)).then((list) =>
      (list ?? []).filter((e) => e.number >= from && e.number <= to).map((e) => ({ ...e, number: round(e.number - from + 1) })),
    );
  }
  const more = joinedIds(itemId);
  if (!more.length) return load(itemId);
  return Promise.all([load(baseItemId(itemId)), ...more.map((x) => load(x).catch(() => [] as T[]))]).then((lists) => {
    const out: T[] = [];
    let top = 0;
    for (const list of lists) {
      const sorted = [...(list ?? [])].sort((x, y) => x.number - y.number);
      const low = sorted.find((e) => e.number > 0)?.number ?? 0;
      // An entry that starts again at 1 is numbered on after the ones before; one already numbered on is kept.
      const shift = low && low <= top ? top : 0;
      for (const e of sorted) out.push(shift ? { ...e, number: round(e.number + shift) } : e);
      for (const e of sorted) top = Math.max(top, round(e.number + shift));
    }
    return out;
  });
}
export const sourceDetails = (id: string, itemId: string) => {
  itemId = baseItemId(itemId);
  return shared(cacheKeys.details(id, itemId), 30 * MIN, () => callExt<ExtDetails>(id, 'getDetails', [itemId]), true);
};
export const sourceEpisodes = (id: string, itemId: string, audio?: Audio): Promise<ExtEpisode[]> => {
  const a = audio ?? getState().settings.audio;
  return units(itemId, (plain) => shared(cacheKeys.episodes(id, plain, a), 5 * MIN, () => callExt<ExtEpisode[]>(id, 'getEpisodes', [plain], a), true));
};
export const sourceChapters = (id: string, itemId: string): Promise<ExtChapter[]> =>
  units(itemId, (plain) => shared(cacheKeys.chapters(id, plain), 5 * MIN, () => callExt<ExtChapter[]>(id, 'getChapters', [plain]), true));
// Page lists are cached so the next chapter can be fetched while you read the current one.
const pageCache = new Map<string, { at: number; p: Promise<ExtPageImage[]> }>();
export function sourcePages(id: string, chapterId: string): Promise<ExtPageImage[]> {
  const key = `${id}\u0000${chapterId}`;
  const hit = pageCache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60_000) return hit.p;
  const p = callExt<ExtPageImage[]>(id, 'getPages', [chapterId]);
  pageCache.set(key, { at: Date.now(), p });
  p.catch(() => pageCache.delete(key));
  if (pageCache.size > 40) pageCache.delete(pageCache.keys().next().value!);
  return p;
}

/** A chapter's page links stopped working: ask for new ones next time. */
export const forgetPages = (id: string, chapterId: string) => void pageCache.delete(`${id}\u0000${chapterId}`);

/** Which optional methods an installed extension implements (cached). */
const methodCache = new Map<string, Promise<string[]>>();
export function extMethods(meta: ExtMeta): Promise<string[]> {
  const key = `${meta.id}@${meta.version}@${meta.installedAt}`;
  if (!methodCache.has(key)) {
    methodCache.set(
      key,
      window.lumina.ext.call(meta.id, '__methods', [], {}).then(
        (m) => (Array.isArray(m) ? m : []),
        () => [],
      ),
    );
  }
  return methodCache.get(key)!;
}

/**
 * Catalog extensions (AniList and the like) list titles but have no videos of their own. Known by name, or
 * learned: every request for video failed, several times, and none ever worked.
 */
const NO_VIDEO_KEY = 'lumina.noVideo.v1';
let noVideo: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(NO_VIDEO_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
export const callIsMetadataOnly = (id: string) => /(^|\.)(anilist|myanimelist|kitsu|simkl)$/i.test(id) || (noVideo[id] ?? 0) >= 4;
function noteVideo(id: string, had: boolean) {
  // -1: it has given videos before, so later failures are just failures.
  const next = had ? -1 : noVideo[id] === -1 ? -1 : (noVideo[id] ?? 0) + 1;
  if (next === noVideo[id]) return;
  noVideo = { ...noVideo, [id]: next };
  try {
    localStorage.setItem(NO_VIDEO_KEY, JSON.stringify(noVideo));
  } catch {
    /* only a hint */
  }
}

// Streams are cached so "next episode" can be resolved ahead of time. Working them out is the slow part of
// starting an episode (some extensions take 5–10 s), while the links themselves usually stay good for hours.
// So the lists are also kept on this device for a few hours: opening or resuming an episode again starts at once
// after one quick check that the link still answers (a dead one is fetched fresh, as before).
const streamCache = new Map<string, { at: number; p: Promise<ExtStream[]> }>();
const STREAM_MEM_MS = 30 * 60_000;
const STREAM_KEEP_KEY = 'lumina.streams.v1';
const STREAM_KEEP_MS = 3 * 3600_000;
const STREAM_KEEP_MAX = 60;
type KeptStreams = Record<string, { at: number; list: ExtStream[] }>;
const readKept = (): KeptStreams => {
  try {
    return JSON.parse(localStorage.getItem(STREAM_KEEP_KEY) ?? '{}');
  } catch {
    return {};
  }
};
function keepStreams(key: string, list: ExtStream[]) {
  if (!list.length) return;
  const all = readKept();
  all[key] = { at: Date.now(), list };
  const keys = Object.keys(all).sort((x, y) => all[x].at - all[y].at);
  for (const k of keys) if (Date.now() - all[k].at > STREAM_KEEP_MS || Object.keys(all).length > STREAM_KEEP_MAX) delete all[k];
  try {
    localStorage.setItem(STREAM_KEEP_KEY, JSON.stringify(all));
  } catch {
    /* full: only a speed-up */
  }
}
/** A kept list stopped working (links expired): forget it here and on this device, so the next ask is fresh. */
export function forgetStreams(id: string, episodeId: string) {
  const all = readKept();
  for (const a of ['sub', 'dub']) {
    const key = `${id}\u0000${episodeId}\u0000${a}`;
    // Its mirrors are measured afresh too: fresh links may be the same addresses, working again.
    if (all[key]) forgetMeasured(all[key].list);
    streamCache.delete(key);
    delete all[key];
  }
  try {
    localStorage.setItem(STREAM_KEEP_KEY, JSON.stringify(all));
  } catch {
    /* only a speed-up */
  }
}
/** What Lumina says when a source only has torrents. Its wording is looked for where sources are compared. */
export const ONLY_TORRENTS = 'This source only gives torrents, which Lumina can’t play. Pick another source.';
/** Links as sources give them → ones the player knows: torrents left out, DASH marked, unknown kinds looked at. */
async function playableStreams(raw: ExtStream[]): Promise<ExtStream[]> {
  const list = raw ?? [];
  const web = list.filter((s) => s && /^https?:/i.test(String(s.url)) && !/\.torrent(?:$|[?#])/i.test(s.url));
  if (!web.length && list.some((s) => /^magnet:|\.torrent(?:$|[?#])/i.test(String(s?.url)))) throw new Error(ONLY_TORRENTS);
  return Promise.all(
    web.map(async (s): Promise<ExtStream> => {
      const kind = String(s.type);
      if (kind === 'dash' || /\.mpd(?:$|[?#])/i.test(s.url)) return { ...s, type: 'hls', dash: true };
      if (kind === 'hls' || kind === 'mp4') return s;
      const head = await peek(s).catch(() => '');
      return /<MPD[\s>]/.test(head) ? { ...s, type: 'hls', dash: true } : { ...s, type: /^\s*#EXTM3U/.test(head) || (!head && /hls|playlist|master/i.test(s.url)) ? 'hls' : 'mp4' };
    }),
  );
}
/** The first bytes of a stream, as text. */
async function peek(s: ExtStream): Promise<string> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 5000);
  try {
    const res = await fetch(await playableUrl(s.url, s.headers), { signal: ctl.signal, headers: { Range: 'bytes=0-1023' } });
    const reader = res.body?.getReader();
    const got = await reader?.read();
    void reader?.cancel().catch(() => {});
    return new TextDecoder().decode(got?.value?.slice(0, 1024));
  } finally {
    clearTimeout(timer);
  }
}
function askStreams(id: string, episodeId: string, a: Audio, key: string): Promise<ExtStream[]> {
  return callExt<ExtStream[]>(id, 'getStreams', [episodeId], a).then(playableStreams).then((raw) => {
    const list = labelStreams(raw);
    if (list.length) noteVideo(id, true);
    if (hasWanted(list, a)) keepStreams(key, list);
    else {
      // Your audio isn't in it: it may be a server that was slow this once. Not kept, and asked again soon.
      const c = streamCache.get(key);
      if (c) c.at = Date.now() - STREAM_MEM_MS + 60_000;
    }
    return list;
  }, (e) => {
    if (navigator.onLine) noteVideo(id, false);
    throw e;
  });
}
/** A list that has the audio asked for, or that doesn't label audio at all. */
const hasWanted = (list: ExtStream[], a: Audio) => list.length > 0 && (list.some((x) => matchesAudio(x, a)) || list.every((x) => !x.audio));
export function sourceStreams(id: string, episodeId: string, audio?: Audio): Promise<ExtStream[]> {
  const a = audio ?? getState().settings.audio;
  const key = `${id}\u0000${episodeId}\u0000${a}`;
  const hit = streamCache.get(key);
  if (hit && Date.now() - hit.at < STREAM_MEM_MS) return hit.p;
  // Many sources return sub and dub together: reuse the other audio's answer when it already has ours.
  const otherKey = `${id}\u0000${episodeId}\u0000${a === 'dub' ? 'sub' : 'dub'}`;
  const other = streamCache.get(otherKey);
  const all = readKept();
  const usable = (k: { at: number; list: ExtStream[] } | undefined, ok: (l: ExtStream[]) => boolean) => {
    if (!k || Date.now() - k.at >= STREAM_KEEP_MS) return null;
    const list = labelStreams(k.list);
    return ok(list) ? list : null;
  };
  // The other audio's answer only counts when it clearly has ours too: extensions are told which one you want.
  const kept = usable(all[key], (l) => hasWanted(l, a)) ?? usable(all[otherKey], (l) => l.some((x) => matchesAudio(x, a)));
  let p: Promise<ExtStream[]>;
  if (other && Date.now() - other.at < STREAM_MEM_MS) {
    p = other.p.then(
      (list) => (list.some((x) => matchesAudio(x, a)) ? list : askStreams(id, episodeId, a, key)),
      () => askStreams(id, episodeId, a, key),
    );
  } else if (kept) {
    // Kept from earlier: used if its best link still answers (a fraction of a second), else asked afresh.
    const best = sortStreams(kept, a)[0];
    p = probeStream(best, 2500).then(
      () => kept,
      () => askStreams(id, episodeId, a, key),
    );
  } else p = askStreams(id, episodeId, a, key);
  streamCache.set(key, { at: Date.now(), p });
  p.catch(() => streamCache.delete(key));
  return p;
}

/** Which titles and sources to show while 18+ is on: everything, only general ones, or only 18+ ones. */
export type AdultFilter = 'all' | 'safe' | 'adult';
/** With 18+ off, adult things never show. With it on, the filter decides. */
export function passesAdult(nsfw: boolean | undefined, showAdult: boolean, filter: AdultFilter = 'all') {
  if (!showAdult) return !nsfw;
  return filter === 'all' || (filter === 'safe' ? !nsfw : !!nsfw);
}

export const supports = (e: ExtMeta, kind: 'anime' | 'manga') => (e.type ?? 'anime') === kind || e.type === 'multi';

/** Installed, enabled extensions the user may see (18+ ones hidden unless enabled), 18+ last. */
export function usableExtensions(installed: Record<string, ExtMeta>, showAdult: boolean, kind?: ContentType): ExtMeta[] {
  const s = getState();
  return Object.values(installed)
    .filter((e) => (showAdult || !e.nsfw) && !isExtOff(s, e.id))
    .filter((e) => !kind || kind === 'multi' || supports(e, kind))
    .sort((a, b) => Number(a.nsfw) - Number(b.nsfw) || a.name.localeCompare(b.name));
}

/** URL the player / reader can load: goes through the local proxy, which adds headers and CORS. */
const headerKeys = new Map<string, Promise<string>>();
export async function playableUrl(url: string, headers?: Record<string, string>) {
  if (!/^https?:\/\//.test(url)) return url;
  // One IPC round trip per distinct header set, not per page image.
  const hk = JSON.stringify(headers ?? {});
  let kp = headerKeys.get(hk);
  if (!kp) {
    kp = window.lumina.net.register(headers ?? {});
    headerKeys.set(hk, kp);
    kp.catch(() => headerKeys.delete(hk));
  }
  const key = await kp;
  return `${window.lumina.proxyBase}?k=${key}&u=${encodeURIComponent(url)}`;
}

/** What the player opens for a stream. A DASH one becomes HLS here, kept for as long as its links usually last. */
const dashUrls = new Map<string, { at: number; p: Promise<string> }>();
export function streamUrl(s: ExtStream): Promise<string> {
  const apart = !s.dash && !!withSoundTracks(s, (u) => u);
  if (!s.dash && !apart) return playableUrl(s.url, s.headers);
  const key = measureKey(s);
  const had = dashUrls.get(key);
  if (had && Date.now() - had.at < 20 * 60_000) return had.p;
  const p = (async () => {
    const src = await playableUrl(s.url, s.headers);
    const res = await fetch(src, { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const proxy = src.slice(0, src.indexOf('&u=') + 3);
    const via = (u: string) => proxy + encodeURIComponent(u);
    if (apart) {
      // A main playlist names its own sound.
      if (/#EXT-X-STREAM-INF/.test(await res.text())) return src;
      return URL.createObjectURL(new Blob([withSoundTracks(s, via)!], { type: 'application/vnd.apple.mpegurl' }));
    }
    const bytes = async (u: string, range: string) => (await fetch(via(u), { headers: { Range: range }, signal: AbortSignal.timeout(15_000) })).arrayBuffer();
    const { dashToHls } = await import('./dash');
    return dashToHls(await res.text(), s.url, via, bytes);
  })();
  dashUrls.set(key, { at: Date.now(), p });
  p.catch(() => dashUrls.delete(key));
  return p;
}

export interface Probe {
  ms: number;
  /** The best height found in the playlist (0 = it doesn't say). */
  height: number;
  /** Languages of separate audio tracks in the playlist. */
  langs: string[];
}
export const readText = async (url: string, signal: AbortSignal) => {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const text = await res.text();
  if (!text.includes('#EXT')) throw new Error('not a playlist');
  return text;
};
/** The first address listed in a playlist, resolved against it. */
const firstUri = (text: string, base: string) => {
  const line = text.split(/\r?\n/).find((l) => l.trim() && !l.startsWith('#'));
  if (!line) throw new Error('empty playlist');
  return new URL(line.trim(), base).href;
};
/** Opens an address just far enough to see that real data comes back, then drops the connection. */
async function firstBytes(url: string, signal: AbortSignal, range: boolean) {
  const res = await fetch(url, { signal, headers: range ? { Range: 'bytes=0-1023' } : {} });
  if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
  if (/text\/html|application\/json/i.test(res.headers.get('content-type') ?? '')) throw new Error('not a video');
  const reader = res.body?.getReader();
  const got = await reader?.read();
  void reader?.cancel().catch(() => {});
  if (!got?.value?.length) throw new Error('no data');
}
/** Checks that a stream answers (see measureStream for whether it's fast enough). */
export async function inspectStream(s: ExtStream, timeoutMs: number): Promise<Probe> {
  const started = performance.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const url = await streamUrl(s);
    const out: Probe = { ms: 0, height: 0, langs: [] };
    if (s.type === 'hls') {
      const text = await readText(url, ctl.signal);
      out.height = Math.max(0, ...[...text.matchAll(/RESOLUTION=\d+x(\d+)/g)].map((m) => Number(m[1])));
      out.langs = [...text.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g)].map((m) => (/LANGUAGE="([^"]+)"/.exec(m[0])?.[1] ?? /NAME="([^"]+)"/.exec(m[0])?.[1] ?? '').toLowerCase());
    } else await firstBytes(url, ctl.signal, true);
    out.ms = performance.now() - started;
    return out;
  } finally {
    clearTimeout(timer);
  }
}
const probeStream = (s: ExtStream, timeoutMs: number) => inspectStream(s, timeoutMs).then((p) => p.ms);

/** How fast a stream really delivers video. `speed` 1 = as fast as it plays (so it would keep buffering). */
export interface Measured extends Probe {
  speed: number;
  /** Bytes per second, to tell a slow server from a slow connection. */
  rate: number;
}
/** Enough of one piece of video to tell its speed, without using up a phone's data. */
const SAMPLE = 500_000;
const SAMPLE_SLOW = 250_000;
/**
 * Downloads part of a piece of the video and compares the speed with what watching it needs. A server that sends
 * its first bytes and then crawls looks fine to a simple check, but never gets an episode going.
 */
export async function measureStream(s: ExtStream, timeoutMs: number, given?: AbortSignal): Promise<Measured> {
  const started = performance.now();
  const ctl = new AbortController();
  given?.addEventListener('abort', () => ctl.abort(), { once: true });
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  // On a slow connection a smaller piece says as much, and leaves room for the other sources.
  const sample = slowLine() ? SAMPLE_SLOW : SAMPLE;
  try {
    let at = await streamUrl(s);
    let secs = 0;
    let height = 0;
    let langs: string[] = [];
    let bits = 0;
    if (s.type === 'hls') {
      let text = await readText(at, ctl.signal);
      height = Math.max(0, ...[...text.matchAll(/RESOLUTION=\d+x(\d+)/g)].map((m) => Number(m[1])));
      langs = [...text.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g)].map((m) => (/LANGUAGE="([^"]+)"/.exec(m[0])?.[1] ?? /NAME="([^"]+)"/.exec(m[0])?.[1] ?? '').toLowerCase());
      if (text.includes('#EXT-X-STREAM-INF')) {
        bits = Number(/[:,]BANDWIDTH=(\d+)/.exec(text)?.[1] ?? 0);
        at = firstUri(text, at);
        text = await readText(at, ctl.signal);
      }
      secs = Number(/#EXTINF:([\d.]+)/.exec(text)?.[1] ?? 0);
      // Pieces that share one file say nothing about their own size.
      if (text.includes('#EXT-X-BYTERANGE')) secs = 0;
      at = firstUri(text, at);
    }
    const asked = performance.now();
    // A range request goes around the read-ahead, so checking a mirror doesn't download the next pieces too.
    let res = await fetch(at, { signal: ctl.signal, headers: { Range: `bytes=0-${sample - 1}` } });
    if (!res.ok && res.status !== 206) res = await fetch(at, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (/text\/html|application\/json/i.test(res.headers.get('content-type') ?? '')) throw new Error('not a video');
    const total = Number(/\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1] ?? 0) || (res.status === 200 ? Number(res.headers.get('content-length') ?? 0) : 0);
    const reader = res.body?.getReader();
    const first = performance.now();
    let bytes = 0;
    try {
      while (reader && bytes < sample) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
      }
    } catch (e) {
      // Time's up: what arrived until now tells the speed.
      if (!bytes || given?.aborted) throw e;
    }
    void reader?.cancel().catch(() => {});
    if (!bytes) throw new Error('no data');
    const now = performance.now();
    const rate = bytes / Math.max(0.02, (now - first) / 1000);
    const size = total || bytes;
    // What a second of video takes: from this piece, else the playlist's own figure, else a usual 1080p.
    const perSec = secs > 0 && (total || bytes < sample) ? size / secs : bits ? bits / 8 : 500_000;
    const whole = (first - asked) / 1000 + (perSec * (secs || 6)) / rate;
    return { ms: now - started, height, langs, speed: (secs || 6) / Math.max(0.001, whole), rate };
  } finally {
    clearTimeout(timer);
  }
}

// Mirrors measured a moment ago aren't measured again: switching mirror, switching source and getting the next
// episode ready used to measure the same servers over and over, each time costing seconds. A good result counts for
// 90 s, a dead mirror for 45 s (so a failover skips it at once), and two asks for the same mirror share one measuring.
const MEASURED_OK_MS = 90_000;
const MEASURED_DEAD_MS = 45_000;
const measured = new Map<string, { at: number; m: Measured | null }>();
const measuring = new Map<string, Promise<Measured>>();
/** Checks still running for other things (the title's page, sources compared in the background). */
const checks = new Set<AbortController>();
/** An episode starts now: whatever is still being measured would take the connection from it. */
export function stopMeasuring() {
  for (const c of checks) c.abort();
}
const measureKey = (s: ExtStream) => `${s.url}\u0000${JSON.stringify(s.headers ?? {})}`;
function measureOnce(s: ExtStream, timeoutMs: number, given?: AbortSignal): Promise<Measured> {
  const key = measureKey(s);
  const c = measured.get(key);
  if (c && Date.now() - c.at < (c.m ? MEASURED_OK_MS : MEASURED_DEAD_MS)) return c.m ? Promise.resolve(c.m) : Promise.reject(new Error('dead a moment ago'));
  let p = measuring.get(key);
  if (!p) {
    p = measureStream(s, timeoutMs, given);
    measuring.set(key, p);
    p.then(
      (m) => measured.set(key, { at: Date.now(), m }),
      // Offline isn't the mirror's fault: not remembered as dead.
      () => navigator.onLine !== false && !given?.aborted && measured.set(key, { at: Date.now(), m: null }),
    ).finally(() => measuring.delete(key));
    if (measured.size > 300) measured.delete(measured.keys().next().value!);
  }
  return p;
}
/** Forget what was measured for these streams (their links were refreshed, or playback proved them wrong). */
export const forgetMeasured = (list: ExtStream[]) => list.forEach((s) => measured.delete(measureKey(s)));
/** Playback just failed on this mirror: whatever it measured before, it counts as dead for a while. */
export const markMirrorDead = (s: ExtStream) => void measured.set(measureKey(s), { at: Date.now(), m: null });

/** Fast enough to watch without stopping (with some room for a dip). */
const SMOOTH = 1.3;
export interface Ranked {
  /** Best first: smooth ones by quality, then the slow ones by speed, then those that failed. */
  streams: ExtStream[];
  /** Streams that gave video at all. */
  played: number;
  /** The first one is fast enough to watch. */
  smooth: boolean;
  quality: number;
  ms: number;
  /** Measured speeds (1 = exactly as fast as it plays); 0 for one that gave nothing. */
  speeds: Map<ExtStream, number>;
}
/**
 * Orders an episode's streams by how well they'll really play. The best few are measured at once; the top quality
 * wins as long as its server keeps up, and a slow server goes behind a lower quality that plays without stopping.
 */
export async function rankStreams(sorted: ExtStream[], budgetMs = 6000): Promise<Ranked> {
  const q = (s: ExtStream, m?: Measured | null) => qualityNum(s.quality) || m?.height || 0;
  const got = new Map<ExtStream, Measured | null>();
  const GROUP = 4;
  const began = performance.now();
  // Once it's decided, the others stop: they would share the connection with the video that starts now.
  const ctl = new AbortController();
  checks.add(ctl);
  for (let from = 0; from < Math.min(sorted.length, 12); from += GROUP) {
    // One that plays, even slowly, after the whole budget and a half: start with it instead of measuring a third
    // group (that alone took up to 18 s before the episode began).
    if (from > 0 && performance.now() - began > budgetMs * 1.5 && [...got.values()].some(Boolean)) break;
    const group = sorted.slice(from, from + GROUP);
    await new Promise<void>((resolve) => {
      let left = group.length;
      let grace: ReturnType<typeof setTimeout> | undefined;
      for (const s of group) {
        void measureOnce(s, budgetMs, ctl.signal)
          .then((m) => {
            got.set(s, m);
            // A smooth one of the best quality here: a moment for an equal, quicker one, then go.
            if (m.speed >= SMOOTH && q(s, m) >= Math.max(...group.map((x) => q(x)))) {
              clearTimeout(grace);
              grace = setTimeout(resolve, 350);
            } else if (m.speed >= SMOOTH) grace ??= setTimeout(resolve, 2000); // a good one is there: better ones get 2 s
          })
          .catch(() => ctl.signal.aborted || got.set(s, null))
          .finally(() => --left === 0 && resolve());
      }
    });
    if ([...got.values()].some((m) => m && m.speed >= SMOOTH)) break;
  }
  ctl.abort();
  checks.delete(ctl);
  const ok = sorted.filter((s) => got.get(s));
  const m = (s: ExtStream) => got.get(s)!;
  // All slow at the same pace: they were sharing your connection, not slow themselves. Count it as theirs alone.
  const rates = ok.map((s) => m(s).rate);
  const alone = ok.length > 1 && !ok.some((s) => m(s).speed >= SMOOTH) && Math.max(...rates) < Math.min(...rates) * 3 ? ok.length * 0.9 : 1;
  const smooth = ok.filter((s) => m(s).speed * alone >= SMOOTH);
  // Equal quality: the clearly faster server first, else the order they came in.
  const tier = (s: ExtStream) => (m(s).speed >= 4 ? 2 : m(s).speed >= 2 ? 1 : 0);
  smooth.sort((a, b) => q(b, m(b)) - q(a, m(a)) || tier(b) - tier(a));
  const slow = ok.filter((s) => !smooth.includes(s)).sort((a, b) => m(b).speed - m(a).speed);
  const unknown = sorted.filter((s) => !got.has(s));
  const dead = sorted.filter((s) => got.get(s) === null);
  const streams = [...smooth, ...unknown, ...slow, ...dead];
  const top = smooth[0] ?? slow[0];
  if (!smooth.length && slow.length) streams.sort((a, b) => Number(b === top) - Number(a === top));
  const speeds = new Map(sorted.map((s) => [s, (got.get(s)?.speed ?? 0) * alone] as const));
  return { streams, played: ok.length, smooth: !!smooth.length, quality: top ? q(top, m(top)) : 0, ms: top ? m(top).ms : 0, speeds };
}

// The mirror (video server) that last played for a show on a source, per device: tried first next time, so an
// episode doesn't start on a server that failed last episode too.
const MIRROR_KEY = 'lumina.goodMirror.v1';
const mirrorId = (st: ExtStream) => {
  let host = '';
  try {
    host = new URL(st.url).hostname.split('.').slice(-2).join('.');
  } catch {
    /* not a URL */
  }
  return `${host}|${(st.quality ?? '').replace(/\d{3,4}p/gi, '').trim().toLowerCase()}`;
};
export function rememberMirror(mediaId: number, extId: string, st: ExtStream) {
  try {
    const all = JSON.parse(localStorage.getItem(MIRROR_KEY) ?? '{}');
    all[`${mediaId}:${extId}`] = mirrorId(st);
    const keys = Object.keys(all);
    if (keys.length > 400) delete all[keys[0]];
    localStorage.setItem(MIRROR_KEY, JSON.stringify(all));
  } catch {
    /* only a hint */
  }
}
/** The streams with the ones from the mirror that worked last time first (order otherwise kept). */
export function preferMirror(mediaId: number, extId: string, streams: ExtStream[]): ExtStream[] {
  let want = '';
  try {
    want = JSON.parse(localStorage.getItem(MIRROR_KEY) ?? '{}')[`${mediaId}:${extId}`] ?? '';
  } catch {
    /* none */
  }
  if (!want) return streams;
  const host = want.split('|')[0];
  const exact = streams.filter((x) => mirrorId(x) === want);
  const sameHost = streams.filter((x) => !exact.includes(x) && host && mirrorId(x).startsWith(host + '|'));
  if (!exact.length && !sameHost.length) return streams;
  // Only within the right audio: a dub mirror never jumps ahead of the sub you asked for.
  const first = streams[0]?.audio;
  const top = qualityNum(streams[0]?.quality);
  // …and never a lower quality ahead of a higher one.
  const ok = (x: ExtStream) => (!first || !x.audio || x.audio === first) && qualityNum(x.quality) >= top;
  const front = [...exact, ...sameHost].filter(ok);
  return [...front, ...streams.filter((x) => !front.includes(x))];
}

/** Your audio first, then the highest quality. */
export const compareStreams = (audio: Audio) => (a: ExtStream, b: ExtStream) => {
  const am = matchesAudio(a, audio) ? 2 : !a.audio ? 1 : 0;
  const bm = matchesAudio(b, audio) ? 2 : !b.audio ? 1 : 0;
  if (am !== bm) return bm - am;
  return qualityNum(b.quality) - qualityNum(a.quality);
};
export const sortStreams = (streams: ExtStream[], audio: Audio): ExtStream[] => [...streams].sort(compareStreams(audio));

const ORD: Record<string, string> = { first: '1', second: '2', third: '3', fourth: '4', fifth: '5', sixth: '6', seventh: '7', eighth: '8', ninth: '9', tenth: '10' };
const ROMAN: Record<string, string> = { ii: '2', iii: '3', iv: '4', v: '5', vi: '6' };

/**
 * Lower-case words with seasons written one way: "2nd Season", "Season 2", "Second Season", "S2", "II" → "s2".
 * Split seasons are their own token: "Part 2", "2nd Cour", "Part II" → "p2" (a part is not a season: "Season 3
 * Part 2" is season 3, second half).
 */
function words(t: string) {
  let s = t.toLowerCase().replace(/&/g, ' and ').replace(/['’`]/g, '');
  s = s.replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/g, (w) => ORD[w]);
  s = s.replace(/\b(\d+)(st|nd|rd|th)\b/g, '$1');
  s = s.replace(/[^a-z0-9]+/g, ' ');
  s = s.replace(/\b(part|cour) (ii|iii|iv|vi)\b/g, (_m, _w, r: string) => 'p' + ROMAN[r]);
  s = s.replace(/\b(part|cour) (\d+)\b/g, 'p$2').replace(/\b(\d+) (cour|part)\b/g, 'p$1');
  s = s.replace(/\bseason (\d+)\b/g, 's$1').replace(/\b(\d+) season\b/g, 's$1').replace(/\bs (\d+)\b/g, 's$1');
  s = s.replace(/\b(ii|iii|iv|vi)\b/g, (w) => 's' + ROMAN[w]);
  // Romaji season names: "Dai 2 Ki", "2 Ki", "Ni no Shou"-style cours are rarer; these are the common ones.
  s = s.replace(/\b(dai )?(\d+) ki\b/g, 's$2');
  return s.replace(/\b(the|tv|season|uncensored)\b/g, ' ').split(' ').filter(Boolean);
}

/**
 * Which title on a source an anime is linked to, for the Sub / Dub switch. Many sites list the dub as its own
 * title ("… (Dub)"), so dub has its own link (key "<mediaId>:<extId>:dub"); a link that already is the dub, or a
 * site that serves both audios from one title, is shared. Manga have one link.
 */
export function mappingKey(mediaId: number | string, extId: string, audio: Audio = getState().settings.audio, kind: 'anime' | 'manga' = 'anime') {
  return kind === 'anime' && audio === 'dub' ? `${mediaId}:${extId}:dub` : `${mediaId}:${extId}`;
}
export function findMapping(
  mappings: Record<string, { extId: string; itemId: string; title: string }>,
  mediaId: number | string,
  extId: string,
  audio: Audio = getState().settings.audio,
  kind: 'anime' | 'manga' = 'anime',
) {
  const base = mappings[`${mediaId}:${extId}`];
  if (kind !== 'anime') return base;
  const dub = mappings[`${mediaId}:${extId}:dub`];
  if (audio === 'dub') return dub ?? (base && isDub(base.title) ? base : undefined);
  return base ?? (dub && !isDub(dub.title) ? dub : undefined);
}

const stripAudio = (t: string) => t.replace(/[([]\s*(eng(lish)?\s*)?(dub(bed)?|sub(bed)?)\s*[)\]]/gi, ' ').replace(/\b(english )?(dub(bed)?|sub(bed)?)\b/gi, ' ');

/** Tokens that only restate the default ("Season 1", "Part 1") and say nothing about which entry it is. */
const isDefault = (w: string) => w === 's1' || w === 'p1';
export const normalizeTitle = (t: string) => words(stripAudio(t)).filter((w) => !isDefault(w)).join('') || words(stripAudio(t)).join('');

/** How alike two titles are, 0..1. Season and part numbers must agree. */
function similarity(a: string, b: string) {
  let wa = words(stripAudio(a));
  let wb = words(stripAudio(b));
  // "Season 3 Part 2" is not the whole "Season 3": a part-2 entry is cut out of its season instead (findSeasonSlice).
  const parts = (w: string[]) => w.filter((x) => /^p\d+$/.test(x) && x !== 'p1').join();
  if (parts(wa) !== parts(wb)) return 0;
  const seasons = (w: string[]) => w.filter((x) => /^s\d+$/.test(x) && x !== 's1').join();
  if (seasons(wa) !== seasons(wb)) {
    // "Kaguya-sama 2" on one side, "… Season 2" on the other: a bare number 2–9 at the end is a season number.
    const bare = (w: string[]) => {
      const last = w[w.length - 1];
      return w.length > 1 && /^[2-9]$/.test(last) && !/^\d+$/.test(w[w.length - 2]) ? [...w.slice(0, -1), 's' + last] : w;
    };
    const xa = bare(wa);
    const xb = bare(wb);
    if (seasons(xa) !== seasons(xb)) return 0;
    wa = xa;
    wb = xb;
  }
  const ja = wa.filter((w) => !isDefault(w)).join('');
  const jb = wb.filter((w) => !isDefault(w)).join('');
  if (ja === jb) return 1;
  const A = new Set(wa.filter((w) => !isDefault(w)));
  const B = new Set(wb.filter((w) => !isDefault(w)));
  let common = 0;
  for (const w of A) if (B.has(w)) common++;
  return (2 * common) / (A.size + B.size || 1) * 0.9;
}

/** How alike two titles are (0..1), with season and part numbers that must agree. */
export const titleScore = similarity;

/** A title reduced to letters and digits in any script, for exact native-title matches. */
const nativeKey = (t: string) => t.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * How well a manga source fits the language switch (lower is better).
 * English: English sources, then multi-language ones. Original: sources in the title's own language first.
 */
export function langRank(e: Pick<ExtMeta, 'lang'>, mode: 'original' | 'english', country?: string | null): number {
  const l = (e.lang || '').toLowerCase();
  const multi = l === 'all' || l === 'multi' || l === '';
  if (mode === 'english') return l === 'en' ? 0 : multi ? 1 : 2;
  const own = country === 'KR' ? ['ko'] : country === 'CN' || country === 'TW' ? ['zh', 'zh-hans', 'zh-hant', 'zh-tw', 'zh-cn'] : ['ja'];
  return own.includes(l) ? 0 : multi ? 1 : l === 'en' ? 3 : 2;
}

/** "Hunter x Hunter (2011)" → "Hunter x Hunter": AniList adds a year to tell remakes apart, many sites don't. */
const stripYear = (t: string) => t.replace(/\s*\((?:19|20)\d\d\)\s*$/, '');
const namesOf = (media: Media) => [media.title.english, media.title.romaji, media.title.userPreferred, ...(media.synonyms ?? [])].filter((t): t is string => !!t);
/** True when a site's title only fits once the year is left out, so it could be the other version: check further. */
export function fitsWithoutYear(media: Media, title: string) {
  const names = namesOf(media);
  return !names.some((n) => similarity(n, title) >= 0.95) && names.some((n) => stripYear(n) !== n && similarity(stripYear(n), title) === 1);
}

/** Every result scored against the show (0..1+), best first. */
export function rankMatches(results: ExtSearchItem[], media: Media, audio?: Audio): { item: ExtSearchItem; score: number; fit: number }[] {
  const names = namesOf(media);
  const native = media.title.native ? nativeKey(media.title.native) : '';
  const year = media.seasonYear ?? undefined;
  const out: { item: ExtSearchItem; score: number; fit: number }[] = [];
  for (const r of results) {
    let s = Math.max(0, ...names.map((n) => similarity(n, r.title)));
    // Raw (original-language) sources list titles in Japanese/Korean/Chinese script.
    if (native && nativeKey(r.title) === native) s = Math.max(s, 1);
    if (s < 0.9 && !(year && r.year && r.year !== year) && fitsWithoutYear(media, r.title)) s = 0.9;
    if (s <= 0) continue;
    // Prefer the version matching the audio setting (sub by default) when a site lists sub and dub separately.
    const rightAudio = isDub(r.title) === (audio === 'dub');
    if (rightAudio) s += 0.02;
    // Same year as AniList: a small nudge between remakes / same-name shows.
    if (year && r.year) s += r.year === year ? 0.03 : -0.03;
    // `fit` says how sure the match is; the order puts the entry in your audio first among equally good ones.
    out.push({ item: r, score: s + (rightAudio && audio && media.type !== 'MANGA' ? 0.06 : 0), fit: s });
  }
  return out.sort((x, y) => y.score - x.score);
}

/** A match close enough that waiting for the same search under other names can't improve on it. */
export const SURE = 0.97;
/**
 * Asks a source under several names at once and hands over each round of results as it arrives. Stops waiting as soon
 * as `good` says the results will do: one name that a site answers slowly (or never) doesn't hold up the rest.
 */
export function gatherSearch(id: string, queries: string[], good: (pool: ExtSearchItem[]) => 'now' | 'soon' | undefined, soonMs = 900): Promise<{ pool: ExtSearchItem[]; error: string }> {
  return new Promise((resolve) => {
    const pool = new Map<string, ExtSearchItem>();
    let left = queries.length;
    let error = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      resolve({ pool: [...pool.values()], error });
    };
    if (!left) return done();
    for (const q of queries)
      void searchSource(id, q)
        .then(
          (r) => r.forEach((x) => pool.set(x.id, x)),
          (e) => (error = String(e?.message ?? e)),
        )
        .then(() => {
          const verdict = good([...pool.values()]);
          if (--left <= 0 || verdict === 'now') done();
          else if (verdict === 'soon') timer ??= setTimeout(done, soonMs);
        });
  });
}

/** Best result for this show, or undefined if nothing is close enough to pick without asking. */
export function autoMatch(results: ExtSearchItem[], media: Media, audio?: Audio): ExtSearchItem | undefined {
  return rankMatches(results, media, audio).find((x) => x.fit >= 0.85)?.item;
}

/** Search queries to try in turn for a show: English, romaji, then a couple of synonyms. */
export function searchQueries(media: Media): string[] {
  const out: string[] = [];
  for (const t of [media.title.english, media.title.romaji, ...(media.synonyms ?? []).slice(0, 2)]) {
    // Curly quotes and × are written the plain way on most sites: searching with them found nothing there.
    const q = t?.replace(/[‘’]/g, "'").replace(/[“”]/g, '').replace(/×/g, 'x').replace(/[:!?]/g, ' ').replace(/\s+/g, ' ').trim();
    for (const x of q ? [q, stripYear(q)] : []) if (!out.some((o) => o.toLowerCase() === x.toLowerCase())) out.push(x);
  }
  // Then the main title without its subtitle ("Re:Zero − Starting Life in Another World" → "Re Zero"): sites
  // whose search is strict about extra words find it that way.
  for (const t of [media.title.romaji, media.title.english]) {
    const short = t?.split(/\s[:\-–—]\s|:\s/)[0]?.replace(/[:!?]/g, ' ').replace(/\s+/g, ' ').trim();
    if (short && short.length >= 3 && short.length < (t?.length ?? 0) && !out.some((o) => o.toLowerCase() === short.toLowerCase())) out.push(short);
  }
  // Last: the native title, for raw sources that only know it in Japanese/Korean/Chinese.
  if (media.type === 'MANGA' && media.title.native && !out.includes(media.title.native)) out.push(media.title.native);
  return out;
}

export function compareVersions(a: string, b: string) {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

// ───────────── Subtitles ─────────────
const ts = (t: string) => {
  // ASS "h:mm:ss.cc" → "hh:mm:ss.mmm"
  const m = /(\d+):(\d\d):(\d\d)[.,](\d+)/.exec(t.trim());
  if (!m) return '00:00:00.000';
  const ms = m[4].padEnd(3, '0').slice(0, 3);
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3]}.${ms}`;
};

/** One timestamp as WebVTT wants it, "hh:mm:ss.mmm" ("0:01:02,5" and "01:02.50" too); unchanged if it isn't one. */
function cueTime(t: string): string {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/.exec(t.trim());
  if (!m) return t;
  const [, h = '0', mm, ss, frac = '0'] = m;
  return `${h.padStart(2, '0')}:${mm.padStart(2, '0')}:${ss.padStart(2, '0')}.${frac.padEnd(3, '0')}`;
}
/**
 * Every "start --> end" line in exact WebVTT form. The browser drops a cue whose time is written any other way
 * (a comma, one digit, no hours with a short fraction): lines went missing or showed at the wrong moment.
 */
export function fixCueTimes(vtt: string): string {
  return vtt
    .split('\n')
    .map((line) => (line.includes('-->') ? line.replace(/^\s*(\S+)\s*-->\s*(\S+)(.*)$/, (_m, a: string, b: string, rest: string) => `${cueTime(a)} --> ${cueTime(b)}${rest}`) : line))
    .join('\n');
}

/** Converts SRT / ASS / SSA / VTT text to WebVTT. ASS styling is dropped (text only). */
export function toVtt(text: string): string {
  text = text.replace(/^\uFEFF/, '').replace(/\r/g, '');
  if (text.trimStart().startsWith('WEBVTT')) return fixCueTimes(text);
  if (/^\[Script Info\]/im.test(text) || /^Dialogue:/m.test(text)) {
    const format = /^Format:\s*(.*)$/m.exec(text.slice(text.search(/\[Events\]/i)))?.[1]?.split(',').map((s) => s.trim().toLowerCase()) ?? [
      'layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text',
    ];
    const iS = format.indexOf('start');
    const iE = format.indexOf('end');
    const iT = format.indexOf('text');
    const cues: string[] = [];
    for (const line of text.split('\n')) {
      if (!line.startsWith('Dialogue:')) continue;
      const parts = line.slice(9).split(',');
      const rawBody = parts.slice(iT).join(',');
      // Vector drawings (\p1…): shapes for on-screen signs, not words.
      if (/\{[^}]*\\p[1-9]/.test(rawBody)) continue;
      const body = rawBody.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
      if (body) cues.push(`${ts(parts[iS])} --> ${ts(parts[iE])}\n${body}`);
    }
    return 'WEBVTT\n\n' + cues.join('\n\n') + '\n';
  }
  return 'WEBVTT\n\n' + fixCueTimes(text);
}

export function vttBlobUrl(text: string) {
  return URL.createObjectURL(new Blob([toVtt(text)], { type: 'text/vtt' }));
}

export async function loadSubtitle(url: string, headers?: Record<string, string>): Promise<string> {
  return (await loadSubtitleTrack(url, headers)).src;
}

/** A subtitle file as a WebVTT blob URL, with the language its text is in (when that's clear). */
export async function loadSubtitleTrack(url: string, headers?: Record<string, string>): Promise<{ src: string; detected?: string }> {
  const read = async (u: string): Promise<string> => {
    let status = 0;
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 1500 * i));
      const res = await fetch(await playableUrl(u, headers));
      if (res.ok) return res.text();
      status = res.status;
      // Some subtitle hosts refuse the video server's headers (its Referer): once without them.
      if (/^https?:/.test(u) && Object.keys(headers ?? {}).length) {
        const bare = await fetch(await playableUrl(u));
        if (bare.ok) return bare.text();
      }
      if (status !== 429 && status < 500) break;
    }
    throw new Error(`HTTP ${status}`);
  };
  let text = await read(url);
  if (isPlaylist(text)) text = await readSubPlaylist(text, url, read);
  const vtt = toVtt(text);
  if (!/-->/.test(vtt)) throw new Error('not a subtitle file');
  return { src: URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' })), detected: detectLang(vtt) };
}
