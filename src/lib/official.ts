// Where a title can be read or watched officially, for what none of your sources or repositories has. Opened inside Lumina.
import { gql, type Media } from './anilist';

export interface Place {
  site: string;
  url: string;
}
/** They play in their own apps only: a copy protection that Lumina's browser doesn't have. */
export const LOCKED = /crunchyroll|netflix|hulu|disney|amazon|prime|hidive|hbo|\bmax\b|apple|adn|wakanim|iqiyi|funimation|paramount|peacock|hoopla|star\+|criterion/i;
const known = new Map<number, Promise<Place[]>>();

export function officialPlaces(m: Media): Promise<Place[]> {
  let p = known.get(m.id);
  if (!p) {
    p = gql<{ Media: { externalLinks?: { url: string; site: string; type: string; language?: string | null; isDisabled?: boolean }[] } }>(
      'query ($id: Int) { Media(id: $id) { externalLinks { url site type language isDisabled } } }',
      { id: m.id },
    ).then((d) => {
      const fits = (d.Media?.externalLinks ?? []).filter((l) => l.type === 'STREAMING' && !l.isDisabled && /^https?:/i.test(l.url) && !LOCKED.test(l.site) && (!l.language || /english/i.test(l.language)));
      return fits.filter((l, i) => fits.findIndex((x) => x.site === l.site) === i).slice(0, 4).map(({ site, url }) => ({ site, url }));
    });
    known.set(m.id, p);
    p.catch(() => known.delete(m.id));
  }
  return p;
}
