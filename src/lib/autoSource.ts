// The best source for an episode: every installed source is asked at the same time, each one's video is opened
// to check that it really plays, and the best quality in the audio you chose wins. Sub and Dub are never mixed.
import type { Media } from './anilist';
import { callIsMetadataOnly, compareStreams, findMapping, firstStreams, fitsWithoutYear, healthOf, inspectStream, isSliced, mappingKey, rankMatches, rankStreams, searchFor, sourceDown, sourceEpisodes, sourceStreams, SURE, usableExtensions, withoutChecks } from './extensions';
import { isDubTitle, qualityNum, splitAudio } from './audio';
import { slowLine, thinLine } from './images';
import { checkLinks } from './savedLinks';
import { findSeasonSlice, fitToPart, holds } from './sourceFinder';
import { fitsLang } from './lang';
import { peekNodes } from './seasons';
import { fresh, noteWhere, whereIs } from './whereis';
import { getState, setState } from '../state';
import type { Audio, ExtEpisode, ExtMeta, ExtSearchItem, ExtStream } from '../types';

export interface FoundSource {
  extId: string;
  itemId: string;
  title: string;
  episodes: ExtEpisode[];
  index: number;
  /** In the audio asked for, checked ones first, best quality first. */
  streams: ExtStream[];
  /** Best checked height (0 = the source doesn't say). */
  quality: number;
  ms: number;
  /** Fast enough to watch without stopping. */
  smooth: boolean;
}
/** The checked order of an episode's streams, so the player starts on the one that was just seen playing. */
const checkedOrder = new Map<string, { at: number; streams: ExtStream[] }>();
const checkedKey = (extId: string, epId: string, audio: Audio) => `${extId}|${epId}|${audio}`;
export function checkedStreams(extId: string, epId: string, audio: Audio): ExtStream[] | null {
  const c = checkedOrder.get(checkedKey(extId, epId, audio));
  return c && Date.now() - c.at < 20 * 60_000 ? c.streams : null;
}
function keepChecked(extId: string, epId: string, audio: Audio, streams: ExtStream[]) {
  checkedOrder.set(checkedKey(extId, epId, audio), { at: Date.now(), streams });
  if (checkedOrder.size > 60) checkedOrder.delete(checkedOrder.keys().next().value!);
}
/** Gets the next episode ready: its links and the mirror that plays best, so it starts right away. */
export async function prepareEpisode(extId: string, ep: ExtEpisode, audio: Audio) {
  const list = await sourceStreams(extId, ep.id, audio);
  const { ok } = splitAudio(list, audio, [ep.title], ep.audio);
  if (!ok.length || checkedStreams(extId, ep.id, audio)) return;
  const r = await rankStreams([...ok].sort(compareStreams(audio)));
  if (r.smooth) keepChecked(extId, ep.id, audio, r.streams);
}
export const dropChecked = (extId: string, epId: string) => (['sub', 'dub'] as Audio[]).forEach((a) => checkedOrder.delete(checkedKey(extId, epId, a)));

export interface SourceSearch {
  best: FoundSource | null;
  /** Dub only: a source that has the episode but doesn't say which audio it is. Only played if you choose it. */
  unlabelled: FoundSource | null;
}

/** Installed video sources, the likely ones first: working, not 18+ (unless the title is), not catalog-only. */
export function videoSources(media: Pick<Media, 'isAdult'> | null): { first: ExtMeta[]; rest: ExtMeta[] } {
  const st = getState();
  const all = usableExtensions(st.installed, st.settings.showAdult, 'anime').filter((e) => !callIsMetadataOnly(e.id));
  // Repositories mark ordinary sites 18+ too when they carry some adult titles (AnimeKai, say): only the ones
  // that are all adult, going by their name, wait until the others have been asked.
  const adultOnly = (e: ExtMeta) => e.nsfw && /hentai|porn|xxx|sex|xvideo|doujin|rule ?34|\bjav|nsfw|18\+|uncensored|erotic/i.test(`${e.name} ${e.id}`);
  const likely = (e: ExtMeta) => fitsLang(e.lang) < 2 && (media?.isAdult || !adultOnly(e)) && healthOf(e.id) !== 'down' && !sourceDown(e.id);
  return { first: all.filter(likely), rest: all.filter((e) => !likely(e)) };
}

/**
 * The entries on a source that could be this title in this audio, best first. For Dub: the "(Dub)" entry, then
 * the plain one (many sites keep both audios there).
 */
export async function candidatesOn(extId: string, media: Media, audio: Audio): Promise<ExtSearchItem[]> {
  const name = media.title.english || media.title.romaji;
  const fitting = (l: ExtSearchItem[]) => rankMatches(l, media, audio).filter((x) => x.fit >= 0.85);
  const { pool } = await searchFor(extId, media, { audio, extra: audio === 'dub' && name ? [`${name} Dub`] : [], good: (l) => {
    const fit = fitting(l).filter((x) => isDubTitle(x.item.title) === (audio === 'dub'));
    if (!fit.length) return fitting(l).length ? 'soon' : undefined;
    return fit[0].fit >= SURE ? 'now' : 'soon';
  } });
  const good = fitting(pool).map((x) => x.item);
  const dubbed = good.find((x) => isDubTitle(x.title));
  const plain = good.find((x) => !isDubTitle(x.title));
  return (audio === 'dub' ? [dubbed, plain] : [plain]).filter((x): x is ExtSearchItem => !!x);
}

/** Measures the best streams and puts those that play smoothly first. Null when none plays. */
async function verify(streams: ExtStream[], audio: Audio): Promise<{ streams: ExtStream[]; quality: number; ms: number; smooth: boolean } | null> {
  const r = await rankStreams([...streams].sort(compareStreams(audio)));
  return r.played ? r : null;
}

/**
 * This episode on one source, checked. `unlabelled` gets a version that doesn't say its audio (Dub only). `wanted`
 * turning false (another source won, or you left) stops it before its next step: testing videos nobody waits for
 * would take the line away from the one that plays.
 */
export async function tryOn(media: Media, ext: ExtMeta, epNumber: number, audio: Audio, unlabelled?: (f: FoundSource) => void, wanted: () => boolean = () => true): Promise<FoundSource | null> {
  const seen = new Set<string>();
  /** `sure`: you picked this entry yourself, so its length isn't held against it. */
  const linksAhead = async (extId: string, itemId: string) => {
    const same = (await sourceEpisodes(extId, itemId, audio).catch(() => [] as ExtEpisode[])).filter((e) => e.number === epNumber && (!e.audio?.length || e.audio.includes(audio)));
    if (same.length === 1) await sourceStreams(extId, same[0].id, audio).catch(() => null);
  };
  const attempt = async (itemId: string, title: string, sure = false): Promise<FoundSource | null> => {
    if (seen.has(itemId) || !wanted()) return null;
    seen.add(itemId);
    // An entry that holds more than this title (both halves of a season) is cut down to it first: its episode 1 may be
    // another part's.
    // While AniList is still telling the seasons, the links are asked for already (kept, so nothing is asked twice).
    if (!peekNodes(media.id).length && !isSliced(itemId)) void linksAhead(ext.id, itemId);
    const cut = await fitToPart(media, ext.id, itemId, audio).catch(() => null);
    if (cut) seen.add((itemId = cut));
    const episodes = await sourceEpisodes(ext.id, itemId, audio).catch(() => [] as ExtEpisode[]);
    if (!sure && !(await holds(media, ext.id, itemId, episodes, audio))) return null;
    // Same name, no year: the number of episodes tells a remake from the original (148 against 62).
    if (!sure && media.episodes && media.status === 'FINISHED' && fitsWithoutYear(media, title)) {
      const n = new Set(episodes.map((e) => Math.floor(e.number))).size;
      if (n > media.episodes * 1.15 + 1 || n < media.episodes * 0.6) return null;
    }
    // Some sources list the sub and the dub of an episode as two entries of one list.
    const same = episodes.map((e, i) => ({ e, i })).filter(({ e }) => e.number === epNumber || Math.floor(e.number) === Math.floor(epNumber));
    const fits = same.filter(({ e }) => !e.audio?.length || e.audio.includes(audio)).sort((a, b) => Number(isDubTitle(b.e.title) === (audio === 'dub')) - Number(isDubTitle(a.e.title) === (audio === 'dub')));
    for (const { e, i } of fits.slice(0, 2)) {
      if (!wanted()) return null;
      const found = (streams: ExtStream[], good: NonNullable<Awaited<ReturnType<typeof verify>>>): FoundSource => ({ extId: ext.id, itemId, title, episodes, index: i, streams, quality: good.quality, ms: good.ms, smooth: good.smooth });
      const seenHere = (streams: ExtStream[]) => {
        // Seen in this audio (an episode filled in by another source says nothing about this one).
        if (!e.via) void noteWhere(media.id, 'anime', ext.id, { [audio]: true });
        keepChecked(ext.id, e.id, audio, streams);
      };
      // The first good server will do when it plays well; the others are spares and may still be on their way.
      const quick = await firstStreams(ext.id, e.id, audio).catch(() => [] as ExtStream[]);
      const sure = splitAudio(quick, audio, [title, e.title], e.audio).ok;
      if (!wanted()) return null;
      if (sure.length) {
        const good = await verify(sure, audio);
        if (good?.smooth && good.quality >= 1080) return seenHere(good.streams), found(good.streams, good);
      }
      const list = await sourceStreams(ext.id, e.id, audio).catch(() => [] as ExtStream[]);
      if (!wanted()) return null;
      const { ok, unknown } = splitAudio(list, audio, [title, e.title], e.audio);
      // No label, but a playlist can list its audio tracks: an English one is the dub.
      if (!ok.length && unknown.length) {
        for (const s of unknown.filter((x) => x.type === 'hls').slice(0, 2)) {
          const p = await inspectStream(s, 4000).catch(() => null);
          if (p?.langs.some((l) => /^en/.test(l))) ok.push({ ...s, audio: p.langs.length > 1 ? 'dual' : 'dub' });
        }
      }
      const use = ok.length ? ok : unlabelled ? unknown : [];
      if (!use.length) continue;
      const good = await verify(use, audio);
      if (!good) continue;
      if (ok.length) return seenHere(good.streams), found(good.streams, good);
      unlabelled?.(found(good.streams, good));
    }
    return null;
  };
  const saved = findMapping(getState().mappings, media.id, ext.id, audio, 'anime');
  const viaSaved = saved ? await attempt(saved.itemId, saved.title, saved.by === 'you') : null;
  if (viaSaved) return viaSaved;
  // Found there on an earlier visit: no search needed.
  const h = (await whereIs(media.id, 'anime'))[ext.id];
  const before = h && !h.none ? ((audio === 'dub' && h.dubItem) || h.itemId) : undefined;
  if (before && h!.nums && fresh(h, false)) {
    const again = await attempt(before, h!.title ?? '');
    if (again) return again;
  }
  // A season the source keeps inside an earlier entry is looked for while a slow search is still going.
  let sliced = () => {};
  let slicing: ReturnType<typeof findSeasonSlice> | undefined;
  const slice = () => (slicing ??= findSeasonSlice(media, [ext]).then((r) => (r && sliced(), r), () => null));
  const early = setTimeout(slice, 1200);
  // Once it has been found there, the search under its own name gets a moment more, not until every name was tried.
  const enough = new Promise<ExtSearchItem[]>((ok) => (sliced = () => setTimeout(() => ok([]), 2500)));
  const cands = await Promise.race([candidatesOn(ext.id, media, audio), enough]).finally(() => clearTimeout(early));
  for (const c of cands) {
    const r = await attempt(c.id, c.title);
    if (r) return r;
  }
  if (cands.length) return null;
  const cut = await slice();
  return cut ? attempt(cut.itemId, cut.hit.title) : null;
}

const PER_SOURCE_MS = 30_000;
/** After the first source that plays: how long a better quality may still come in. */
const BETTER_MS = 1800;

// How each source did before: how long it took and the quality it had. The quick, good ones are asked first, and
// nobody waits for a source that has never had better than what's already found.
const RECORD_KEY = 'lumina.sourceRecord.v1';
interface SourceRecord {
  ms: number;
  quality: number;
  /** Found something, out of the last few tries (0–1). */
  hit: number;
}
let records: Record<string, SourceRecord> = {};
try {
  records = JSON.parse(localStorage.getItem(RECORD_KEY) ?? '{}');
} catch {
  records = {};
}
function noteSource(id: string, audio: Audio, ms: number, f: FoundSource | null) {
  const key = `${id}:${audio}`;
  const r = records[key];
  const mix = (a: number | undefined, b: number) => (a === undefined ? b : a * 0.7 + b * 0.3);
  records[key] = { ms: Math.round(mix(r?.ms, f ? ms : Math.max(ms, 8000))), quality: Math.max(f?.quality ?? 0, (r?.quality ?? 0) * (f ? 0.9 : 1)), hit: mix(r?.hit, f ? 1 : 0) };
  try {
    localStorage.setItem(RECORD_KEY, JSON.stringify(records));
  } catch {
    /* only a hint */
  }
}
const recordOf = (id: string, audio: Audio): SourceRecord | undefined => records[`${id}:${audio}`];
/** Low = likely to have it soon. A source never asked before counts as average. */
const expect = (id: string, audio: Audio) => {
  const r = recordOf(id, audio) ?? recordOf(id, audio === 'dub' ? 'sub' : 'dub');
  // One that usually has it goes before those nobody knows anything about, even when it takes its time.
  return r ? (r.ms / Math.max(0.1, r.hit)) * (r.hit > 0.5 ? 0.1 : 1) : 6000;
};
/** The video sources in the order they will be asked, for getting them ready at start. */
export const likelyFirst = (): ExtMeta[] => {
  const a = getState().settings.audio;
  return videoSources(null).first.sort((x, y) => expect(x.id, a) - expect(y.id, a));
};
/** Asked right away; the others follow a moment later, so the likely ones have the connection to themselves. */
const FIRST_FEW = 4;
const REST_MS = 900;
const limit = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/**
 * Asks every source at once. A 1080p (or better) one is taken as soon as it has been checked; a lower one waits
 * a moment for something better. Less likely sources (18+, recently failing) are only asked if the rest has nothing.
 */
export const findBestSource = (...a: Parameters<typeof askSources>): Promise<SourceSearch> => withoutChecks(() => askSources(...a));
async function askSources(media: Media, epNumber: number, audio: Audio, opt: { skip?: string[]; only?: ExtMeta[]; alive?: () => boolean } = {}): Promise<SourceSearch> {
  const [known] = await Promise.all([whereIs(media.id, 'anime'), limit(checkLinks(media.id, media), 1500)]);
  /** Known to have it: sooner. Known not to: after the others. */
  const odds = (id: string) => (known[id]?.none && fresh(known[id], false) ? 5 : known[id]?.[audio] ? 0.3 : known[id]?.[audio] === false ? 4 : 1);
  let spare: FoundSource | null = null;
  const alive = opt.alive ?? (() => true);
  const wave = (list: ExtMeta[], perSource: number) =>
    new Promise<FoundSource | null>((resolve) => {
      const found: FoundSource[] = [];
      let left = list.length;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let slowTimer: ReturnType<typeof setTimeout> | undefined;
      let stopper = () => {};
      const finish = () => {
        stopper();
        clearTimeout(timer);
        clearTimeout(slowTimer);
        resolve(found.sort((a, b) => Number(b.smooth) - Number(a.smooth) || b.quality - a.quality || a.ms - b.ms)[0] ?? null);
      };
      if (!left) return finish();
      const order = [...list].sort((a, b) => expect(a.id, audio) * odds(a.id) - expect(b.id, audio) * odds(b.id));
      const slow = slowLine();
      const few = slow ? 3 : FIRST_FEW;
      const pending = new Set(order.map((e) => e.id));
      let over = false;
      let begun = 0;
      let restTimer: ReturnType<typeof setTimeout> | undefined;
      const start = (ext: ExtMeta) => {
        const t = performance.now();
        void limit(tryOn(media, ext, epNumber, audio, (f) => (spare ??= f), () => !over && alive()), perSource)
          .catch(() => null)
          .then((r) => {
            left--;
            pending.delete(ext.id);
            // One that was stopped half-way hasn't failed.
            if (r || (!over && alive())) noteSource(ext.id, audio, performance.now() - t, r);
            if (over) return;
            if (!r) more(1); // nothing here: the next one right away
            if (r) {
              found.push(r);
              if (r.quality >= 1080 && r.smooth) return finish();
              // Nobody still looking is known to do better.
              if (r.smooth && [...pending].every((id) => (recordOf(id, audio)?.quality ?? 9999) <= r.quality)) return finish();
              // One that's too slow to watch leaves the others more time.
              if (r.smooth) timer ??= setTimeout(finish, BETTER_MS);
              else slowTimer ??= setTimeout(finish, BETTER_MS * (thinLine() ? 2 : 5)); // a thin line makes them all look slow
            }
            if (!left || !alive()) finish();
          });
      };
      const more = (n: number) => {
        while (n-- > 0 && begun < order.length) start(order[begun++]);
      };
      more(few);
      const rest = () => {
        if (over || begun >= order.length) return;
        more(slow ? 3 : order.length);
        restTimer = setTimeout(rest, REST_MS);
      };
      restTimer = setTimeout(rest, REST_MS);
      const stop = () => {
        over = true;
        clearTimeout(restTimer);
      };
      stopper = stop;
    });
  const all = videoSources(media);
  const keep = (e: ExtMeta) => !opt.skip?.includes(e.id);
  const waves = opt.only ? [opt.only] : [all.first.filter(keep), all.rest.filter(keep)];
  for (const [i, w] of waves.entries()) {
    const best = await wave(w, i ? PER_SOURCE_MS / 2 : PER_SOURCE_MS);
    if (best || !alive()) return { best, unlabelled: spare };
  }
  return { best: null, unlabelled: spare };
}

/** Remembers where a title was found, for this audio. `prefer`: also open it on this source from now on. */
export function linkSource(mediaId: number, f: Pick<FoundSource, 'extId' | 'itemId' | 'title'>, audio: Audio, prefer = true) {
  const s = getState();
  const key = mappingKey(mediaId, f.extId, audio, 'anime');
  const cur = s.mappings[key];
  if (cur?.itemId !== f.itemId && cur?.by !== 'you') setState('mappings', { ...s.mappings, [key]: { extId: f.extId, itemId: f.itemId, title: f.title } });
  if (prefer && s.preferredSource[mediaId] !== f.extId) setState('preferredSource', { ...getState().preferredSource, [mediaId]: f.extId });
}

/** Auto picks the source; Manual keeps the one you chose for this title. */
export const isManualSource = (mediaId: number) => !!getState().manualSource[mediaId];
export function setManualSource(mediaId: number, manual: boolean) {
  const all = { ...getState().manualSource };
  if (manual) all[mediaId] = true;
  else delete all[mediaId];
  setState('manualSource', all);
}

// What Auto last chose, so opening a title again doesn't ask every source again.
const PICK_KEY = 'lumina.autoPick.v1';
const PICK_MS = 48 * 3600_000;
type Pick_ = { at: number; extId: string; quality: number };
const picks = (): Record<string, Pick_> => {
  try {
    return JSON.parse(localStorage.getItem(PICK_KEY) ?? '{}');
  } catch {
    return {};
  }
};
export function lastPick(mediaId: number, audio: Audio): Pick_ | null {
  const p = picks()[`${mediaId}:${audio}`];
  return p && Date.now() - p.at < PICK_MS && getState().installed[p.extId] && !sourceDown(p.extId) ? p : null;
}
export function rememberPick(mediaId: number, audio: Audio, f: Pick<FoundSource, 'extId' | 'quality'>) {
  const all = picks();
  all[`${mediaId}:${audio}`] = { at: Date.now(), extId: f.extId, quality: f.quality };
  for (const k of Object.keys(all)) if (Date.now() - all[k].at > PICK_MS) delete all[k];
  try {
    localStorage.setItem(PICK_KEY, JSON.stringify(all));
  } catch {
    /* only saves a search */
  }
}
export function forgetPick(mediaId: number, audio: Audio) {
  const all = picks();
  delete all[`${mediaId}:${audio}`];
  localStorage.setItem(PICK_KEY, JSON.stringify(all));
}
