// Characters: a video often names who is in it ("#satorugojo", "that's Rin Nanakura") and not the show. AniList knows
// which show a character is from. And for a show that was found: who is in it, and who drew it.
import { CARD_FIELDS, gql, gqlSoon, isManga, type Media } from './anilist';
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
      const d = await gqlSoon<Record<string, { characters: Person[] }>>(`{ ${[1, 2, 3, 4, 5].map((n) => `p${n}: Page(page: ${n}, perPage: 50) { characters(sort: FAVOURITES_DESC) { name { full alternative } media(perPage: 4, sort: POPULARITY_DESC) { nodes { id type isAdult } } } }`).join(' ')} }`, {}, { useCache: false });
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
export const readyCast = () => famous();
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
  const list = [...new Map(names.filter((n) => key(n).length >= 4).map((n) => [key(n), n.trim()])).entries()].slice(0, 8);
  const open = list.filter(([k]) => !asked.has(k));
  if (open.length) {
    const q = `query (${open.map((_, i) => `$c${i}: String`).join(', ')}) { ${open.map((_, i) => `c${i}: Page(perPage: 6) { characters(search: $c${i}, sort: SEARCH_MATCH) { id name { full native alternative } favourites media(perPage: 6, sort: POPULARITY_DESC) { nodes { id type isAdult popularity title { romaji english native userPreferred } synonyms } } } }`).join(' ')} }`;
    const d = await gqlSoon<Record<string, { characters: Person[] }>>(q, Object.fromEntries(open.map(([, n], i) => [`c${i}`, n])));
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

const surnames = new Map<string, { name: string; shows: { id: number; episodes: number | null; popularity: number }[] }[]>();
/** "Sonozaki-san?": everyone called that and what they are in. A hint at most, many share a surname. */
export async function bySurname(said: string[], kind: MediaKind) {
  const list = [...new Map(said.map((n) => [key(n), n])).entries()].slice(0, 4);
  const open = list.filter(([k]) => !surnames.has(`${kind} ${k}`));
  if (open.length) {
    const d = await gqlSoon<Record<string, { characters: { name: { full: string | null; first: string | null; last: string | null }; favourites: number; media: { nodes: { id: number; isAdult: boolean; episodes: number | null; popularity: number | null }[] } }[] }>>(
      `query (${open.map((_, i) => `$c${i}: String`).join(', ')}) { ${open.map((_, i) => `c${i}: Page(perPage: 25) { characters(search: $c${i}, sort: SEARCH_MATCH) { name { full first last } favourites media(perPage: 4, sort: POPULARITY_DESC, type: ${kind === 'manga' ? 'MANGA' : 'ANIME'}) { nodes { id isAdult episodes popularity } } } }`).join(' ')} }`,
      Object.fromEntries(open.map(([, n], i) => [`c${i}`, n])),
    );
    if (surnames.size > 300) surnames.clear();
    open.forEach(([k], i) =>
      surnames.set(`${kind} ${k}`, (d[`c${i}`]?.characters ?? []).filter((c) => [c.name.last, c.name.first].some((n) => n && key(n) === k)).map((c) => ({ name: c.name.full ?? '', shows: c.media.nodes.filter((m) => !m.isAdult).map((m) => ({ id: m.id, episodes: m.episodes, popularity: m.popularity ?? 0 })) }))),
    );
  }
  return list.map(([k, n]) => ({ said: n, people: surnames.get(`${kind} ${k}`) ?? [] }));
}

export interface About {
  people: { id: number; name: string; image?: string }[];
  studio: string[];
  /** How it is drawn, as far as AniList says. */
  look: string[];
  /** What people who liked it recommend. */
  alike: Media[];
}
const LOOKS = new Set(['CGI', 'Full CGI', 'Rotoscoping', 'Stop Motion', 'Achromatic', 'Puppetry', 'Noir', 'Full Color', 'Long Strip', '4-koma']);
const about = new Map<number, Promise<About>>();
/** Who is in it and who drew it, to compare with what you saw. */
export function aboutShow(m: Media): Promise<About> {
  const had = about.get(m.id);
  if (had) return had;
  const p = gql<{ Media: any }>(
    `query ($id: Int) { Media(id: $id) { characters(sort: [ROLE, FAVOURITES_DESC], perPage: 6) { nodes { id name { userPreferred } image { medium } } } studios(isMain: true) { nodes { name } } staff(sort: RELEVANCE, perPage: 3) { edges { role node { name { userPreferred } } } } recommendations(sort: RATING_DESC, perPage: 8) { nodes { mediaRecommendation { ${CARD_FIELDS} } } } } }`,
    { id: m.id },
  ).then(({ Media: d }) => ({
    people: (d.characters?.nodes ?? []).map((c: any) => ({ id: c.id, name: c.name.userPreferred, image: c.image?.medium })),
    studio: isManga(m) ? (d.staff?.edges ?? []).filter((e: any) => /art|story/i.test(e.role)).map((e: any) => e.node.name.userPreferred).slice(0, 2) : (d.studios?.nodes ?? []).map((s: any) => s.name).slice(0, 2),
    look: [...(m.tags ?? []).filter((t) => LOOKS.has(t.name) && (t.rank ?? 0) >= 60).map((t) => (t.name === 'Achromatic' ? 'black and white' : t.name)), ...(m.genres ?? []).slice(0, 3)],
    alike: (d.recommendations?.nodes ?? []).map((n: any) => n.mediaRecommendation).filter((x: Media | null) => x && !x.isAdult && isManga(x) === isManga(m)),
  }));
  p.catch(() => about.delete(m.id));
  about.set(m.id, p);
  return p;
}

// ───────────── Checking a show against the video ─────────────
export interface Cast {
  people: string[];
  studio: string[];
}
const casts = new Map<number, Cast>();
/** Who is in these shows and who made them: one question for all of them, asked once. */
export async function castOf(ids: number[]): Promise<Map<number, Cast>> {
  const ask = ids.filter((id) => !casts.has(id));
  if (ask.length) {
    const d = await gqlSoon<Record<string, any>>(
      `{ ${ask.map((id) => `m${id}: Media(id: ${id}) { characters(sort: [ROLE, FAVOURITES_DESC], perPage: 20) { nodes { name { full } } } studios(isMain: true) { nodes { name } } }`).join(' ')} }`,
    );
    if (casts.size > 500) casts.clear();
    for (const id of ask) casts.set(id, { people: (d[`m${id}`]?.characters?.nodes ?? []).map((n: any) => n.name.full).filter(Boolean), studio: (d[`m${id}`]?.studios?.nodes ?? []).map((n: any) => n.name) });
  }
  return new Map(ids.flatMap((id) => (casts.has(id) ? [[id, casts.get(id)!] as const] : [])));
}

/** The words of texts, for looking up names in them. */
const wordsOf = (texts: string[]) => {
  const all = new Set<string>();
  for (const t of texts) {
    const w = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(key);
    w.forEach((x, i) => (all.add(x), i && all.add(w[i - 1] + x)));
  }
  return all;
};
/** Which of these people are named: by their whole name, or by a first or last name nobody takes for a word. */
export function namedIn(people: string[], texts: string[], ordinary: (k: string) => boolean, not: Set<string> = new Set()): string[] {
  const has = wordsOf(texts);
  const parts = people.map((p) => p.split(/\s+/).map(key));
  // A family name several of them have says nothing about which one.
  const alone = (w: string) => w.length >= 4 && !ordinary(w) && !not.has(w) && parts.filter((p) => p.includes(w)).length === 1;
  return people.filter((_, i) => (parts[i].length > 1 && (has.has(parts[i].join('')) || has.has([...parts[i]].reverse().join('')))) || parts[i].some((w) => alone(w) && has.has(w)));
}
/** Very well-known characters that are named, also by one name ("gojo"): good for a guess, not more. */
export async function familiar(texts: string[], ordinary: (k: string) => boolean): Promise<Famous> {
  const all = await famous();
  const has = wordsOf(texts);
  const parts = all.map((c) => c.name.split(/\s+/).map(key));
  const times = new Map<string, number>();
  for (const w of parts.flat()) times.set(w, (times.get(w) ?? 0) + 1);
  return all.filter((c, i) => c.keys.some((k) => has.has(k)) || parts[i].some((w) => w.length >= 4 && times.get(w) === 1 && !ordinary(w) && has.has(w))).slice(0, 8);
}

/** "6. Itachi" in a ranking of characters: rows that are the name of a very well-known one, whole or by the one name only they have. */
export async function ranked(rows: string[], kind: MediaKind): Promise<{ id: number; name: string }[]> {
  const all = await famous();
  const times = new Map<string, number>();
  for (const c of all) for (const w of new Set(c.name.split(/\s+/).map(key))) times.set(w, (times.get(w) ?? 0) + 1);
  const said = new Set(rows.map(key).filter((k) => k.length >= 4));
  return all.flatMap((c) => {
    const id = kind === 'manga' ? c.manga : c.anime;
    return id && (c.keys.some((k) => said.has(k)) || c.name.split(/\s+/).map(key).some((w) => times.get(w) === 1 && said.has(w))) ? [{ id, name: c.name }] : [];
  });
}

const themes = new Map<number, Promise<string[]>>();
/** The site doesn't answer: not waited for again for a while. */
let noThemes = 0;
/** Openings and endings of a show, as MyAnimeList writes them down: `1: "Gurenge" by LiSA (eps 1-19)`. */
function themesOf(mal: number): Promise<string[]> {
  if (Date.now() < noThemes) return Promise.reject(new Error('Not there right now.'));
  let p = themes.get(mal);
  if (!p) {
    p = fetch(`https://api.jikan.moe/v4/anime/${mal}/themes`, { signal: AbortSignal.timeout(2500) }).then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      const d = (await r.json()).data ?? {};
      return [...(d.openings ?? []), ...(d.endings ?? [])].map(String);
    });
    p.catch(() => (themes.delete(mal), (noThemes = Date.now() + 600_000)));
    if (themes.size > 200) themes.clear();
    themes.set(mal, p);
  }
  return p;
}
/** Whose opening or ending the music of a video is. */
export async function songIn(song: { title: string; by: string }, shows: Media[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  // "Gurenge (TV Size)", "Gurenge - LiSA"
  const title = key(song.title.replace(/\s*[([].*$/, '').split(/\s+[-–|]\s+/)[0]);
  const by = key(song.by);
  if (title.length < 3) return out;
  await Promise.all(
    shows.filter((m) => m.idMal && !isManga(m)).slice(0, 3).map(async (m) => {
      for (const t of await themesOf(m.idMal!).catch((): string[] => [])) {
        const name = t.match(/"([^"]+)"/)?.[1] ?? '';
        const who = key(t.split(/"\s*by\s+/i)[1]?.replace(/\s*\(ep.*$/i, '') ?? '');
        // A short song title is called like many others: who sings it has to fit as well.
        const same = name.split(/\s*[()]\s*/).some((n) => key(n) === title);
        if (same && (title.length >= 9 || (by.length >= 3 && who && (who.includes(by) || by.includes(who))))) out.set(m.id, name);
      }
    }),
  );
  return out;
}
