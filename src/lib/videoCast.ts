// Characters: a video often names who is in it ("#satorugojo", "that's Rin Nanakura") and not the show. AniList knows
// which show a character is from. And for a show that was found: who is in it, and who drew it.
import { gql, isManga, type Media } from './anilist';
import { namesOf } from './titleMatch';
import type { MediaKind } from '../state';

const key = (t: string) => t.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '').replace(/ou|oo/g, 'o').replace(/uu/g, 'u');

interface Person {
  id: number;
  name: { full: string | null; native: string | null; alternative: (string | null)[] };
  favourites: number;
  media: { nodes: { id: number; type: string; isAdult: boolean; popularity: number | null; title: Media['title']; synonyms: string[] }[] };
}
const asked = new Map<string, Person[]>();

/** The best-known characters, kept a week: hashtags ("#satorugojo") have no space, which AniList's search can't read. */
type Famous = { name: string; keys: string[]; anime?: number; manga?: number }[];
const KEY = 'lumina.popularCharacters.v1';
let loading: Promise<Famous> | null = null;
function famous(): Promise<Famous> {
  return (loading ??= (async () => {
    let old: { at: number; list: Famous } | null = null;
    try {
      old = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    } catch {
      /* damaged: asked again */
    }
    if (old && Date.now() - old.at < 7 * 86_400_000) return old.list;
    try {
      const d = await gql<Record<string, { characters: Person[] }>>(`{ ${[1, 2, 3, 4, 5].map((n) => `p${n}: Page(page: ${n}, perPage: 50) { characters(sort: FAVOURITES_DESC) { name { full alternative } media(perPage: 4, sort: POPULARITY_DESC) { nodes { id type isAdult } } } }`).join(' ')} }`, {}, { useCache: false, priority: true });
      const list = Object.values(d).flatMap((g) => g.characters).map((c) => ({ name: c.name.full ?? '', keys: wholeNames(c), anime: c.media.nodes.find((m) => m.type === 'ANIME' && !m.isAdult)?.id, manga: c.media.nodes.find((m) => m.type === 'MANGA' && !m.isAdult)?.id }));
      try {
        localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), list }));
      } catch {
        /* storage full: asked again next time */
      }
      return list;
    } catch {
      loading = null;
      return old?.list ?? [];
    }
  })());
}
/** A person's whole names, in both orders. */
function wholeNames(p: { name: { full: string | null; native?: string | null; alternative: (string | null)[] } }): string[] {
  return [p.name.full, p.name.native, ...(p.name.alternative ?? [])].filter((n): n is string => !!n && /\S\s+\S/.test(n)).flatMap((n) => [key(n), key(n.split(/\s+/).reverse().join(''))]);
}

export interface FromCharacter {
  /** The show the character is from. */
  id: number;
  name: string;
  /** How it was written. */
  said: string;
  /** Only this character is called that. A first name alone never is enough. */
  only: boolean;
}

/** Which shows these characters are from. Only someone with exactly that whole name counts. */
export async function byCharacters(names: string[], kind: MediaKind): Promise<FromCharacter[]> {
  const known = await famous();
  const sure: FromCharacter[] = [];
  names = names.filter((n) => {
    const c = known.find((x) => x.keys.includes(key(n)));
    const id = c && (kind === 'manga' ? c.manga : c.anime);
    if (id) sure.push({ id, name: c.name, said: n.trim(), only: true });
    return !id;
  });
  const list = [...new Map(names.filter((n) => key(n).length >= 4).map((n) => [key(n), n.trim()])).entries()].slice(0, 6);
  const open = list.filter(([k]) => !asked.has(k));
  if (open.length) {
    const q = `query (${open.map((_, i) => `$c${i}: String`).join(', ')}) { ${open.map((_, i) => `c${i}: Page(perPage: 6) { characters(search: $c${i}, sort: SEARCH_MATCH) { id name { full native alternative } favourites media(perPage: 6, sort: POPULARITY_DESC) { nodes { id type isAdult popularity title { romaji english native userPreferred } synonyms } } } }`).join(' ')} }`;
    const d = await gql<Record<string, { characters: Person[] }>>(q, Object.fromEntries(open.map(([, n], i) => [`c${i}`, n])), { priority: true });
    if (asked.size > 300) asked.clear();
    open.forEach(([k], i) => asked.set(k, d[`c${i}`]?.characters ?? []));
  }
  const found = list.flatMap(([k, said]) => {
    // "Gojo Satoru" and "Satoru Gojo" are the same person.
    const all = (asked.get(k) ?? []).filter((p) => wholeNames(p).includes(k)).sort((a, b) => b.favourites - a.favourites);
    const p = all[0];
    const m = p?.media.nodes.find((x) => !x.isAdult && (x.type === 'MANGA') === (kind === 'manga'));
    if (!p || !m || p.favourites < 30) return [];
    // A show can be called after someone; then it is the title that was meant, which is looked up elsewhere.
    if (namesOf(m as unknown as Media).some((n) => key(n) === k)) return [];
    return [{ id: m.id, name: p.name.full ?? said, said, only: all.length < 2 || all[1].favourites * 10 < p.favourites }];
  });
  return [...sure, ...found];
}

export interface About {
  people: { id: number; name: string; image?: string }[];
  studio: string[];
  /** How it is drawn, as far as AniList says. */
  look: string[];
}
const LOOKS = new Set(['CGI', 'Full CGI', 'Rotoscoping', 'Stop Motion', 'Achromatic', 'Puppetry', 'Noir', 'Full Color', 'Long Strip', '4-koma']);
const about = new Map<number, Promise<About>>();
/** Who is in it and who drew it, to compare with what you saw. */
export function aboutShow(m: Media): Promise<About> {
  const had = about.get(m.id);
  if (had) return had;
  const p = gql<{ Media: any }>(
    `query ($id: Int) { Media(id: $id) { characters(sort: [ROLE, FAVOURITES_DESC], perPage: 6) { nodes { id name { userPreferred } image { medium } } } studios(isMain: true) { nodes { name } } staff(sort: RELEVANCE, perPage: 3) { edges { role node { name { userPreferred } } } } } }`,
    { id: m.id },
  ).then(({ Media: d }) => ({
    people: (d.characters?.nodes ?? []).map((c: any) => ({ id: c.id, name: c.name.userPreferred, image: c.image?.medium })),
    studio: isManga(m) ? (d.staff?.edges ?? []).filter((e: any) => /art|story/i.test(e.role)).map((e: any) => e.node.name.userPreferred).slice(0, 2) : (d.studios?.nodes ?? []).map((s: any) => s.name).slice(0, 2),
    look: [...(m.tags ?? []).filter((t) => LOOKS.has(t.name) && (t.rank ?? 0) >= 60).map((t) => (t.name === 'Achromatic' ? 'black and white' : t.name)), ...(m.genres ?? []).slice(0, 3)],
  }));
  p.catch(() => about.delete(m.id));
  about.set(m.id, p);
  return p;
}
