// Videos and pictures shared to Lumina: finds the title and puts it in Plan to watch / read. One sure name is saved at
// once; anything less is asked (components/ShareSheet.tsx). Every shared video is kept in `videoShares`, named or not,
// so none gets lost.
import { useSyncExternalStore } from 'react';
import { getState, setState, type MediaKind, type VideoShare } from '../state';
import { deleteEntry, gql, isManga, saveEntry, titleOf, type ListEntry, type ListStatus, type Media } from './anilist';
import { addToLibrary, alKey, removeFromLibrary, setLocalList } from './library';
import { toast } from './toast';
import { findByPicture, findTitles, readVideoPage, siteOf, videoLink, type FoundTitle } from './videoTitles';

export interface ShareView {
  id: string;
  link: string;
  caption: string;
  /** The video's cover, or the shared picture. */
  picture?: string | Blob;
  state: 'looking' | 'picture' | 'done';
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

export async function searchPicture(v: ShareView) {
  if (!v.picture) return;
  patch(v, { state: 'picture', note: undefined });
  try {
    const got = await findByPicture(v.picture);
    patch(v, {
      state: 'done',
      found: [...v.found, ...got.filter((g) => !v.found.some((f) => f.media.id === g.media.id))],
      note: got.length ? undefined : 'No anime scene looks enough like this picture.',
    });
  } catch (e: any) {
    patch(v, { state: 'done', note: e?.message ?? String(e) });
  }
}

/** A picture: looked up only once you say so, since it leaves the device. */
export function sharePicture(pic: Blob, caption = '') {
  show({ id: crypto.randomUUID(), link: '', caption, picture: pic, state: 'done', found: [], saved: {} });
}

let looking = 0;
/** A share is being looked up (other questions to AniList can wait). */
export const shareBusy = () => looking > 0;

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
  if (ask) show(v);
  else toast(link ? `Looking for the title in this ${siteOf(link)} video…` : 'Looking for the title…');
  try {
    let note: string | undefined;
    let page = { caption: '', extra: '', cover: undefined as string | undefined };
    if (link) {
      try {
        page = { cover: undefined, ...readVideoPage(link, await window.lumina.videoPage(link)) };
      } catch {
        /* said below */
      }
      if (!page.caption) note = siteOf(link) === 'Instagram' ? "Instagram doesn't let apps read this post. Type the name, or share a screenshot of it." : `${siteOf(link)} didn't show what this video is called. Type the name, or share a screenshot of it.`;
    }
    // What came along with the link is often just "Check out this video": the page's own words count more.
    const caption = page.caption || said;
    patch(v, { caption, picture: page.cover });
    remember(v);
    const { found, one } = caption || page.extra ? await findTitles({ caption, extra: page.extra }) : { found: [], one: null };
    if (one && !ask) {
      patch(v, { found, state: 'done' });
      const how = await saveShared(v, one);
      toast(how === 'new' ? `${titleOf(one)} saved to ${listName(kindOf(one))}` : `${titleOf(one)} is already on your list`, 'success', { label: how === 'new' ? 'Wrong one?' : 'Show', run: () => show(v) });
      return;
    }
    patch(v, { found, note: found.length ? undefined : (note ?? "This video doesn't say what it's called."), state: 'done' });
    if (!ask) show(v);
    // Nobody wrote the name: see whether its cover is a scene from an anime.
    if (!found.length && v.picture) {
      const why = v.note;
      await searchPicture(v);
      if (!v.found.length) patch(v, { note: why });
    }
  } catch (e: any) {
    patch(v, { state: 'done', note: `Couldn't look it up: ${e?.message ?? e}. The video is kept in your list.` });
    if (!ask) show(v);
  } finally {
    looking--;
  }
}

/** Android: whatever the share menu handed over. */
export async function takeShare() {
  const s = await window.lumina.takeShare?.().catch(() => null);
  if (!s) return;
  if (s.error) toast("This picture couldn't be opened.", 'error');
  if (s.image) {
    const raw = atob(s.image.slice(s.image.indexOf(',') + 1));
    sharePicture(new Blob([Uint8Array.from(raw, (c) => c.charCodeAt(0))], { type: 'image/jpeg' }), s.text ?? '');
  } else if (s.text) void shareText(s.text);
}
