// Is the whole series here? What AniList lists is compared with what each source has. In Auto, episodes and chapters the
// linked source lacks are filled in from your other sources, then from extensions in your repositories (mix.ts), and
// what nobody has is named. Also: is there a Sub and a Dub at all, and another source for a chapter that stopped working.
import { savedMedia, type Media } from './anilist';
import { isDubTitle, splitAudio } from './audio';
import { isManualSource, videoSources } from './autoSource';
import { adultOnly, findMapping, langRank, ownChapters, ownEpisodes, rankMatches, searchFor, sourceDown, sourcePages, sourceStreams, usableExtensions, withoutChecks } from './extensions';
import { slowLine } from './images';
import { setMix } from './mix';
import { addTrial, askRepos, bestEntry, dropTrial, findInRepos, findSeasonSlice, firstHit, keepTrial, matchOn, unitsHeld } from './sourceFinder';
import { countIn, fresh, type Held, type Kind, lacking, lastSolid, minus, noteWhere, type Stretch, stretches, whereIs } from './whereis';
import { getState, setState } from '../state';
import { toast } from './toast';
import type { Audio, ExtChapter, ExtMeta, ExtPageImage } from '../types';

export interface Holder {
  ext: ExtMeta;
  held: Held;
  installed: boolean;
}
export interface Report {
  kind: Kind;
  audio: Audio;
  /** How many there should be by now; 0 = nobody knows. */
  expected: number;
  /** AniList has no number: taken from the source that is furthest. */
  guessed: boolean;
  /** What the linked source has itself. */
  own: Stretch[];
  /** Filled in by others, in Auto. */
  filled: { ext: ExtMeta; nums: Stretch[] }[];
  missing: Stretch[];
  holders: Holder[];
  /** Sources that were asked, and those that gave no answer. */
  asked: number;
  silent: string[];
  /** Is there a Sub, a Dub? undefined = not known. */
  has: { sub?: boolean; dub?: boolean };
  /** Not there on the sources that say what they have; others don't say. */
  unsure: Partial<Record<Audio, boolean>>;
  busy: '' | 'sources' | 'audio' | 'repos';
  repos?: { done: number; of: number };
}

const within = <T,>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error('took too long')), ms))]);
async function each<T>(list: T[], atOnce: number, run: (x: T) => Promise<void>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, list.length) }, async () => {
    while (i < list.length) await run(list[i++]).catch(() => {});
  }));
}
const running = (m: Media) => m.status !== 'FINISHED' && m.status !== 'CANCELLED';

/** Your sources for this title: in your language (or the original's), if there are any. */
export function sourcesFor(media: Media, kind: Kind): ExtMeta[] {
  const s = getState();
  if (kind === 'anime') {
    const { first, rest } = videoSources(media);
    return first.length ? first : rest;
  }
  const all = usableExtensions(s.installed, s.settings.showAdult, 'manga').filter((e) => !sourceDown(e.id) && (media.isAdult || !adultOnly(e)));
  const rank = (e: ExtMeta) => langRank(e, s.settings.mangaLang, media.countryOfOrigin);
  const good = all.filter((e) => rank(e) < 2);
  return (good.length ? good : all).sort((a, b) => rank(a) - rank(b));
}

/** Looks a title up on one source and notes what is there. False: it gave no answer. */
async function ask(media: Media, kind: Kind, ext: ExtMeta): Promise<boolean> {
  const maps = getState().mappings;
  let item = findMapping(maps, media.id, ext.id, 'sub', kind) as { itemId: string; title: string } | undefined;
  let dub = kind === 'anime' ? (findMapping(maps, media.id, ext.id, 'dub', kind) as typeof item) : undefined;
  if (dub?.itemId === item?.itemId) dub = undefined;
  if (!item) {
    const { pool, error } = await searchFor(ext.id, media, { audio: 'sub' });
    if (!pool.length && error) return false;
    const best = await bestEntry(ext.id, pool, media, 'sub');
    if (best) item = { itemId: best.id, title: best.title };
    if (kind === 'anime') {
      const d = rankMatches(pool, media, 'dub').find((x) => x.fit >= 0.85 && isDubTitle(x.item.title))?.item;
      if (d && d.id !== item?.itemId) dub ??= { itemId: d.id, title: d.title };
    }
    if (!item && !dub && kind === 'anime') {
      const cut = await findSeasonSlice(media, [ext]).catch(() => null);
      if (cut) item = { itemId: cut.itemId, title: cut.hit.title };
    }
  }
  if (item && isDubTitle(item.title)) [item, dub] = [undefined, item];
  if (!item && !dub) {
    await noteWhere(media.id, kind, ext.id, { none: true });
    return true;
  }
  const main = item ? await unitsHeld(ext.id, item.itemId, item.title, kind) : null;
  const extra = dub ? await unitsHeld(ext.id, dub.itemId, dub.title, kind) : null;
  if (!main && !extra) await noteWhere(media.id, kind, ext.id, { none: true });
  else
    await noteWhere(media.id, kind, ext.id, {
      ...(main ?? extra),
      at: Date.now(),
      ...(extra && { dub: true, dubItem: extra.itemId, dubNums: extra.nums }),
      // A site with an entry of its own for the Dub keeps the Sub in the other one.
      ...(extra && { sub: !!main }),
    });
  return true;
}

/** Does this entry play in this audio? Asks for one episode's streams. undefined: it doesn't say, or gave no answer. */
async function hears(mediaId: number, extId: string, held: Partial<Held>, audio: Audio, number?: number): Promise<boolean | undefined> {
  if (held[audio] !== undefined) return held[audio];
  const itemId = (audio === 'dub' && held.dubItem) || held.itemId;
  if (!itemId) return undefined;
  try {
    const eps = await within(ownEpisodes(extId, itemId, audio), 15_000);
    const ep = eps.find((e) => e.number === number) ?? eps.find((e) => e.number === 1) ?? eps[0];
    if (!ep) return undefined;
    const list = await within(sourceStreams(extId, ep.id, audio), 20_000);
    if (!list.length) return undefined;
    const { ok, unknown } = splitAudio(list, audio, [held.title, ep.title], ep.audio);
    const says = ok.length ? true : unknown.length ? undefined : false;
    if (says !== undefined) void noteWhere(mediaId, 'anime', extId, { [audio]: says });
    held[audio] = says;
    return says;
  } catch {
    return undefined;
  }
}

/** What a source has in this audio, as far as it is known. */
const holds = (h: Partial<Held>, kind: Kind, audio: Audio): Stretch[] =>
  kind === 'manga' ? (h.nums ?? []) : h[audio] === false ? [] : audio === 'dub' ? (h.dubNums ?? h.nums ?? []) : (h.nums ?? []);

const REPO_KEY = 'lumina.repoAsk.v1';
const REPO_MS = 24 * 3600_000;
/** Repositories are gone through by themselves once a day per title: it means trying out extensions. */
function repoDue(key: string, note = false): boolean {
  let all: Record<string, number> = {};
  try {
    all = JSON.parse(localStorage.getItem(REPO_KEY) ?? '{}');
  } catch {
    /* starts over */
  }
  const due = !(Date.now() - (all[key] ?? 0) < REPO_MS);
  if (note) {
    for (const k of Object.keys(all)) if (Date.now() - all[k] > REPO_MS) delete all[k];
    all[key] = Date.now();
    try {
      localStorage.setItem(REPO_KEY, JSON.stringify(all));
    } catch {
      /* storage full: asked again sooner */
    }
  }
  return due;
}
/** Extensions Auto may add for one title. */
const MAX_NEW = 3;
/** Extensions tried before stopping: by themselves (a day later it goes on with the rest), and when you ask. */
const REPO_TRIES = 40;
const REPO_TRIES_ASKED = 400;

export interface SurveyOptions {
  alive: () => boolean;
  /** What the title is linked to. */
  base: { extId: string; itemId: string };
  audio: Audio;
  /** Repositories: by themselves when something is missing, now (you asked: more of them), or not at all. */
  repos: 'auto' | 'now' | 'no';
  onReport?: (r: Report) => void;
}
export const survey = (media: Media, kind: Kind, o: SurveyOptions): Promise<Report | null> => withoutChecks(() => look(media, kind, o));

async function look(media: Media, kind: Kind, o: SurveyOptions): Promise<Report | null> {
  const { base, audio, alive } = o;
  const auto = !isManualSource(media.id);
  const sources = sourcesFor(media, kind);
  const known = await whereIs(media.id, kind);
  const r: Report = { kind, audio, expected: 0, guessed: false, own: [], filled: [], missing: [], holders: [], asked: sources.length, silent: [], has: {}, unsure: {}, busy: 'sources' };
  const say = () => alive() && o.onReport?.({ ...r });
  const count = () => {
    const s = getState();
    r.holders = sources.filter((e) => known[e.id]?.nums?.length).map((ext) => ({ ext, held: known[ext.id], installed: !!s.installed[ext.id] }));
    const furthest = Math.max(0, lastSolid(r.own), ...r.holders.map((h) => lastSolid(holds(h.held, kind, audio))));
    const listed = kind === 'manga' ? (running(media) ? 0 : (media.chapters ?? 0)) : media.nextAiringEpisode ? media.nextAiringEpisode.episode - 1 : media.status === 'RELEASING' ? 0 : (media.episodes ?? 0);
    r.guessed = !listed;
    r.expected = listed || (kind === 'anime' && media.episodes ? Math.min(media.episodes, furthest) : furthest);
    r.missing = lacking(r.own, r.expected);
  };

  const own = async () => {
    if (kind === 'manga') return stretches((await ownChapters(base.extId, base.itemId)).map((c) => c.number), kind);
    const eps = await ownEpisodes(base.extId, base.itemId, audio);
    return stretches(eps.filter((e) => !e.audio?.length || e.audio.includes(audio)).map((e) => e.number), kind);
  };
  r.own = await own().catch(() => []);
  if (!alive()) return null;
  count();
  say();

  // ── Your sources ──
  const slow = slowLine();
  const old = running(media);
  await each(sources.filter((e) => !(fresh(known[e.id], old) && (known[e.id].none || known[e.id].nums))), slow ? 2 : 6, async (ext) => {
    if (!alive()) return;
    const ok = await within(ask(media, kind, ext), 20_000).catch(() => false);
    if (!ok) r.silent.push(ext.name);
    count();
    say();
  });
  if (!alive()) return null;
  count();

  // Something is missing, and some gave no answer: those once more, one by one. One of them may have it.
  if (r.missing.length && r.silent.length) {
    const again = sources.filter((e) => r.silent.includes(e.name) && !sourceDown(e.id));
    await each(again, slow ? 1 : 3, async (ext) => {
      if (!alive() || !(await within(ask(media, kind, ext), 30_000).catch(() => false))) return;
      r.silent = r.silent.filter((n) => n !== ext.name);
      count();
      say();
    });
    if (!alive()) return null;
    count();
  }

  // ── Filling in ──
  const missing = r.missing;
  let left = missing;
  const from: { extId: string; itemId: string }[] = [];
  const gainOf = (h: Partial<Held>) => {
    const have = holds(h, kind, audio);
    // Numbered on from another season: which is which can't be told here.
    return !have.length || have[0][0] > r.expected ? [] : minus(left, minus(left, have));
  };
  const take = (ext: ExtMeta, h: Partial<Held>, gain: Stretch[]) => {
    from.push({ extId: ext.id, itemId: ((kind === 'anime' && audio === 'dub' && h.dubItem) || h.itemId)! });
    if (countIn(gain)) r.filled = [...r.filled, { ext, nums: gain }];
    left = minus(left, gain);
    r.missing = left;
  };
  if (auto && missing.length) {
    const rest = r.holders.filter((h) => h.ext.id !== base.extId);
    while (left.length && rest.length && alive()) {
      rest.sort((a, b) => countIn(gainOf(b.held)) - countIn(gainOf(a.held)));
      const h = rest.shift()!;
      const gain = gainOf(h.held);
      if (!gain.length) break;
      if (kind === 'anime' && (await hears(media.id, h.ext.id, h.held, audio, gain[0][0])) !== true) continue;
      take(h.ext, h.held, gain);
      say();
    }
    // Spares, for when one of them stops working.
    for (const h of rest.slice(0, 8)) {
      if (from.length >= 6) break;
      if (minus(missing, minus(missing, holds(h.held, kind, audio))).length && (kind === 'manga' || h.held[audio])) take(h.ext, h.held, []);
    }
  }
  if (!alive()) return null;
  const save = () => auto && setMix(kind, base.extId, base.itemId, kind === 'anime' ? audio : undefined, media.id, r.guessed ? 0 : r.expected, from);
  save();

  // ── Sub and Dub ──
  if (kind === 'anime' && media.status !== 'NOT_YET_RELEASED') {
    r.busy = 'audio';
    say();
    for (const a of ['sub', 'dub'] as Audio[]) {
      const seen = () => r.holders.some((h) => h.held[a]);
      // Said as soon as one of them has answered: another may want a captcha first, or never answer.
      const tell = () => {
        const no = r.holders.filter((h) => h.held[a] === false).length;
        r.has[a] = seen() ? true : no ? false : undefined;
        r.unsure[a] = no < r.holders.length;
        say();
      };
      tell();
      if (!seen()) {
        await each(r.holders.filter((h) => h.held[a] === undefined), slow ? 1 : 3, async (h) => {
          if (!alive() || seen()) return;
          await hears(media.id, h.ext.id, h.held, a);
          if (alive()) tell();
        });
      }
      if (!alive()) return null;
    }
  }

  // ── Your repositories ──
  const key = `${kind}:${media.id}:${kind === 'anime' ? audio : ''}`;
  if (left.length && (o.repos === 'now' || (o.repos === 'auto' && auto && repoDue(key)))) {
    r.busy = 'repos';
    const got: Holder[] = [];
    // Until what has been found holds everything that's missing. For an anime a few of them: one may turn out to have
    // the other audio only.
    const enough = () => got.length >= (kind === 'anime' ? 3 : 1) && !got.reduce((l, h) => minus(l, gainOf(h.held)), left).length;
    await askRepos(media, kind, () => alive() && !enough(), o.repos === 'now' ? REPO_TRIES_ASKED : slow || window.lumina.platform === 'android' ? 12 : REPO_TRIES, (ext, held) => {
      got.push({ ext, held: { at: Date.now(), ...held }, installed: false });
      r.holders = [...r.holders, got[got.length - 1]];
      say();
    }, (done, of) => ((r.repos = { done, of }), say()));
    if (!alive()) return null;
    repoDue(key, true);
    let added = 0;
    while (auto && left.length && got.length && added < MAX_NEW && alive()) {
      got.sort((a, b) => countIn(gainOf(b.held)) - countIn(gainOf(a.held)));
      const h = got.shift()!;
      const gain = gainOf(h.held);
      if (!gain.length) break;
      addTrial(h.ext.id);
      const meta = await window.lumina.ext.install(h.ext).then((all) => all[h.ext.id], () => null);
      if (!meta || (kind === 'anime' && (await hears(media.id, meta.id, h.held, audio, gain[0][0])) !== true)) {
        await dropTrial(h.ext.id);
        continue;
      }
      keep(meta);
      h.installed = true;
      added++;
      r.asked++;
      take(meta, h.held, gain);
      save();
      toast(`${meta.name}${h.ext.repoName ? ` from ${h.ext.repoName}` : ''} was added: it has ${kind === 'manga' ? 'chapters' : 'episodes'} your other sources lack.`, 'success');
      say();
    }
  }
  r.busy = '';
  say();
  return r;
}

/** A trial extension becomes one of yours. */
function keep(meta: ExtMeta) {
  keepTrial(meta.id);
  setState('installed', { ...getState().installed, [meta.id]: meta });
}
/** Installs an extension from the "Who has what" list. */
export async function addSource(ext: ExtMeta): Promise<void> {
  const meta = (await window.lumina.ext.install(ext))[ext.id];
  if (!meta) throw new Error('It could not be installed.');
  keep(meta);
}

/** A complete list before a whole series is downloaded. */
export async function completeSeries(media: Media, kind: Kind, audio: Audio, base: { extId: string; itemId: string }): Promise<void> {
  if (isManualSource(media.id)) return;
  let over = false;
  await Promise.race([survey(media, kind, { alive: () => !over, base, audio, repos: 'auto' }).catch(() => null), new Promise((r) => setTimeout(r, 90_000))]);
  over = true;
}

export interface ChapterFound {
  ext: ExtMeta;
  itemId: string;
  chapter: ExtChapter;
  pages: ExtPageImage[];
}
/** This chapter from another source, with its pages: your sources first, then your repositories. */
export async function chapterElsewhere(mediaId: number, title: string, number: number, skip: string, alive: () => boolean = () => true): Promise<ChapterFound | null> {
  if (mediaId <= 0 || isManualSource(mediaId)) return null;
  const media = await savedMedia(mediaId, title, 'manga');
  const from = getState().installed[skip]?.lang;
  const get = async (ext: ExtMeta, itemId: string): Promise<ChapterFound | null> => {
    const chapter = (await ownChapters(ext.id, itemId)).find((c) => c.number === number);
    const pages = chapter && alive() ? await sourcePages(ext.id, chapter.id) : null;
    return pages?.length ? { ext, itemId, chapter: chapter!, pages } : null;
  };
  // In the language you were reading.
  const mine = sourcesFor(media, 'manga').filter((e) => e.id !== skip && (!from || e.lang === from || langRank(e, getState().settings.mangaLang, media.countryOfOrigin) < 2));
  return withoutChecks(async () => {
    const hit = await firstHit(mine.map((e) => async () => {
      const entry = alive() ? await matchOn(e.id, media) : null;
      return entry && get(e, entry.id);
    }), slowLine() ? 3 : 6);
    if (hit || !alive()) return hit;
    let found: ChapterFound | null = null;
    const repo = await findInRepos(media, 'manga', alive, 12, async (ext, h) => {
      const f = await get(ext, h.id);
      if (f) found ??= f;
      return !!f;
    });
    if (!repo) return null;
    const got = found as ChapterFound | null;
    if (got?.ext.id !== repo.installed.id || !alive()) return void dropTrial(repo.meta.id), null;
    keep(repo.installed);
    toast(`${repo.installed.name} was added: it has this chapter.`, 'success');
    return got;
  });
}
