// Videos and pictures shared to Lumina: finds the title and puts it in Plan to watch / read. One sure name is saved at
// once; anything less is asked (components/ShareSheet.tsx). Every shared video is kept in `videoShares`, named or not,
// so none gets lost.
import { useSyncExternalStore } from 'react';
import { getState, setState, type MediaKind, type VideoShare } from '../state';
import { deleteEntry, gql, isManga, saveEntry, titleOf, type ListEntry, type ListStatus, type Media } from './anilist';
import { addToLibrary, alKey, removeFromLibrary, setLocalList } from './library';
import { dismissToast, toast } from './toast';
import { embedVideo, fileFrames, inTime, instagramEmbed, jpeg, pageFrames, pagesOf, readComments, readSpoken, readText, scenesOf, toCanvas, whichScene, type Comment, type Frame, type Scene } from './videoClues';
import { findTitles, NO_CLUES, readVideoPage, siteOf, videoLink, type Clues, type Found, type FoundTitle, type VideoText } from './videoTitles';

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
export const openShares = () => ((open = 'list'), emit());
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

/** Asks trace.moe about some scenes, one after the other, until two are of the same show. */
async function compareScenes(v: ShareView, frames: Frame[], most: number): Promise<{ scenes: Scene[]; error?: string }> {
  const pics = scenesOf(frames, most);
  const scenes: Scene[] = [];
  for (const [n, f] of pics.entries()) {
    patch(v, { step: `Comparing scene ${n + 1} of ${pics.length} with anime…` });
    try {
      const s = await whichScene(await jpeg(f.canvas));
      if (s) scenes.push({ ...s, at: f.at });
    } catch (e) {
      return { scenes, error: errText(e) };
    }
    const good = scenes.filter((s) => s.alike >= 0.9).map((s) => s.id);
    if (good.length > new Set(good).size) break;
  }
  return { scenes };
}

/** Your own picture or video: its scenes leave this device only when you ask for it. */
export async function searchPicture(v: ShareView) {
  if (!v.frames?.length) return;
  patch(v, { state: 'looking', step: 'Comparing it with anime scenes…', note: undefined });
  try {
    const { scenes, error } = await compareScenes(v, v.frames, 5);
    // One picture is all there is: what trace.moe calls a match is offered, not called sure.
    const clues: Clues = { ...(v.clues ?? NO_CLUES), scenes, asked: true };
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
  const page = instagramEmbed(link, html);
  return (page && embedVideo(await window.lumina.videoPage(page))) || null;
}
/** A phone needs about twice as long for the same video: less time there would lose titles. */
const slow = (ms: number) => (window.lumina.takeShare ? ms * 2 : ms);
/** Goes through a video and reads its text at the same time. */
async function watchAndRead(v: ShareView, url: string, stopped: () => boolean): Promise<{ all: Frame[]; screen: string[] }> {
  const all: Frame[] = [];
  const seen = fileFrames(url, (n, of) => patch(v, { step: `Going through the video: ${n} of ${of}…` }), stopped, all);
  const screen = readText(all, slow(100_000), (n, of) => patch(v, { step: `Reading the text in it: ${n} of ${of}…` }), seen).catch((): string[] => []);
  await seen;
  return { all, screen: await screen };
}
async function study(v: ShareView, link: string, html: string, page: VideoText): Promise<Found> {
  const old = known.get(link);
  if (old) return findTitles(page, old);
  patch(v, { step: 'Reading the comments, the speech and the text in it…' });
  const small = inTime(20_000, pageFrames(link, html)).catch(() => ({ sharp: [] as Frame[], all: [] as Frame[] }));
  const until = Date.now() + slow(70_000);
  const film = (siteOf(link) === 'Instagram' ? instagramVideo(link, html) : Promise.resolve(null)).then((url) => (url ? watchAndRead(v, url, () => Date.now() > until) : null)).catch(() => null);
  const frames = film.then((f) => (f?.all.length ? { sharp: [], all: f.all } : small));
  const [comments, spoken, screen] = await Promise.all([
    inTime(20_000, readComments(link, html)).catch((): Comment[] => []),
    inTime(10_000, readSpoken(link, html)).catch(() => ''),
    film.then(async (f) => (f?.all.length ? f.screen : readText((await small).sharp, 12_000))).catch((): string[] => []),
  ]);
  const clues: Clues = { comments, spoken, screen: uniq(screen), scenes: [] };
  let got = await findTitles(page, clues);
  // YouTube's small pictures of the whole video: a title card stands in them for what the description leaves out.
  if (siteOf(link) === 'YouTube' && got.kinds < 2 && !(got.list && got.found.length >= 3)) {
    patch(v, { step: 'Reading the titles in the pictures…' });
    const more = await readText(pagesOf((await frames).all, 140), slow(45_000), (n, of) => patch(v, { step: `Reading the text in it: ${n} of ${of}…` })).catch((): string[] => []);
    if (more.length) {
      clues.screen = uniq([...clues.screen, ...more]);
      got = await findTitles(page, clues);
    }
  }
  // Scenes are for what is still open: two to check one single hint, four when there is none. (100 a month are free.)
  const most = got.list && got.kinds ? 0 : got.kinds >= 2 ? 0 : got.kinds === 1 ? 2 : 4;
  if (most) {
    const { scenes } = await compareScenes(v, (await frames).all, most);
    clues.scenes = scenes;
    if (scenes.length) got = await findTitles(page, clues);
  }
  if (import.meta.env.DEV || localStorage.getItem('lumina.debugShare')) console.log('share clues', JSON.stringify(clues));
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
  const working = ask ? (show(v), 0) : toast(link ? `Looking through this ${siteOf(link)} video…` : 'Looking for the title…', 'info', { label: 'Show', run: () => show(v) }, 300_000);
  try {
    let note: string | undefined;
    let html = '';
    let page: VideoText = { caption: '', extra: '' };
    if (link) {
      try {
        // The page of a Short leaves its comments out; the normal page of the same video has them.
        html = await window.lumina.videoPage(link.replace(/^https:\/\/(?:www\.|m\.)?youtube\.com\/shorts\/([\w-]+).*$/, 'https://www.youtube.com/watch?v=$1'));
        page = readVideoPage(link, html);
      } catch {
        /* said below */
      }
      if (!page.caption) note = siteOf(link) === 'Instagram' ? "Instagram doesn't let apps read this post. Save the video or record your screen and share that to Lumina, or type the name." : `${siteOf(link)} didn't show what this video is called. Type the name, or share a screenshot of it.`;
    }
    // What came along with the link is often just "Check out this video": the page's own words count more.
    const caption = page.caption || said;
    patch(v, { caption, picture: page.cover });
    remember(v);
    const text = { ...page, caption };
    const { found, one, list } = html && page.caption ? await study(v, link, html, text) : await findTitles(text);
    if (one && !ask) {
      patch(v, { found, list, state: 'done', step: undefined });
      const how = await saveShared(v, one);
      toast(how === 'new' ? `${titleOf(one)} saved to ${listName(kindOf(one))}` : `${titleOf(one)} is already on your list`, 'success', { label: how === 'new' ? 'Wrong one?' : 'Show', run: () => show(v) });
      return;
    }
    patch(v, { found, list, note: found.length ? undefined : (note ?? 'Nothing in this video, its comments or its scenes says for certain what it is.'), state: 'done', step: undefined });
    if (!ask) show(v);
  } catch (e) {
    patch(v, { state: 'done', step: undefined, note: `Couldn't look it up: ${errText(e)}. The video is kept in your list.` });
    if (!ask) show(v);
  } finally {
    looking--;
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
