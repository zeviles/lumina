// Your profile picture: a character from an anime or manga you've watched or read, one of the built-in pets, a
// picture of your own (shrunk to a small square on this device), or your AniList avatar. It is a setting, so it
// follows you to your other devices with device sync, and it is what watch-party friends see next to your name.
import { getState, updateSettings, useAppState } from '../state';
import { gql } from './anilist';

/** What to show for you: your own pick, else your AniList avatar, else nothing (a letter is drawn). */
export function profilePic(): string | undefined {
  const s = getState();
  return s.settings.profilePic || s.auth?.user.avatar || undefined;
}
export const useProfilePic = () => useAppState((s) => s.settings.profilePic || s.auth?.user.avatar || undefined);
/** Your name: AniList's, or the one you set for watch parties. */
export const useProfileName = () => useAppState((s) => s.auth?.user.name || s.settings.partyName || 'You');

export const setProfilePic = (url: string) => updateSettings({ profilePic: url });

// ───────────── Pets ─────────────
/** Built-in pets: an animal on a soft colour, drawn here (no download, works offline). */
const PETS: { name: string; emoji: string; from: string; to: string }[] = [
  { name: 'Cat', emoji: '🐱', from: '#ffb199', to: '#ff6f91' },
  { name: 'Dog', emoji: '🐶', from: '#ffd38a', to: '#f6a04d' },
  { name: 'Fox', emoji: '🦊', from: '#ffc086', to: '#e9693a' },
  { name: 'Bunny', emoji: '🐰', from: '#f7d6ff', to: '#c38dff' },
  { name: 'Panda', emoji: '🐼', from: '#d9f2ff', to: '#7fb8e6' },
  { name: 'Hamster', emoji: '🐹', from: '#ffe7b3', to: '#f2b35c' },
  { name: 'Owl', emoji: '🦉', from: '#cfc3ff', to: '#7b6cf0' },
  { name: 'Penguin', emoji: '🐧', from: '#bfe9ff', to: '#4aa3df' },
  { name: 'Frog', emoji: '🐸', from: '#d4ffc2', to: '#5fc76f' },
  { name: 'Koala', emoji: '🐨', from: '#e6e6ef', to: '#9a9ab5' },
  { name: 'Tiger', emoji: '🐯', from: '#ffe0a3', to: '#ff9a3c' },
  { name: 'Otter', emoji: '🦦', from: '#f1dcc5', to: '#b98a62' },
  { name: 'Shiba', emoji: '🐕', from: '#ffe3c2', to: '#e8964f' },
  { name: 'Chick', emoji: '🐤', from: '#fff6b8', to: '#ffd23f' },
  { name: 'Axolotl', emoji: '🦎', from: '#ffd1ec', to: '#ff7fc4' },
  { name: 'Dragon', emoji: '🐲', from: '#c9ffe6', to: '#3cc79a' },
];
export function petPictures(): { name: string; url: string }[] {
  return PETS.map((p) => {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
      `<stop offset="0" stop-color="${p.from}"/><stop offset="1" stop-color="${p.to}"/></linearGradient></defs>` +
      `<rect width="128" height="128" fill="url(#g)"/><text x="64" y="70" font-size="78" text-anchor="middle" dominant-baseline="middle">${p.emoji}</text></svg>`;
    return { name: p.name, url: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}` };
  });
}

// ───────────── Characters from what you watch and read ─────────────
export interface CharacterPic {
  id: number;
  name: string;
  url: string;
  from: string;
}
/** Main characters of the titles you watched or read most recently (a few each), newest titles first. */
export async function characterPictures(limit = 10): Promise<CharacterPic[]> {
  const s = getState();
  const ids: number[] = [];
  const titles = new Map<number, string>();
  for (const h of [...s.history].sort((a, b) => b.at - a.at)) {
    if (h.mediaId > 0 && !ids.includes(h.mediaId)) {
      ids.push(h.mediaId);
      titles.set(h.mediaId, h.title);
    }
    if (ids.length >= limit) break;
  }
  if (!ids.length) return [];
  const data = await gql<{ Page: { media: { id: number; characters: { nodes: { id: number; name: { full: string | null }; image: { large: string | null } }[] } }[] } }>(
    `query ($ids: [Int]) { Page(perPage: 25) { media(id_in: $ids) { id characters(sort: [ROLE, FAVOURITES_DESC], perPage: 6) { nodes { id name { full } image { large } } } } } }`,
    { ids },
  );
  const byMedia = new Map(data.Page.media.map((m) => [m.id, m]));
  const out: CharacterPic[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    for (const c of byMedia.get(id)?.characters.nodes ?? []) {
      const url = c.image.large;
      // AniList's "no picture" placeholder isn't worth picking.
      if (!url || /default\.(jpg|png)/.test(url) || seen.has(c.id)) continue;
      seen.add(c.id);
      out.push({ id: c.id, name: c.name.full ?? 'Character', url, from: titles.get(id) ?? '' });
    }
  }
  return out;
}

// ───────────── Your own picture ─────────────
/** The longest inline picture others accept (older versions of Lumina too). */
const INLINE_MAX = 24_000;
/** A picture from this device, cut to a centred square and shrunk (small enough to sync and share). */
export async function pictureFromFile(file: File): Promise<string> {
  if (!/^image\//.test(file.type)) throw new Error('That file isn’t a picture.');
  if (file.size > 25 * 1024 * 1024) throw new Error('That picture is too big (over 25 MB).');
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('That picture couldn’t be opened.'));
      i.src = url;
    });
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error('That picture is empty.');
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d')!;
    let last = '';
    // As sharp as fits into what friends in a party accept (INLINE_MAX), never bigger than the picture itself.
    for (const size of [320, 256, 200, 160]) {
      if (size > side && size > 160) continue;
      c.width = c.height = size;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, size, size);
      for (const q of [0.88, 0.76]) {
        // WebP where supported (smaller), else JPEG.
        const webp = c.toDataURL('image/webp', q);
        last = webp.startsWith('data:image/webp') ? webp : c.toDataURL('image/jpeg', q);
        if (last.length <= INLINE_MAX) return last;
      }
    }
    return last;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Pictures that are safe to show from someone else (watch parties): web images, and small inline ones. */
export function safeAvatar(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  if (/^https:\/\//.test(v) && v.length <= 500) return v;
  if (/^data:image\/(png|jpeg|webp|svg\+xml)[;,]/.test(v) && v.length <= INLINE_MAX) return v;
  return undefined;
}
