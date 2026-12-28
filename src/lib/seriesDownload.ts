// Downloading whole titles: one season, every season, or everything a series has. Titles wait in a queue that
// survives a restart. Video links expire within minutes to hours, so an episode's links are only asked for when
// its turn comes, a few ahead of the download itself.
import type { Audio } from '../types';
import { getState, setState, subscribeState, type MediaKind, type SeriesJob } from '../state';
import { savedMedia } from './anilist';
import { findBestSource, isManualSource, linkSource } from './autoSource';
import { downloadChapter, downloadEpisode, downloadsLoaded, findDownload, getDownloadTasks, isActive, isFailed, isPaused, onDownloadsChanged, onUnmeteredNetwork } from './downloads';
import { findMapping, langRank, mappingKey, sourceChapters, sourceEpisodes, usableExtensions } from './extensions';
import { checkLinks } from './savedLinks';
import { findOnInstalled } from './sourceFinder';
import { completeSeries } from './coverage';
import { formatBytes } from './util';
import { toast } from './toast';

/** Downloads that may be running or waiting at once: two run, the rest have their links ready. */
const AHEAD = 4;
/** The device keeps this much free, whatever is queued. */
const KEEP_FREE = 500_000_000;
const jobKey = (mediaId: number, kind: MediaKind) => `${mediaId}:${kind}`;
const queue = () => getState().downloadQueue;
const save = (q: SeriesJob[]) => setState('downloadQueue', q);
const patch = (key: string, p: Partial<SeriesJob>) => save(queue().map((j) => (j.key === key ? { ...j, ...p } : j)));

export type NewJob = Omit<SeriesJob, 'key' | 'failed' | 'paused' | 'count' | 'note'>;
/** Adds titles to the queue. One that is already there takes the new choices. */
export function queueSeries(list: NewJob[]) {
  const keys = new Set(list.map((j) => jobKey(j.mediaId, j.kind)));
  save([
    ...queue().filter((j) => !keys.has(j.key)),
    ...list.map((j) => ({ ...j, units: j.units && pending(j, j.units), count: j.units && pending(j, j.units).length, key: jobKey(j.mediaId, j.kind), failed: [] })),
  ]);
  keys.forEach(freshStart);
  kick();
}
export const dropSeries = (keys: string[]) => save(queue().filter((j) => !keys.includes(j.key)));
export function pauseSeries(keys: string[] = queue().map((j) => j.key)) {
  if (queue().some((j) => keys.includes(j.key))) save(queue().map((j) => (keys.includes(j.key) && j.paused == null ? { ...j, paused: '' } : j)));
}
export function resumeSeries(keys: string[] = queue().map((j) => j.key)) {
  save(queue().map((j) => (keys.includes(j.key) ? { ...j, paused: undefined, note: undefined } : j)));
  keys.forEach(freshStart);
  kick();
}

/** What isn't saved or on its way yet, in order, each number once (several groups may have the same chapter). */
export function pending<T extends { number: number }>(j: { mediaId: number; kind: MediaKind; after: number }, units: T[]): T[] {
  const seen = new Set<number>();
  return [...units]
    .sort((a, b) => a.number - b.number)
    .filter((u) => {
      if (u.number <= j.after || seen.has(u.number)) return false;
      seen.add(u.number);
      const t = findDownload(j.mediaId, j.kind, u.number);
      // One you paused is yours to continue, unless paused downloads continue by themselves.
      if (isPaused(t) && !getState().settings.dlAutoResume) return false;
      return !t || isFailed(t);
    });
}

const limit = <T,>(p: Promise<T>, ms: number, why: string) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error(why)), ms))]);

/** The source a title opens on, if you (or Lumina) already linked one. */
export function knownSource(mediaId: number, kind: MediaKind, audio?: Audio): { extId: string; itemId: string } | null {
  const s = getState();
  const pref = s.preferredSource[mediaId];
  const ids = [pref, ...usableExtensions(s.installed, s.settings.showAdult, kind).map((e) => e.id)].filter((x, i, all) => x && s.installed[x] && all.indexOf(x) === i);
  for (const extId of ids) {
    const m = findMapping(s.mappings, mediaId, extId, audio, kind);
    if (m) return { extId, itemId: m.itemId };
  }
  return null;
}

async function findSource(j: SeriesJob): Promise<Pick<SeriesJob, 'extId' | 'itemId' | 'units'>> {
  const listOf = (extId: string, itemId: string) => (j.kind === 'manga' ? sourceChapters(extId, itemId) : sourceEpisodes(extId, itemId, j.audio));
  const slim = (l: Awaited<ReturnType<typeof listOf>>) => l.map((u) => ({ id: u.id, number: u.number, title: u.title, ...('audio' in u && u.audio ? { audio: u.audio } : {}) }));
  if (!j.extId) await limit(checkLinks(j.mediaId), 6000, '').catch(() => false);
  const known = j.extId && j.itemId ? { extId: j.extId, itemId: j.itemId } : knownSource(j.mediaId, j.kind, j.audio);
  if (known) {
    if (!j.extId) await completeSeries(await savedMedia(j.mediaId), j.kind, j.audio ?? getState().settings.audio, known).catch(() => {});
    const list = await listOf(known.extId, known.itemId).catch(() => []);
    if (list?.length) return { ...known, units: slim(list) };
    if (j.extId) throw new Error("The source doesn't answer right now");
  }
  const media = await savedMedia(j.mediaId);
  const s = getState();
  if (j.kind === 'anime') {
    const audio = j.audio ?? s.settings.audio;
    const { best } = await findBestSource(media, 1, audio);
    if (!best) throw new Error(`No installed source has ${audio === 'dub' ? 'a Dub' : 'this'}`);
    linkSource(j.mediaId, best, audio, !isManualSource(j.mediaId));
    await completeSeries(media, 'anime', audio, best);
    return { extId: best.extId, itemId: best.itemId, units: slim(await listOf(best.extId, best.itemId).catch(() => best.episodes)) };
  }
  // Manga: sources in the language you read first.
  const rank = (e: { lang: string }) => langRank(e, s.settings.mangaLang, media.countryOfOrigin);
  const sources = usableExtensions(s.installed, s.settings.showAdult, 'manga');
  for (const r of [...new Set(sources.map(rank))].sort((a, b) => a - b)) {
    const hit = await findOnInstalled(media, sources.filter((e) => rank(e) === r), '');
    if (!hit) continue;
    setState('mappings', { ...getState().mappings, [mappingKey(j.mediaId, hit.ext.id, undefined, 'manga')]: { extId: hit.ext.id, itemId: hit.hit.id, title: hit.hit.title } });
    await completeSeries(media, 'manga', 'sub', { extId: hit.ext.id, itemId: hit.hit.id });
    return { extId: hit.ext.id, itemId: hit.hit.id, units: slim(await sourceChapters(hit.ext.id, hit.hit.id)) };
  }
  throw new Error('No installed source has this');
}

/** A title that failed waits until then before it is tried again. */
const waits = new Map<string, number>();
/** Failures in a row, per title. */
const strikes = new Map<string, number>();
const unitTries = new Map<string, number>();
/** Queued or continued by you: earlier failures don't count any more. */
function freshStart(key: string) {
  waits.delete(key);
  strikes.delete(key);
  for (const k of [...unitTries.keys()]) if (k.startsWith(`${key}:`)) unitTries.delete(k);
}

function fail(j: SeriesJob, why: string) {
  const n = (strikes.get(j.key) ?? 0) + 1;
  strikes.set(j.key, n);
  if (n >= 6) {
    patch(j.key, { paused: why });
    toast(`${j.title}: downloading is paused. ${why}`, 'error');
  } else {
    waits.set(j.key, Date.now() + Math.min(5, n) * 20_000);
    patch(j.key, { note: why });
  }
}

let space = { at: 0, free: Infinity };
async function roomLeft(): Promise<boolean> {
  if (Date.now() - space.at > 15_000) space = { at: Date.now(), free: (await window.lumina.dl.space().catch(() => null))?.free ?? Infinity };
  return space.free > KEEP_FREE;
}

let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  try {
    await downloadsLoaded;
    for (;;) {
      if (navigator.onLine === false || (getState().settings.dlWifiOnly && !onUnmeteredNetwork())) return;
      const j = queue().find((x) => x.paused == null && (waits.get(x.key) ?? 0) <= Date.now());
      if (!j || getDownloadTasks().filter(isActive).length >= AHEAD) return;
      if (!(await roomLeft())) {
        const why = `Only ${formatBytes(space.free)} is free on this device.`;
        save(queue().map((x) => (x.paused == null ? { ...x, paused: why } : x)));
        toast(`Queued downloads are paused. ${why}`, 'error');
        return;
      }
      // Still wanted? You may have canceled or changed it while its source answered.
      const now = () => queue().find((x) => x.key === j.key && x.paused == null && x.after === j.after && x.audio === j.audio);
      if (!j.units) {
        try {
          const found = await limit(findSource(j), 90_000, "The source doesn't answer right now");
          if (!now()) continue;
          const units = pending(j, found.units ?? []);
          strikes.delete(j.key);
          patch(j.key, { ...found, units, count: units.length, note: undefined });
        } catch (e: any) {
          if (now()) fail(j, e.message);
        }
        continue;
      }
      const u = j.units[0];
      if (!u) {
        dropSeries([j.key]);
        if (j.failed.length) toast(`${j.title}: ${j.failed.length} could not be downloaded (${j.failed.slice(0, 5).join(', ')}${j.failed.length > 5 ? '…' : ''})`, 'error');
        continue;
      }
      const target = { extId: j.extId!, itemId: j.itemId, mediaId: j.mediaId, title: j.title, cover: j.cover, total: j.total };
      const take = (p: (x: SeriesJob) => Partial<SeriesJob>) => {
        const x = now();
        if (x?.units) patch(j.key, { note: undefined, units: x.units.filter((y) => y.number !== u.number), ...p(x) });
      };
      try {
        await limit(
          j.kind === 'manga' ? downloadChapter(target, u, { auto: true }) : downloadEpisode(target, u, j.audio, j.maxHeight, { auto: true }),
          60_000,
          "The source doesn't answer right now",
        );
        strikes.delete(j.key);
        take(() => ({}));
      } catch (e: any) {
        const k = `${j.key}:${u.number}`;
        const n = (unitTries.get(k) ?? 0) + 1;
        unitTries.set(k, n);
        // Twice, with the others in between, then it's left out.
        if (n >= 2) take((x) => ({ failed: [...x.failed, u.number] }));
        else take((x) => ({ units: [...x.units!.filter((y) => y.number !== u.number), u] }));
        if (now()) fail(j, e.message);
      }
    }
  } finally {
    busy = false;
  }
}
const kick = () => void pump().catch((e) => console.warn('Download queue', e));

export function startSeriesQueue() {
  kick();
  const timer = setInterval(() => queue().length && kick(), 5000);
  const offTasks = onDownloadsChanged(() => queue().length && kick());
  let last = getState().settings.dlWifiOnly;
  const offState = subscribeState(() => {
    const v = getState().settings.dlWifiOnly;
    if (v !== last) (last = v), kick();
  });
  return () => {
    clearInterval(timer);
    offTasks();
    offState();
  };
}
