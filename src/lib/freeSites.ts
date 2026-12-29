// Official anime sites, and which shows they have. They play in Lumina's browser. FREE_SITES are only the ones with a
// tile of their own; a show's links come from AniList, so a site it adds later appears by itself.
// Only add a site that may show what it shows, and that plays without copy protection.
import { CARD_FIELDS, gql, visible, type Media } from './anilist';
import { LOCKED, type Place } from './official';

export interface FreeSite {
  name: string;
  about: string;
  home: string;
  /** Its own search, for this title. */
  find: (q: string) => string;
}

const channel = (name: string, handle: string, about: string): FreeSite => ({
  name,
  about,
  home: `https://www.youtube.com/@${handle}/playlists`,
  find: (q) => `https://www.youtube.com/@${handle}/search?query=${encodeURIComponent(q)}`,
});

export const FREE_SITES: FreeSite[] = [
  channel('Muse Asia', 'MuseAsia', 'YouTube · mostly for Asia'),
  channel('Ani-One Asia', 'AniOneAsia', 'YouTube · mostly for Asia'),
  channel('Muse India', 'MuseIndiaChannel', 'YouTube · mostly for South Asia'),
  channel('Tropics Anime Asia', 'TropicsAnimeAsia', 'YouTube · mostly for Asia'),
  channel('Gundam Channel', 'GundamInfo', 'YouTube · Gundam'),
  channel('RetroCrush on YouTube', 'retrocrush', 'YouTube · classics'),
  { name: 'RetroCrush', about: 'Classic anime, with ads', home: 'https://www.retrocrush.tv/', find: (q) => `https://www.retrocrush.tv/find?q=${encodeURIComponent(q)}` },
  { name: 'iQIYI', about: 'Some episodes need VIP', home: 'https://www.iq.com/anime', find: (q) => `https://www.iq.com/search?query=${encodeURIComponent(q)}` },
  { name: 'Bilibili TV', about: 'Some episodes need Premium', home: 'https://www.bilibili.tv/en/anime', find: (q) => `https://www.bilibili.tv/en/search-result?q=${encodeURIComponent(q)}` },
];

/** Known to have free episodes: listed first. */
const FREE = /^(youtube|bilibili tv|retrocrush|iq)$/i;
const nameOf = (site: string) => (site === 'iQ' ? 'iQIYI' : site);

export interface FreeShow {
  media: Media;
  places: Place[];
}
interface Link {
  url: string;
  site: string;
  type: string;
  notes?: string | null;
  isDisabled?: boolean | null;
}

export function freePlaces(links: Link[] | null | undefined): Place[] {
  const fits = (links ?? []).filter((l) => l.type === 'STREAMING' && !l.isDisabled && /^https?:/i.test(l.url) && !LOCKED.test(l.site));
  return fits
    .filter((l, i) => fits.findIndex((x) => x.url === l.url) === i)
    .sort((a, b) => Number(FREE.test(b.site)) - Number(FREE.test(a.site)))
    .slice(0, 8)
    .map((l) => ({ site: l.notes ? `${nameOf(l.site)} (${l.notes})` : nameOf(l.site), url: l.url.replace(/^http:/i, 'https:') }));
}

/** The official pages of one title that can play in Lumina. */
export async function freeFor(id: number): Promise<Place[]> {
  const d = await gql<{ Media: { externalLinks?: Link[] | null } | null }>('query ($id: Int) { Media(id: $id) { externalLinks { url site type notes isDisabled } } }', { id });
  return freePlaces(d.Media?.externalLinks);
}

/** Shows by this name that have an official page that can play in Lumina. */
export async function findFree(search: string): Promise<FreeShow[]> {
  const d = await gql<{ Page: { media: (Media & { externalLinks?: Link[] | null })[] } }>(
    `query ($search: String) { Page(perPage: 25) { media(type: ANIME, search: $search, sort: SEARCH_MATCH) { ${CARD_FIELDS} externalLinks { url site type notes isDisabled } } } }`,
    { search },
    { priority: true },
  );
  return d.Page.media
    .filter(visible)
    .map((media) => ({ media, places: freePlaces(media.externalLinks) }))
    .filter((s) => s.places.length);
}
