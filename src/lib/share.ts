// Videos and pictures shared to Lumina: finds the title and puts it in Plan to watch / read. One sure name is saved at
// once; anything less is asked (components/ShareSheet.tsx). Every shared video is kept in `videoShares`, named or not,
// so none gets lost.
import { useSyncExternalStore } from 'react';
import { getState, setState, type MediaKind, type VideoShare } from '../state';
import { deleteEntry, gql, isManga, saveEntry, titleOf, type ListEntry, type ListStatus, type Media } from './anilist';
import { addToLibrary, alKey, removeFromLibrary, setLocalList } from './library';
import { dismissToast, toast } from './toast';
import { embedVideo, facesIn, fileFrames, inTime, instagramEmbed, instagramItem, jpeg, keepScenes, pageFrames, pagesOf, plainLetters, playerFrames, readComments, readLogos, readSpoken, readText, readyReaders, scenesAgree, scenesBefore, scenesOf, sceneShare, standsOut, stillTitles, tiktokVideo, toCanvas, whichScene, worthMention, youtubeBoard, type Comment, type Faces, type Frame, type Scene } from './videoClues';
import { ALIKE, findTitles, NO_CLUES, readyTitles, readVideoPage, siteOf, videoLink, type Clues, type Found, type FoundTitle, type VideoText } from './videoTitles';

export interface ShareView {
  id: string;
  link: string;
  caption: string;
  /** The video's cover, or the shared picture. */
  picture?: string | Blob;
  state: 'looking' | 'done';
  /** What is being done right now. */
  step?: string;
  /** Your own picture or video. */
  own?: boolean;
  frames?: Frame[];
  clues?: Clues;
  /** What couldn't be looked at this time: the site or the scene search has had enough questions. */
  missed?: string[];
  /** Its scenes have been compared. */
  looked?: boolean;
  /** It recommends several. */
  list?: boolean;
  found: FoundTitle[];
  /** Why there is little to go by. */
  note?: string;
  /** By media id. `new`: put there by this share, so it can be taken back. */
  saved: Record<number, 'new' | 'already'>;
}

let view: ShareView | null = null;
type Open = 'video' | 'list' | null;
let open: Open = null;
let snap: { view: ShareView | null; open: Open } = { view: null, open: null };
const listeners = new Set<() => void>();
const emit = () => {
  snap = { view, open };
  listeners.forEach((l) => l());
};
export const useShare = () =>
  useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => snap);
export const openShares = () => (readyTitles(), (open = 'list'), emit());
export const closeShares = () => ((open = null), emit());
/** Changes a share that may no longer be the one on screen. */
function patch(v: ShareView, p: Partial<ShareView>): ShareView {
  // The one on screen may have been changed there (something saved) since this copy was made.
  const next = Object.assign(v, view?.id === v.id ? view : {}, p);
  if (view?.id === v.id) {
    view = { ...next };
    emit();
  }
  return next;
}

const kindOf = (m: Media): MediaKind => (isManga(m) ? 'manga' : 'anime');
const listName = (k: MediaKind) => (k === 'manga' ? 'Plan to read' : 'Plan to watch');

function remember(v: ShareView, titles?: Media[]) {
  const all = getState().videoShares;
  const old = all.find((x) => x.id === v.id);
  const add = (titles ?? []).map((m) => ({ id: m.id, kind: kindOf(m), title: titleOf(m), cover: m.coverImage?.large ?? undefined }));
  const item: VideoShare = {
    id: v.id,
    link: v.link,
    caption: v.caption.slice(0, 300),
    at: old?.at ?? Date.now(),
    titles: [...(old?.titles ?? []).filter((t) => !add.some((a) => a.id === t.id)), ...add],
  };
  setState('videoShares', [item, ...all.filter((x) => x.id !== v.id)].sort((a, b) => b.at - a.at).slice(0, 200));
}
export const forgetShare = (id: string) => setState('videoShares', getState().videoShares.filter((x) => x.id !== id));

/** Your list entry as it is now, asked fresh: what you already watch must never go back to Plan to watch. */
const entryNow = async (id: number) =>
  (await gql<{ Media: { mediaListEntry: ListEntry | null } }>(`query ($id: Int) { Media(id: $id) { mediaListEntry { id status progress score repeat } } }`, { id }, { useCache: false, priority: true })).Media.mediaListEntry;
const tell = (mediaId: number, entry: ListEntry | null) => window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId, entry } }));

export async function saveShared(v: ShareView, m: Media, status: ListStatus = 'PLANNING'): Promise<'new' | 'already'> {
  const key = alKey(m.id);
  let how: 'new' | 'already' = 'new';
  if (getState().localLibrary[key]) how = 'already';
  else if (getState().auth) {
    if (await entryNow(m.id)) how = 'already';
    else tell(m.id, await saveEntry(m.id, { status }));
  } else {
    addToLibrary({ key, kind: kindOf(m), title: titleOf(m), cover: m.coverImage?.large ?? undefined, mediaId: m.id, status: m.status ?? undefined, nsfw: m.isAdult });
    setLocalList(key, status);
  }
  remember(v, [m]);
  patch(v, { saved: { ...v.saved, [m.id]: how } });
  return how;
}

/** Takes back what this share saved, unless you have started on it since. */
export async function unsaveShared(v: ShareView, m: Media) {
  if (v.saved[m.id] !== 'new') return;
  const key = alKey(m.id);
  if (getState().auth) {
    const e = await entryNow(m.id);
    if (e && (e.status !== 'PLANNING' || e.progress > 0)) throw new Error("You've already started this one, so it stays on your list.");
    if (e) await deleteEntry(e.id);
    tell(m.id, null);
  } else if (getState().localLibrary[key]) removeFromLibrary(key);
  const saved = { ...v.saved };
  delete saved[m.id];
  setState('videoShares', getState().videoShares.map((x) => (x.id === v.id ? { ...x, titles: x.titles.filter((t) => t.id !== m.id) } : x)));
  patch(v, { saved });
}

const show = (v: ShareView) => {
  view = v;
  open = 'video';
  emit();
};

const errText = (e: any) => e?.message ?? String(e);
const uniq = (l: string[]) => [...new Set(l)];

/** What was found out about a video while the app is open: opening it again asks nobody. */
const known = new Map<string, Clues>();

/** "Romance anime in 2026", "wholesome anime moments": scenes of many shows, most likely. */
const MIX = /\b(?:moments|scenes|compilation|edits|fights|couples|characters|girls|boys|openings|animes|every|best|top|favou?rites?|underrated|recommendations?|recs?)\b|\banime\s+(?:in|of|from|to|that|where|with)\b/i;
/** A mix is looked at more closely: that many pictures at most. (100 questions a day are free.) */
const MIX_MOST = 8;

/**
 * Asks trace.moe about some scenes, one after the other and from all over the video: until two are of the same show, or, when
 * they are of different ones, until every part of it was looked at.
 */
const flipped = (pic: HTMLCanvasElement) => {
  const c = document.createElement('canvas');
  c.width = pic.width;
  c.height = pic.height;
  const g = c.getContext('2d')!;
  g.translate(c.width, 0);
  g.scale(-1, 1);
  g.drawImage(pic, 0, 0);
  return c;
};

async function compareScenes(v: ShareView, frames: Frame[], most: number, told = '', till = Infinity, stop = () => false): Promise<{ scenes: Scene[]; faces?: Faces; error?: string }> {
  // Shared before, on whatever day: known already.
  const before = v.link ? scenesBefore(v.link) : undefined;
  if (before) return before;
  const all = scenesOf(frames, Math.max(most, MIX_MOST));
  // Beginning, end, middle, and then between those.
  const order: number[] = [];
  for (let step = Math.max(1, all.length - 1); order.length < all.length; step /= 2) for (let i = 0; i <= all.length - 1; i += step) if (!order.includes(Math.round(i))) order.push(Math.round(i));
  if (localStorage.getItem('lumina.debugShare')) console.log('share scenes to compare', all.length, 'of', frames.length, 'may ask', sceneShare(most));
  const scenes: Scene[] = [];
  let answered = 0;
  // Edits are often mirrored, and trace.moe finds no mirrored picture. Tried in place of a third scene, not on top of it.
  let mirrored = false;
  // The second opinion looks at the same pictures at the same time, but only where nothing else gave a hint.
  let done = false;
  const second = most > 2 ? facesIn(order.slice(0, 4).map((i) => all[i].canvas), () => done || stop() || Date.now() > till).catch((): Faces => []) : Promise.resolve<Faces>([]);
  let mix = most > 2 && MIX.test(told);
  let error: string | undefined;
  for (let n = 0; n < Math.min(all.length, sceneShare(mix ? MIX_MOST : most)) && Date.now() < till && !stop(); n++) {
    const turn = !mix && n === 2 && !mirrored && !scenes.some((s) => s.alike >= 0.8);
    // (The first scene again, the other way round.)
    const f = all[order[turn ? 0 : n]];
    patch(v, { step: `Comparing scene ${n + 1} of ${Math.min(all.length, mix ? MIX_MOST : most)} with anime…` });
    try {
      const s = await whichScene(turn || mirrored ? flipped(f.canvas) : f.canvas);
      if (turn && s && (s.alike >= ALIKE || standsOut(s))) mirrored = true;
      answered++;
      if (s) scenes.push({ ...s, at: f.at });
    } catch (e) {
      // (Its own words, or a plain one instead of "Failed to fetch".)
      error = /used up/.test(errText(e)) ? errText(e) : "The scene search couldn't be reached.";
      break;
    }
    const shows = new Set(scenes.filter(worthMention).map((s) => s.id));
    if (most > 2 && shows.size > 1) mix = true;
    if (scenesAgree(scenes.filter((s) => s.alike >= 0.9 || standsOut(s))) && (!mix || (shows.size === 1 && n >= 4))) {
      done = true;
      break;
    }
    // Three from all over it that are like nothing known: this isn't out of an anime, or not out of one trace.moe has.
    if (!mix && n === 2 && !scenes.some((s) => s.alike >= 0.8)) break;
  }
  const faces = await second;
  // (Nobody could be asked: another day it may work.)
  if (stop()) return { scenes, faces };
  // (Kept only when it was really asked: time may have run out before.)
  if (!error && answered && sceneShare(1)) keepScenes(v.link, scenes, faces);
  else if (!error && !scenes.length && all.length && !sceneShare(1)) error = 'The scene search is used up for now: it answers 100 questions a day from one connection, and with a VPN everyone on it shares them.';
  if (faces.length) error = undefined;
  return { scenes, faces, error };
}

/** Your own picture or video: its scenes leave this device only when you ask for it. */
export async function searchPicture(v: ShareView) {
  if (!v.frames?.length) return;
  patch(v, { state: 'looking', step: 'Comparing it with anime scenes…', note: undefined });
  try {
    const { scenes, faces, error } = await compareScenes(v, v.frames, 5, v.caption);
    // One picture is all there is: what trace.moe calls a match is offered, not called sure.
    const clues: Clues = { ...(v.clues ?? NO_CLUES), scenes, faces, asked: true };
    const { found, list } = await findTitles({ caption: v.caption, extra: '', shown: [] }, clues);
    patch(v, { state: 'done', step: undefined, looked: !error, clues, found, list, note: error ?? (found.length ? undefined : 'No anime scene looks enough like this.') });
  } catch (e) {
    patch(v, { state: 'done', step: undefined, note: errText(e) });
  }
}

async function readOwn(v: ShareView, frames: Frame[], empty: string, read?: string[]) {
  patch(v, { frames, step: 'Reading the text in it…' });
  const screen = read ?? (await readText(frames, 60_000).catch((): string[] => []));
  const clues = { ...NO_CLUES, screen };
  if (localStorage.getItem('lumina.debugShare')) console.log('share clues', JSON.stringify(clues));
  const { found, list } = screen.length || v.caption ? await findTitles({ caption: v.caption, extra: '' }, clues) : { found: [], list: false };
  patch(v, { state: 'done', step: undefined, clues, found, list, note: found.length ? undefined : empty });
}
const own = (caption: string, picture?: Blob): ShareView => ({ id: crypto.randomUUID(), link: '', caption, picture, own: true, state: 'looking', found: [], saved: {} });

/** A picture: its text is read here, its scene is looked up once you say so. */
export async function sharePicture(pic: Blob, caption = '') {
  const v = own(caption, pic);
  show(v);
  looking++;
  try {
    const i = await createImageBitmap(pic);
    const s = Math.min(1, 1600 / Math.max(i.width, i.height));
    await readOwn(v, [{ canvas: toCanvas(i, Math.round(i.width * s), Math.round(i.height * s), 0, 0, i.width, i.height) }], 'There is no title written in this picture.');
  } catch (e) {
    patch(v, { state: 'done', step: undefined, note: `This picture couldn't be read: ${errText(e)}` });
  } finally {
    looking--;
  }
}

/** A saved video or a screen recording: works for every site. */
export async function shareVideoFile(file: string | Blob, caption = '') {
  const url = typeof file === 'string' ? file : URL.createObjectURL(file);
  const v = own(caption);
  show(v);
  looking++;
  try {
    const { all: frames, screen } = await watchAndRead(v, url, () => view?.id !== v.id || open !== 'video');
    if (!frames.length) throw new Error('No picture could be taken from it.');
    const best = scenesOf(frames, 1)[0] ?? frames[0];
    patch(v, { picture: await jpeg(best.canvas) });
    await readOwn(v, frames, 'There is no title written in this video.', screen);
  } catch (e) {
    patch(v, { state: 'done', step: undefined, note: errText(e) });
  } finally {
    looking--;
    if (typeof file !== 'string') URL.revokeObjectURL(url);
  }
}

let looking = 0;
/** A share is being looked up (other questions to AniList can wait). */
export const shareBusy = () => looking > 0;

/** The pictures of an Instagram video, taken while it loads; the video isn't kept. */
async function instagramVideo(link: string, html: string): Promise<string | null> {
  // (Without a second page to wait for, when the first one has it.)
  const own = instagramItem(link, html).video;
  if (own) return own;
  const page = instagramEmbed(link, html);
  return (page && embedVideo(await window.lumina.videoPage(page))) || null;
}
/** A phone needs about twice as long for the same video: less time there would lose titles. */
const slow = (ms: number) => (window.lumina.takeShare ? ms * 2 : ms);
/** Goes through a video and reads its text at the same time. */
async function watchAndRead(v: ShareView, url: string | null, stopped: () => boolean, o: { more?: (lines: string[]) => void; stop?: () => boolean } = {}, all: Frame[] = []): Promise<{ all: Frame[]; screen: string[] }> {
  const step = (n: number, of: number) => patch(v, { step: `Going through the video: ${n} of ${of}…` });
  const end = () => stopped() || !!o.stop?.();
  const seen = url ? fileFrames(url, step, end, all) : playerFrames(step, end, all);
  const screen = readText(all, slow(100_000), (n, of) => patch(v, { step: `Reading the text in it: ${n} of ${of}…` }), seen, o).catch((): string[] => []);
  await seen;
  return { all, screen: await screen };
}
/** The page is refused now and then (too many looks at once): what the site tells any other website about a video, its caption
 * and its cover, is there all the same. */
async function shortPage(link: string): Promise<VideoText> {
  const site = siteOf(link);
  if (site === 'Instagram') throw new Error('No such answer');
  const d = JSON.parse(await window.lumina.videoGet(`https://www.${site === 'TikTok' ? 'tiktok' : 'youtube'}.com/oembed?format=json&url=${encodeURIComponent(link)}`));
  const cover = String(d.thumbnail_url ?? '');
  return { caption: String(d.title ?? ''), extra: '', cover: cover.startsWith('https://') ? cover : undefined };
}

/** How many it says it shows: "Top 10 …", "3 anime you should watch". */
const promised = (caption: string) => Number(caption.match(/\btop\s*(\d{1,2})\b/i)?.[1] ?? caption.match(/(?<![#\d])\b(\d{1,2})\s+(?!(?:epi\p{L}*|eps?|seasons?|cours?|minutes?|hours?|years?|months?|days?|chapters?)(?!\p{L}))(?:[\p{L}'-]+\s+){0,5}(?:animes?|mangas?|manhwas?|shows?|series|movies)\b/iu)?.[1]) || 0;

/**
 * Everything a video gives away is looked at side by side, and weighed again whenever something new comes in: what is
 * found shows at once. It ends as soon as two different things say the same show and nothing speaks against it, or when a
 * list has as many as it promises. What counts as certain is the same as ever (findTitles).
 */
async function study(v: ShareView, link: string, html: string, page: VideoText): Promise<Found> {
  const old = known.get(link);
  if (old) return findTitles(page, old);
  const site = siteOf(link);
  const debug = import.meta.env.DEV || !!localStorage.getItem('lumina.debugShare');
  const from = Date.now();
  const tell = (what: string) => debug && console.log('share time', Date.now() - from, what);
  patch(v, { step: 'Reading the comments, the speech and the text in it…' });
  const clues: Clues = { comments: [], spoken: '', screen: [], scenes: [] };
  const most = promised(page.caption);
  let talked = false;
  let settled = false;
  let finish = () => {};
  const early = new Promise<void>((ok) => (finish = ok));
  let got: Found = { found: [], one: null, kinds: 0, list: false };
  const sure = () => got.found.filter((f) => f.sure).length;

  let again = false;
  let judging: Promise<void> | null = null;
  const weigh = (): Promise<void> => {
    again = true;
    return (judging ??= (async () => {
      while (again && !settled) {
        again = false;
        const at = Date.now();
        got = await findTitles(page, { ...clues, comments: [...clues.comments], screen: [...clues.screen] }, false);
        tell(`weighed in ${Date.now() - at} ms: ${sure()} sure of ${got.found.length}, ${got.kinds} kinds`);
        if (got.found.length) patch(v, { found: got.found, list: got.list });
        if (sure() > had) [had, grew] = [sure(), Date.now()];
        // (The comments come first: they are what would speak against it.)
        if (talked && (got.list ? sure() >= Math.min(most >= 2 ? most : 25, 25) : got.one && got.kinds >= 2)) {
          settled = true;
          finish();
        }
      }
      judging = null;
    })().catch((e) => {
      judging = null;
      throw e;
    }));
  };
  let last = 0;
  let count = 0;
  /** When the last new title came: a long video isn't watched to its end for nothing. */
  let grew = Date.now();
  let had = 0;
  const lines = (l: string[]) => {
    clues.screen = uniq([...clues.screen, ...l]);
    // Not for every line: each time costs a moment, and now and then a question to AniList.
    if (Date.now() - last < 2500 || clues.screen.length < count + 3) return;
    last = Date.now();
    count = clues.screen.length;
    void weigh().catch(() => {});
  };
  // (A "Top 10" of which only four are known yet is worth the wait.)
  const stale = () => {
    const short = !had || (got.list && sure() < Math.min(most >= 2 ? most : 3, 25));
    return Date.now() - from > slow(short ? 30_000 : 20_000) && Date.now() - grew > slow(short ? 14_000 : 8000);
  };
  const stop = () => settled || stale();
  const how = { more: lines, stop };

  const talk = inTime(20_000, readComments(link, html)).catch((): Comment[] => []).then((c) => {
    clues.comments = c;
    talked = true;
    tell(`${c.length} comments`);
    return weigh();
  });
  const speech = inTime(10_000, readSpoken(link, html)).catch(() => '').then((t) => {
    clues.spoken = t;
    return t ? weigh() : undefined;
  });
  const small = inTime(20_000, pageFrames(link, html)).catch(() => ({ sharp: [] as Frame[], all: [] as Frame[] })).then(async (f) => {
    if (f.sharp.length || !page.cover) return f;
    const b = await window.lumina.videoGet(page.cover, { bytes: true }).catch(() => '');
    if (!b) return f;
    const i = await createImageBitmap(new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))]));
    const pic = [{ canvas: toCanvas(i, i.width, i.height) }];
    return { sharp: pic, all: pic };
  }).catch(() => ({ sharp: [] as Frame[], all: [] as Frame[] }));
  const film: Frame[] = [];
  const until = Date.now() + slow(70_000);
  let done = false;
  // Begun at once: opening the player takes the longest.
  const watched = site === 'YouTube' && window.lumina.player ? watchAndRead(v, null, () => done || stale() || Date.now() > until, how, film).then((f) => f.screen, (): string[] => []) : null;
  const board = site === 'YouTube' ? youtubeBoard(html) : Promise.resolve([] as Frame[]);
  const pictures = (async () => {
    const url = site === 'YouTube' ? null : await (site === 'TikTok' ? tiktokVideo(html) : instagramVideo(link, html)).catch(() => null);
    if (url) {
      // A slow phone that has found nothing yet goes on to the end: the names may stand in the second half.
      const enough = () => stale() && (!window.lumina.takeShare || had > 0 || Date.now() - from > 110_000);
      const f = await watchAndRead(v, url, () => enough() || Date.now() > until, { more: lines, stop: () => settled || enough() }, film).catch(() => null);
      tell(`film: ${film.length} pictures`);
      if (f?.all.length) return void (clues.screen = uniq([...clues.screen, ...f.screen]));
    }
    lines(await readText((await small).sharp, 15_000, undefined, undefined, how).catch((): string[] => []));
    tell('sharp pictures read');
    await Promise.all([talk, weigh()]);
    // The rest of a YouTube video is for what is still open: a title card stands in it for what the description leaves out.
    if (settled || got.kinds >= 2 || (got.list && got.found.length >= 3 && sure() >= Math.min(most, 25))) return;
    if (watched) {
      const f = await watched;
      tell(`player: ${film.length} pictures`);
      if (film.length >= 6) return void (clues.screen = uniq([...clues.screen, ...f]));
    }
    const b = pagesOf(await board, 140);
    if (!b.length) return;
    patch(v, { step: 'Reading the titles in the pictures…' });
    lines(await readText([0, 2, 1, 3].flatMap((o) => b.filter((_, i) => i % 4 === o)), slow(45_000), (n, of) => patch(v, { step: `Reading the text in it: ${n} of ${of}…` }), undefined, how).catch((): string[] => []));
    tell('small pictures read');
  })();
  await Promise.race([Promise.all([talk, speech, pictures]), early]);
  done = true;
  if (!settled) await weigh();
  const scenesNow = async (need: number) => {
    const s = await small;
    return compareScenes(v, film.length ? film : [...s.all, ...(await board)], need, [page.caption, ...clues.screen.slice(0, 40)].join('\n'), from + slow(27_000), () => settled || (need > 2 && got.kinds > 0));
  };
  // Nothing at all to go by so far: the scenes are compared while the logos are read.
  const early1 = !settled && film.length >= 8 && !got.found.length ? scenesNow(5).catch(() => null) : null;
  // Logos over the running scene, which stand still while it moves: names nothing else could read.
  if (!settled && film.length >= 8 && (!sure() || got.list || MIX.test(page.caption))) {
    patch(v, { step: 'Reading the logos in it…' });
    // (A phone looks at fewer of them.)
    const logos: HTMLCanvasElement[] = [];
    const put = (l: HTMLCanvasElement[]) => void logos.push(...l);
    // Ready within half a minute altogether, where the video itself didn't take that long.
    const left = Math.max(slow(4000), Math.min(slow(12_000), from + slow(27_000) - Date.now()));
    const making = window.lumina.takeShare ? stillTitles(film, Math.min(10_000, left * 0.7), 20, put) : stillTitles(film, Math.min(8000, left * 0.7), 40, put);
    const { lines: more, rough } = await readLogos(logos, left, making).catch(() => ({ lines: [] as string[], rough: [] as string[] }));
    tell(`${logos.length} logos: ${more.slice(0, 30).join(' | ')} (${rough.slice(0, 30).join(' | ')})`);
    if (more.length || rough.length) {
      clues.screen = uniq([...clues.screen, ...more]);
      clues.logos = uniq([...more, ...rough]);
      await weigh();
    }
  }
  // Scenes are for what is still open: two to check one single hint, five when there is none. (100 a day are free.)
  const need = settled || (got.list && got.kinds) || got.kinds >= 2 ? 0 : got.kinds === 1 ? 2 : 5;
  if (need) {
    const { scenes, faces, error } = (await early1) ?? (await scenesNow(need));
    clues.scenes = scenes;
    clues.faces = faces;
    tell(`${scenes.length} scenes compared, faces: ${faces?.map((f) => `${f.work} ${f.pictures}`).join(', ')}`);
    if (error) patch(v, { missed: [...(v.missed ?? []), error] });
  }
  settled = true;
  got = await findTitles(page, clues, true, from + slow(29_000));
  tell('done');
  if (debug) console.log('share page', JSON.stringify({ ...page, cover: undefined }));
  if (debug) console.log('share clues', JSON.stringify(clues));
  if (known.size > 30) known.clear();
  // A poor try (bad line, no question left) is not kept: sharing it again looks again.
  if (got.found.some((f) => f.sure)) known.set(link, clues);
  return got;
}

/** A link, or text, from the share menu or pasted. `again` reopens one from the list. */
export async function shareText(text: string, again?: VideoShare, ask = !!again) {
  const link = again?.link ?? videoLink(text) ?? '';
  const said = again?.caption ?? text.replace(/https?:\/\/\S+/g, ' ').trim();
  if (!link && !said) return toast('There is nothing in this share that Lumina can read.', 'error');
  const same = !again && link ? getState().videoShares.find((x) => x.link === link) : undefined;
  const v: ShareView = { id: again?.id ?? same?.id ?? crypto.randomUUID(), link, caption: said, state: 'looking', found: [], saved: {} };
  remember(v);
  // The same video again: start clean.
  if (view?.id === v.id) {
    view = null;
    if (open === 'video') open = null;
    emit();
  }
  looking++;
  // Stays until there is an answer: a long video takes a while, and nothing else says that it's being worked on.
  const working = ask ? (show(v), 0) : toast(link ? `Looking through this ${siteOf(link)} video…` : 'Looking for the title…', 'info', { label: 'Show', run: () => show(v) }, 'busy');
  try {
    let note: string | undefined;
    let html = '';
    let page: VideoText = { caption: '', extra: '' };
    if (link) {
      try {
        // The page of a Short leaves its comments out; the normal page of the same video has them.
        readyTitles();
        readyReaders();
        const id = link.match(/(?:[?&]v=|\/shorts\/|\/live\/|youtu\.be\/)([\w-]{6,20})/)?.[1];
        if (id && siteOf(link) === 'YouTube') void window.lumina.player?.open(id, window.lumina.takeShare ? 80 : 120).catch(() => {});
        const at = link.replace(/^https:\/\/(?:www\.|m\.)?youtube\.com\/shorts\/([\w-]+).*$/, 'https://www.youtube.com/watch?v=$1');
        // A page sometimes comes without the video in it, or not at all: the second one nearly always has it.
        for (let n = 0; n < 2 && !page.caption; n++) {
          if (n) await new Promise((ok) => setTimeout(ok, 700));
          html = await window.lumina.videoPage(at).catch((e) => {
            // It said that it is asked too much: asking again at once only makes that worse.
            const busy = /answered 429/.test(errText(e));
            if (busy) patch(v, { missed: [`${siteOf(link)} is getting too many questions from your connection right now, so only the video's title could be read. Try it again later.`] });
            if (n || busy) throw e;
            return '';
          });
          if (html) page = readVideoPage(link, html);
        }
        page = { ...page, caption: plainLetters(page.caption), extra: plainLetters(page.extra) };
      } catch {
        /* said below */
      }
      if (!page.caption) page = await shortPage(link).catch(() => page);
      if (!page.caption) note = siteOf(link) === 'Instagram' ? "Instagram doesn't let apps read this post. Save the video or record your screen and share that to Lumina, or type the name." : `${siteOf(link)} didn't show what this video is called. Type the name, or share a screenshot of it.`;
    }
    // What came along with the link is often just "Check out this video": the page's own words count more.
    const caption = page.caption || said;
    patch(v, { caption, picture: page.cover });
    remember(v);
    const text = { ...page, caption };
    const { found, one, list } = page.caption && (html || page.cover) ? await study(v, link, html, text) : await findTitles(text);
    if (one && !ask) {
      patch(v, { found, list, state: 'done', step: undefined });
      const how = await saveShared(v, one);
      toast(how === 'new' ? `${titleOf(one)} saved to ${listName(kindOf(one))}` : `${titleOf(one)} is already on your list`, 'success', { label: how === 'new' ? 'Wrong one?' : 'Show', run: () => show(v) });
      return;
    }
    const missed = found.some((f) => f.sure) ? '' : (v.missed ?? []).join(' ');
    patch(v, { found, list, note: missed || found.length ? missed || undefined : (note ?? 'Nothing in this video, its comments or its scenes says for certain what it is.'), state: 'done', step: undefined });
    if (!ask) show(v);
  } catch (e) {
    patch(v, { state: 'done', step: undefined, note: `Couldn't look it up: ${errText(e)}. The video is kept in your list.` });
    if (!ask) show(v);
  } finally {
    looking--;
    void window.lumina.player?.close().catch(() => {});
    if (working) dismissToast(working);
  }
}

/** Android: whatever the share menu handed over. */
export async function takeShare() {
  const s = await window.lumina.takeShare?.().catch(() => null);
  if (!s) return;
  if (s.error) toast("What you shared couldn't be opened.", 'error');
  if (s.image) {
    const raw = atob(s.image.slice(s.image.indexOf(',') + 1));
    void sharePicture(new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], { type: 'image/jpeg' }), s.text ?? '');
  } else if (s.video) void shareVideoFile(s.video, s.text ?? '');
  else if (s.text) void shareText(s.text);
}
