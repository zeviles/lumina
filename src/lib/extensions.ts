import { useSyncExternalStore } from 'react';
import { cutRank } from './uncut';
import { slowLine, thinLine } from './images';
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
import { knownAbout, learnAbout } from './otherNames';
import { fitOf, fitsWithoutYear, namesOf, searchRounds, titleScore } from './titleMatch';
import { isPlaylist, readSubPlaylist } from './subPlaylist';
import { detectLang } from './subtitles';
import { fitsLang } from './lang';
import { join, mixOf, unmix } from './mix';
import { idbGet, idbSet } from './idb';
import { decodeText } from './textFile';
import { readSubs, type SubFile } from './subCues';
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
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(extLog));
  } catch {
    /* storage full */
  }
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
/** When each last failed. A site that is down is left out of searches, so it has to get another chance by itself. */
const FAILED_KEY = 'lumina.extfailed';
const RETRY_DOWN_MS = 12 * 3600_000;
let failedAt: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(FAILED_KEY) ?? '{}');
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
  if (!ok) failedAt = { ...failedAt, [id]: Date.now() };
  try {
    if (!ok) localStorage.setItem(FAILED_KEY, JSON.stringify(failedAt));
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
  if (o.length >= 3 && o.slice(0, 3).every((x) => !x)) return Date.now() - (failedAt[id] ?? 0) < RETRY_DOWN_MS ? 'down' : 'unstable';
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
  if (method === 'getStreams' || method === 'getPages') {
    const [ext, unit] = unmix(id, args[0] as string);
    [id, args] = [ext, [unit, ...args.slice(1)]];
  }
  // A source's filters come from the extension itself, not its site: at every start they made dead sites count as fine.
  const tracked = !method.startsWith('__') && method !== 'getFilters';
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
  bypass.add(id);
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
  if (plain && !hit && !bypass.has(id)) {
    const p = fromBefore(id, key).then((old) => {
      if (!old) return askPage(id, query, page, filters, key);
      // Known from an earlier search: shown at once, and asked again behind it when it's older.
      if (Date.now() - old.at > 30 * 60_000) setTimeout(() => void askPage(id, query, page, filters, key).catch(() => {}), 1500);
      return { items: old.items, hasNextPage: old.more };
    });
    searchPageCache.set(key, { at: Date.now(), p });
    p.catch(() => searchPageCache.get(key)?.p === p && searchPageCache.delete(key));
    void p.then((r) => !r.items.length && setTimeout(() => searchPageCache.get(key)?.p === p && searchPageCache.delete(key), EMPTY_KEEP_MS), () => {});
    return p;
  }
  return askPage(id, query, page, filters, plain ? key : '');
}
// Plain searches that found something are kept on the device for some days: finding a title again takes no waiting.
const BEFORE_MS = 4 * 24 * 3600_000;
/** Retry was pressed for these: really ask the site. */
const bypass = new Set<string>();
const beforeKey = (id: string, key: string) => `srch:1:${getState().installed[id]?.version ?? ''}:${key}`;
async function fromBefore(id: string, key: string) {
  const v = await idbGet<{ at: number; items: ExtSearchItem[]; more: boolean }>(beforeKey(id, key));
  return v?.items?.length && Date.now() - v.at < BEFORE_MS ? v : null;
}
function askPage(id: string, query: string, page: number, filters: Record<string, unknown>, key: string): Promise<ExtPage> {
  const down = sourceDown(id);
  if (down) return Promise.reject(new Error(`Skipped: this site was down a moment ago (${down}). Retry to check again.`));
  const asked = Date.now();
  const p = withTimeout(callExt(id, 'search', [query, page, filters]), SEARCH_TIMEOUT_MS, 'The search')
    .then(toPage)
    .then((r) => {
      strikes.delete(id);
      if (key && r.items.length) {
        bypass.delete(id);
        void idbSet(beforeKey(id, key), { at: Date.now(), items: r.items.slice(0, 60), more: r.hasNextPage });
      }
      return r;
    })
    .catch((e: Error) => {
      if (navigator.onLine && DOWN_ERROR.test(e.message)) strike(id, e.message, asked);
      throw e;
    });
  if (key && (!searchPageCache.has(key) || bypass.has(id))) {
    searchPageCache.set(key, { at: Date.now(), p });
    p.catch(() => searchPageCache.get(key)?.p === p && searchPageCache.delete(key));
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
const struckAt = new Map<string, number>();
function strike(id: string, why: string, since: number) {
  const hard = /no such host|enotfound|blocking lumina/i.test(why);
  // Several searches run at once. One that was already under way when another failed is the same failure, not a second
  // in a row: a source that took long to wake up after the start was skipped for 10 minutes because of that.
  const together = since < (struckAt.get(id) ?? 0);
  if (!together) struckAt.set(id, Date.now());
  const n = (strikes.get(id) ?? 0) + (together ? 0 : 1);
  strikes.set(id, n);
  if (hard || n >= 2) downUntil.set(id, { until: Date.now() + DOWN_MS, why: why.slice(0, 90) });
}

/**
 * Loads installed extensions in the background right after start, so the first search on each one doesn't wait for it
 * to load (Android APK extensions are converted and started on first use). The ones that will be asked first go first,
 * and on a PC those few open their connection as well: Java's first one takes seconds. No search is made.
 */
export function warmExtensions(first: ExtMeta[] = []) {
  const s = getState();
  const list = [...new Set([...first, ...Object.values(s.installed)])].filter((e) => !isExtOff(s, e.id));
  const phone = window.lumina.platform === 'android'; // there it runs inside the app itself: gently, and later
  const open = new Set(first.filter((e) => e.apk).slice(0, 3).map((e) => e.id));
  let i = 0;
  const next = (): Promise<void> | void => {
    const e = list[i++];
    if (!e) return;
    return callExt(e.id, 'getFilters', [])
      .then(() => (!phone && open.has(e.id) ? void window.lumina.ext.call(e.id, '__connect', [], {}).catch(() => {}) : undefined))
      .catch(() => {})
      .then(next);
  };
  setTimeout(() => {
    for (let k = 0; k < (phone ? 2 : 4); k++) void next();
  }, phone ? 2500 : 600);
}
// Searches are cached for 10 minutes, so the manual finder and a second visit reuse the automatic search.
const searchCache = new Map<string, { at: number; p: Promise<ExtSearchItem[]> }>();
export function searchSource(id: string, query: string): Promise<ExtSearchItem[]> {
  const key = id + '\u0000' + query.trim().toLowerCase();
  const hit = searchCache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.p;
  const p = searchSourcePage(id, query).then((r) => r.items ?? []);
  p.catch(() => searchCache.get(key)?.p === p && searchCache.delete(key));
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
  p.then((v) => persist && keep(key, v), () => memo.get(key)?.p === p && memo.delete(key));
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
/** `again`: many sources load their genres from the site first and only then list them, so they are asked twice. */
export const sourceFilters = (id: string, again = false) => {
  const key = `flt:${id}:`;
  if (again) memo.delete(key);
  return shared(key, 60 * MIN, () => callExt<ExtFilter[]>(id, 'getFilters', [])).then(
    (f) => (Array.isArray(f) ? f : []),
    () => [] as ExtFilter[],
  );
};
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
/** The episodes of this entry alone. For lists people see, sourceEpisodes adds what other sources fill in. */
export const ownEpisodes = (id: string, itemId: string, audio?: Audio): Promise<ExtEpisode[]> => {
  const a = audio ?? getState().settings.audio;
  return units(itemId, (plain) => shared(cacheKeys.episodes(id, plain, a), 5 * MIN, () => callExt<ExtEpisode[]>(id, 'getEpisodes', [plain], a), true));
};
export const ownChapters = (id: string, itemId: string): Promise<ExtChapter[]> =>
  units(itemId, (plain) => shared(cacheKeys.chapters(id, plain), 5 * MIN, () => callExt<ExtChapter[]>(id, 'getChapters', [plain]), true));
/** A source that fills in gets this long, so a slow one doesn't hold up the list. */
const FILL_MS = 12_000;
async function filled<T extends { id: string; number: number; audio?: Audio[]; via?: string }>(kind: 'anime' | 'manga', id: string, itemId: string, audio: Audio | undefined, load: (id: string, itemId: string) => Promise<T[]>): Promise<T[]> {
  const s = getState();
  const mix = mixOf(kind, id, itemId, audio);
  const from = (mix?.from ?? []).filter((x) => s.installed[x.extId] && !isExtOff(s, x.extId) && !s.manualSource[mix!.mediaId]);
  if (!from.length) return load(id, itemId);
  const [own, ...others] = await Promise.all([
    load(id, itemId).then((list) => ({ list: list ?? [], error: null as unknown }), (error) => ({ list: [] as T[], error })),
    ...from.map(async (x) => ({ extId: x.extId, list: await withTimeout(load(x.extId, x.itemId), FILL_MS, 'The list').catch(() => [] as T[]) })),
  ]);
  const list = join(own.list, others, mix!.total, kind, audio);
  // The source itself is down, but the others have episodes: better those than an error.
  if (!list.length && own.error) throw own.error;
  return list;
}
export const sourceEpisodes = (id: string, itemId: string, audio?: Audio): Promise<ExtEpisode[]> => {
  const a = audio ?? getState().settings.audio;
  return filled('anime', id, itemId, a, (e, i) => ownEpisodes(e, i, a));
};
export const sourceChapters = (id: string, itemId: string): Promise<ExtChapter[]> => filled('manga', id, itemId, undefined, ownChapters);
// Page lists are cached so the next chapter can be fetched while you read the current one, and kept on the device for some
// hours: opening a chapter again starts at once. Links that ran out by then are asked for again (`renew` in Reader.tsx).
const pageCache = new Map<string, { at: number; p: Promise<ExtPageImage[]> }>();
const PAGES_MEM_MS = 15 * 60_000;
const PAGES_KEEP_MS = 8 * 3600_000;
/** Which start of Lumina this is. An APK extension's pages come through its helper, which has to know the chapter first. */
const RUN = Date.now();
const throughHelper = (list: ExtPageImage[]) => list.some((p) => /^http:\/\/127\.0\.0\.1:\d+\/img\//.test(p.url));
const pagesKey = (id: string, chapterId: string) => `pages:1:${id}\u0000${chapterId}`;
export function sourcePages(id: string, chapterId: string): Promise<ExtPageImage[]> {
  [id, chapterId] = unmix(id, chapterId);
  const key = `${id}\u0000${chapterId}`;
  const hit = pageCache.get(key);
  if (hit && Date.now() - hit.at < PAGES_MEM_MS) return hit.p;
  const ask = async () => {
    const list = await callExt<ExtPageImage[]>(id, 'getPages', [chapterId]);
    if (list?.length) void idbSet(pagesKey(id, chapterId), { at: Date.now(), list, run: RUN });
    return list;
  };
  const p = idbGet<{ at: number; list: ExtPageImage[]; run?: number }>(pagesKey(id, chapterId)).then((old) => {
    if (!old?.list?.length || Date.now() - old.at >= PAGES_KEEP_MS) return ask();
    // From before a restart: pages kept on disk show at once, the others as soon as the helper has the list again.
    if (old.run !== RUN && throughHelper(old.list)) void ask().catch(() => {});
    return old.list;
  });
  pageCache.set(key, { at: Date.now(), p });
  p.catch(() => pageCache.delete(key));
  if (pageCache.size > 40) pageCache.delete(pageCache.keys().next().value!);
  return p;
}

/** A chapter's page links stopped working: ask for new ones next time. */
export function forgetPages(id: string, chapterId: string) {
  [id, chapterId] = unmix(id, chapterId);
  pageCache.delete(`${id}\u0000${chapterId}`);
  return idbSet(pagesKey(id, chapterId), { at: 0, list: [] });
}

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
  [id, episodeId] = unmix(id, episodeId);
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
  [id, episodeId] = unmix(id, episodeId);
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

/**
 * Enough to start with: the first server that has your audio in full quality, without waiting for the slower ones (an
 * app extension's servers answer over several seconds). They follow in sourceStreams, which this starts as well. Where
 * there is no such server it is the whole list.
 */
export async function firstStreams(id: string, episodeId: string, audio: Audio): Promise<ExtStream[]> {
  const all = sourceStreams(id, episodeId, audio);
  const [ext, ep] = unmix(id, episodeId);
  const here = await Promise.race([all.then(() => true, () => true), new Promise<boolean>((r) => setTimeout(r, 60, false))]);
  if (here || !getState().installed[ext]?.apk) return all;
  return new Promise((ok, no) => {
    all.then(ok, no);
    window.lumina.ext.call(ext, 'getStreams', [ep], { audio, first: true }).then(
      (l) => playableStreams((l ?? []) as ExtStream[]).then((x) => x.length && ok(labelStreams(x))),
      () => {},
    ).catch(() => {});
  });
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

/**
 * Sites with nothing but adult titles, going by their name. (Repositories mark ordinary sites 18+ too when they carry
 * some: AnimeKai, say.) For an ordinary title they are never picked by themselves: what they list under its name is
 * something else, and one that answered first used to win.
 */
export const adultOnly = (e: Pick<ExtMeta, 'nsfw' | 'name' | 'id'>) =>
  !!e.nsfw && /hentai|porn|xxx|sex|xvideo|doujin|rule ?34|\bjav|nsfw|18\+|uncensored|erotic|8 ?muses|\badult/i.test(`${e.name} ${e.id}`);

/** URL the player / reader can load: goes through the local proxy, which adds headers and CORS. */
const headerKeys = new Map<string, Promise<string>>();
/** What the picture and stream proxy calls a set of request headers. One round trip per distinct set, not per page. */
export function headerKey(headers?: Record<string, string>): Promise<string> {
  const hk = JSON.stringify(headers ?? {});
  let kp = headerKeys.get(hk);
  if (!kp) {
    kp = window.lumina.net.register(headers ?? {});
    headerKeys.set(hk, kp);
    kp.catch(() => headerKeys.delete(hk));
  }
  return kp;
}
export async function playableUrl(url: string, headers?: Record<string, string>) {
  if (!/^https?:\/\//.test(url)) return url;
  const key = await headerKey(headers);
  return `${window.lumina.proxyBase}?k=${key}&u=${encodeURIComponent(url)}`;
}

/** A manga page: shown while it arrives, and kept for turning back (electron/pictures.ts, Pictures.java). */
export async function pageUrl(url: string, headers?: Record<string, string>) {
  const u = await playableUrl(url, headers);
  return u === url ? u : `${u}&pic=page`;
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
  const sample = thinLine() ? SAMPLE_SLOW : SAMPLE;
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
const measuring = new Map<string, { p: Promise<Measured>; by?: AbortSignal }>();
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
  const under = measuring.get(key);
  // Whoever started it may stop it (an episode opens): that says nothing about the mirror, so it's measured for us then.
  if (under)
    return under.p.catch((e) => {
      if (!under.by?.aborted || given?.aborted) throw e;
      if (measuring.get(key) === under) measuring.delete(key);
      return measureOnce(s, timeoutMs, given);
    });
  const p = measureStream(s, timeoutMs, given);
  const mine = { p, by: given };
  measuring.set(key, mine);
  {
    p.then(
      (m) => measured.set(key, { at: Date.now(), m }),
      // Offline isn't the mirror's fault, nor is running out of time next to a video that takes the whole line: not
      // remembered as dead.
      (e) => navigator.onLine !== false && !given?.aborted && !(watching && e?.name === 'AbortError') && measured.set(key, { at: Date.now(), m: null }),
    ).finally(() => measuring.get(key) === mine && measuring.delete(key));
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
export async function rankStreams(sorted: ExtStream[], budgetMs = slowLine() ? 12_000 : 6000): Promise<Ranked> {
  const q = (s: ExtStream, m?: Measured | null) => qualityNum(s.quality) || m?.height || 0;
  const got = new Map<ExtStream, Measured | null>();
  // Side by side they share the line: on a thin one four at once all look too slow, and the lowest quality won.
  const GROUP = thinLine() ? 2 : 4;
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
  const cut = (s: ExtStream) => (q(s, m(s)) >= 720 && cutRank(s) === 2 ? 1 : 0);
  smooth.sort((a, b) => cut(b) - cut(a) || q(b, m(b)) - q(a, m(a)) || cutRank(b) - cutRank(a) || tier(b) - tier(a));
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
  // The uncensored version first, as long as its picture is good enough or says nothing about it.
  // The Blu-ray one only among equals.
  const cut = (s: ExtStream) => ((qualityNum(s.quality) >= 720 || !qualityNum(s.quality)) && cutRank(s) === 2 ? 1 : 0);
  return cut(b) - cut(a) || qualityNum(b.quality) - qualityNum(a.quality) || cutRank(b) - cutRank(a);
};
export const sortStreams = (streams: ExtStream[], audio: Audio): ExtStream[] => [...streams].sort(compareStreams(audio));

/**
 * Which title on a source an anime is linked to, for the Sub / Dub switch. Many sites list the dub as its own
 * title ("… (Dub)"), so dub has its own link (key "<mediaId>:<extId>:dub"); a link that already is the dub, or a
 * site that serves both audios from one title, is shared. Manga have one link.
 */
export function mappingKey(mediaId: number | string, extId: string, audio: Audio = getState().settings.audio, kind: 'anime' | 'manga' = 'anime') {
  return kind === 'anime' && audio === 'dub' ? `${mediaId}:${extId}:dub` : `${mediaId}:${extId}`;
}
export function findMapping(
  mappings: Record<string, { extId: string; itemId: string; title: string; by?: 'you' }>,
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

/**
 * How well a manga source fits the language switch (lower is better).
 * Your language: its sources, then multi-language ones, then English. Original: sources in the title's own language first.
 */
export function langRank(e: Pick<ExtMeta, 'lang'>, mode: 'original' | 'english', country?: string | null): number {
  const l = (e.lang || '').toLowerCase();
  const multi = l === 'all' || l === 'multi' || l === '';
  if (mode === 'english') return fitsLang(l);
  const own = country === 'KR' ? ['ko'] : country === 'CN' || country === 'TW' ? ['zh', 'zh-hans', 'zh-hant', 'zh-tw', 'zh-cn'] : ['ja'];
  return own.includes(l) ? 0 : multi ? 1 : l === 'en' ? 3 : 2;
}

/** Every result scored against the show (0..1+), best first. How titles are compared: titleMatch.ts. */
export function rankMatches(results: ExtSearchItem[], media: Media, audio?: Audio): { item: ExtSearchItem; score: number; fit: number }[] {
  const { names, rivals } = knownAbout(media);
  const exact = new Set(namesOf(names).map((t) => t.trim().toLowerCase()));
  const year = media.seasonYear ?? undefined;
  const out: { item: ExtSearchItem; score: number; fit: number }[] = [];
  for (const r of results) {
    let s = fitOf(names, r.title, rivals, r.year);
    if (s <= 0) continue;
    // Prefer the version matching the audio setting (sub by default) when a site lists sub and dub separately.
    const rightAudio = isDub(r.title) === (audio === 'dub');
    if (rightAudio) s += 0.02;
    // Same year as AniList: a small nudge between remakes / same-name shows.
    if (year && r.year) s += r.year === year ? 0.03 : -0.03;
    // `fit` says how sure the match is; the order puts the entry in your audio first among equally good ones, and the
    // one written exactly alike before that ("Working!!" and "Working!!!" are two seasons).
    out.push({ item: r, score: s + (rightAudio && audio && media.type !== 'MANGA' ? 0.06 : 0) + (exact.has(r.title.trim().toLowerCase()) ? 0.015 : 0), fit: s });
  }
  return out.sort((x, y) => y.score - x.score);
}

export { fitsWithoutYear, titleScore };

/** A match close enough that waiting for the same search under other names can't improve on it. */
export const SURE = 0.97;
/**
 * Asks a source under several names and hands over each round of results as it arrives. Stops as soon as `good` says
 * the results will do. Two names at first, the next when one is answered or after STEP_MS: sites that limit requests
 * answer a burst of six with nothing at all, and one name that is answered slowly (or never) mustn't hold up the rest.
 */
const STEP_MS = 600;
/** Once something was answered and every name was asked, the last ones get this long. */
const LAST_MS = 4000;
export function gatherSearch(id: string, queries: string[], good: (pool: ExtSearchItem[]) => 'now' | 'soon' | undefined, soonMs = 900): Promise<{ pool: ExtSearchItem[]; error: string; pending: string[]; answered: boolean }> {
  return new Promise((resolve) => {
    const pool = new Map<string, ExtSearchItem>();
    const open = new Set<string>();
    let left = queries.length;
    let error = '';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let step: ReturnType<typeof setTimeout> | undefined;
    let last: ReturnType<typeof setTimeout> | undefined;
    let answered = false;
    let next = 0;
    const done = () => {
      next = queries.length;
      clearTimeout(timer);
      clearTimeout(step);
      clearTimeout(last);
      resolve({ pool: [...pool.values()], error, pending: [...open], answered });
    };
    if (!left) return done();
    const ask = () => {
      clearTimeout(step);
      const q = queries[next++];
      if (q === undefined) return;
      if (next < queries.length) step = setTimeout(ask, STEP_MS);
      else if (answered) last = setTimeout(done, LAST_MS);
      open.add(q);
      void searchSource(id, q)
        .then(
          (r) => {
            answered = true;
            r.forEach((x) => pool.set(x.id, x));
            if (next >= queries.length) last ??= setTimeout(done, LAST_MS);
          },
          (e) => (error = String(e?.message ?? e)),
        )
        .then(() => {
          open.delete(q);
          const verdict = good([...pool.values()]);
          if (--left <= 0 || verdict === 'now') done();
          else if (verdict === 'soon') timer ??= setTimeout(done, soonMs);
          else ask();
        });
    };
    ask();
    ask();
  });
}

/** Best result for this show, or undefined if nothing is close enough to pick without asking. */
export function autoMatch(results: ExtSearchItem[], media: Media, audio?: Audio): ExtSearchItem | undefined {
  return rankMatches(results, media, audio).find((x) => x.fit >= 0.85)?.item;
}

/** Names to offer for searching a source by hand. */
export const searchQueries = (media: Media): string[] => searchRounds(media, knownAbout(media).names.synonyms ?? []).flat().slice(0, 10);

/** How long a search waits for the other catalogues' names. */
const NAMES_MS = 3000;
/**
 * Looks for a show on one source. First under its own names; if nothing sure comes back, under the names other
 * catalogues and sites use and under shorter pieces of the name (titleMatch.ts). Everything found is in the pool.
 */
export async function searchFor(id: string, media: Media, opts: { audio?: Audio; first?: number; second?: number; extra?: string[]; good?: (pool: ExtSearchItem[]) => 'now' | 'soon' | undefined } = {}): Promise<{ pool: ExtSearchItem[]; error: string }> {
  const good =
    opts.good ??
    ((l: ExtSearchItem[]) => {
      const best = rankMatches(l, media, opts.audio)[0];
      return best?.fit >= SURE ? 'now' : best?.fit >= 0.85 ? 'soon' : undefined;
    });
  const [first] = searchRounds(media);
  // Slow going: the other names are fetched meanwhile, so the second round needn't wait for them.
  let learning: Promise<string[]> | undefined;
  const learn = () => (learning ??= learnAbout(media));
  const early = setTimeout(learn, 1000);
  const one = await gatherSearch(id, [...first.slice(0, opts.first ?? 6), ...(opts.extra ?? [])], good);
  clearTimeout(early);
  if (good(one.pool) || opts.second === 0 || sourceDown(id)) return one;
  // It refused every name (not set up, needs a login): other names won't change that. Only slow is worth another try.
  if (!one.answered && one.error && !one.pending.length && !/too long|timed out/i.test(one.error)) return one;
  const names = await Promise.race([learn(), new Promise<string[]>((r) => setTimeout(r, NAMES_MS, []))]);
  // With the other names known, what is already here may do.
  if (good(one.pool)) return one;
  const asked = new Set(first.map((q) => q.toLowerCase()));
  const more = searchRounds(media, names)[1].filter((q) => !asked.has(q.toLowerCase()));
  // Names the first round stopped waiting for come along: their answer may be the one that's right.
  const two = await gatherSearch(id, [...one.pending, ...more.slice(0, opts.second ?? 7)], (l) => good([...one.pool, ...l]));
  return { pool: [...new Map([...one.pool, ...two.pool].map((x) => [x.id, x])).values()], error: one.error || two.error };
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
/** A subtitle file, with the language its text is in (when that's clear). */
export async function loadSubtitleTrack(url: string, headers?: Record<string, string>): Promise<SubFile & { detected?: string }> {
  const read = async (u: string): Promise<string> => {
    let status = 0;
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 1500 * i));
      const res = await fetch(await playableUrl(u, headers));
      if (res.ok) return decodeText(await res.arrayBuffer(), res.headers.get('content-type'));
      status = res.status;
      // Some subtitle hosts refuse the video server's headers (its Referer): once without them.
      if (/^https?:/.test(u) && Object.keys(headers ?? {}).length) {
        const bare = await fetch(await playableUrl(u));
        if (bare.ok) return decodeText(await bare.arrayBuffer(), bare.headers.get('content-type'));
      }
      if (status !== 429 && status < 500) break;
    }
    throw new Error(`HTTP ${status}`);
  };
  let text = await read(url);
  if (isPlaylist(text)) text = await readSubPlaylist(text, url, read);
  const file = await readSubs(text);
  if (!file.cues.length && !file.ass) throw new Error('not a subtitle file');
  return { ...file, detected: detectLang(file.cues.filter((c) => !c.sign).map((c) => c.text).join('\n')) };
}
