// Loads a whole series from AniList (see story.ts for how it's put together). AniList keeps every season, film
// and special as its own entry; one request gets the entry with two steps of links around it plus everything with
// the same name, which is usually the whole series at once.
import { gql, peekMedia, titleOf, type Media } from './anilist';
import { getState } from '../state';
import { buildStory, chainLinks, kindOf, kinOf, mainOf, nextInStory, parentOf, unlinked, type Kin, type Season, type Story, type StoryNode, type StoryTitle } from './story';

export type { Kin, Season, Story, StoryEntry } from './story';
export { nextInStory };

const FIELDS = `id type format status isAdult duration episodes chapters seasonYear popularity countryOfOrigin startDate { year month day } synonyms
  title { romaji english native userPreferred } coverImage { large }`;
const LINKS = (inner: string) => `relations { edges { relationType(version: 2) node { ${inner} } } }`;
const BY_ID = `media(id_in: $ids) { ${FIELDS} ${LINKS(`${FIELDS} ${LINKS(FIELDS)}`)} }`;
const BY_NAME = (type: string) => `named: Page(perPage: 25) { media(search: $name, type: ${type}) { ${FIELDS} ${LINKS(FIELDS)} } }`;

const HOUR = 3600_000;
const FRESH = 8 * HOUR;
const STORE_KEY = 'lumina.story.v1';
const STORE_MAX = 50;
interface Kept {
  at: number;
  /** Entries this answers for. A spin-off with seasons of its own is listed in `nodes` but has its own record. */
  ids: number[];
  nodes: StoryNode[];
  /** Entry id → its links, as [type, id]. */
  links: Record<number, [string, number][]>;
  /** What else belongs to it (see Story.kin). Records from before 1.0.25 don't have it: asked again when used. */
  kin?: Kin[];
  /** Entry id → the main comic it hangs off. */
  up?: Record<number, number>;
}

// Entries with their links, kept for every series opened. Read once, then in memory.
let kept: Kept[] | null = null;
const all = (): Kept[] => {
  if (!kept) {
    try {
      kept = JSON.parse(localStorage.getItem(STORE_KEY) || '[]') as Kept[];
      localStorage.removeItem('lumina.seasons.v2');
    } catch {
      kept = [];
    }
  }
  return kept;
};
function keep(k: Kept) {
  const ids = new Set(k.ids);
  kept = [k, ...all().filter((x) => !x.ids.some((i) => ids.has(i)))].slice(0, STORE_MAX);
  for (let n = kept.length; n > 0; n = Math.floor(n / 2)) {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(kept.slice(0, n)));
      return;
    } catch {
      /* storage full: keep fewer */
    }
  }
}

const name = (t: StoryTitle) => titleOf({ title: t } as Pick<Media, 'title'>);
const recordOf = (id: number) => all().find((x) => x.ids.includes(id));
const worked = new WeakMap<Kept, Map<string, Story | null>>();
/** Worked out once for a loaded series: it's asked for dozens of times while a page opens. */
function storyFrom(k: Kept, id: number): Story | null {
  const key = `${id}|${getState().settings.titleLang}`;
  let done = worked.get(k);
  if (!done) worked.set(k, (done = new Map()));
  let s = done.get(key);
  if (s === undefined) done.set(key, (s = workOut(k, id)));
  return s;
}
function workOut(k: Kept, id: number): Story | null {
  const bare = new Map(k.nodes.map((n) => [n.id, n]));
  const nodes = new Map<number, StoryNode>();
  for (const n of k.nodes) {
    const edges = (k.links[n.id] ?? []).flatMap(([relationType, to]) => (bare.has(to) ? [{ relationType, node: bare.get(to)! }] : []));
    nodes.set(n.id, { ...n, relations: { edges } });
  }
  const s = buildStory(nodes, id, name);
  return s && { ...s, kin: k.kin, parent: k.up?.[id] };
}

/** Every entry of the series with all its names, as far as it has been loaded. */
export const peekNodes = (id: number): StoryNode[] => recordOf(id)?.nodes ?? NONE;
const NONE: StoryNode[] = [];
/** What's known without asking AniList, for showing at once. */
export function peekStory(id: number): Story | null {
  const k = recordOf(id);
  return k ? storyFrom(k, id) : null;
}

const loading = new Map<number, Promise<Kept>>();
const MAX_NODES = 90;

async function load(id: number): Promise<Kept> {
  const nodes = new Map<number, StoryNode>();
  const found: StoryNode[] = [];
  /** Entries only seen at the end of a link have no links of their own yet, so they don't count as loaded. */
  const take = (n: StoryNode) => {
    if (n.relations && !nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of n.relations?.edges ?? []) if (e.node.relations) take(e.node);
  };
  const ask = async (ids: number[], search?: { name: string; type: string }) => {
    const q = `query ($ids: [Int]${search ? ', $name: String' : ''}) { byId: Page(perPage: 50) { ${BY_ID} } ${search ? BY_NAME(search.type) : ''} }`;
    const d = await gql<{ byId: { media: StoryNode[] }; named?: { media: StoryNode[] } }>(q, { ids, ...(search ? { name: search.name } : {}) }, { priority: true });
    d.byId.media.forEach(take);
    if (d.named) {
      found.push(...d.named.media);
      d.named.media.forEach(take);
    }
  };
  const seen = peekMedia(id);
  await ask([id], seen ? { name: shortName(seen.title), type: seen.type === 'MANGA' ? 'MANGA' : 'ANIME' } : undefined);
  if (!nodes.has(id)) throw new Error('AniList has no such title');
  let from = id;
  const reach = (): { missing: number[]; seasons: boolean; parent?: number } => {
    const seenIds = new Set<number>();
    const todo = [from];
    const missing: number[] = [];
    let seasons = false;
    let parent: number | undefined;
    while (todo.length && seenIds.size < MAX_NODES) {
      const x = todo.pop()!;
      if (seenIds.has(x)) continue;
      seenIds.add(x);
      const n = nodes.get(x);
      if (!n) {
        missing.push(x);
        continue;
      }
      if (kindOf(n) === 'manga' || ['TV', 'TV_SHORT', 'ONA'].includes(n.format ?? '')) seasons = true;
      parent ??= parentOf(n);
      todo.push(...chainLinks(n));
    }
    return { missing, seasons, parent };
  };
  for (let round = 0; round < 12; round++) {
    const r = reach();
    if (r.missing.length) {
      await ask(r.missing.slice(0, 25));
      // An entry AniList won't show (hidden, deleted) can't be followed.
      for (const x of r.missing.slice(0, 25)) if (!nodes.has(x)) nodes.set(x, { id: x, format: 'MUSIC', title: {}, relations: { edges: [] } });
    } else if (!r.seasons && r.parent && from === id) from = r.parent;
    else break;
  }
  let story = buildStory(nodes, id, name);
  // A brand-new season isn't always linked yet: it's recognised by its name and number.
  const extra = story ? unlinked(nodes, story, found) : [];
  if (story && extra.length && story.seasons.length) {
    const last = nodes.get(story.seasons[story.seasons.length - 1].id)!;
    for (const n of extra) {
      last.relations = { edges: [...(last.relations?.edges ?? []), { relationType: 'SEQUEL', node: n }] };
      nodes.set(n.id, { ...n, relations: { edges: [...(n.relations?.edges ?? []), { relationType: 'PREQUEL', node: last }] } });
    }
    story = buildStory(nodes, id, name);
  }
  // Every entry once, with its links as ids, so a long series takes little room.
  const wanted = new Set([id, ...(story?.entries ?? []).map((e) => e.id)]);
  const out: Kept = { at: Date.now(), ids: [id], nodes: [], links: {} };
  const put = new Set<number>();
  const add = (n: StoryNode) => {
    if (!wanted.has(n.id) || put.has(n.id)) return;
    put.add(n.id);
    const { relations: _links, ...bare } = n;
    out.nodes.push(bare);
  };
  for (const n of nodes.values()) {
    add(n);
    if (!wanted.has(n.id)) continue;
    const edges = (n.relations?.edges ?? []).filter((e) => wanted.has(e.node.id));
    edges.forEach((e) => add(e.node));
    out.links[n.id] = edges.map((e) => [e.relationType, e.node.id]);
    if (n.id !== id && buildStory(nodes, n.id, name)?.seasons[0]?.id === (story?.seasons[0]?.id ?? 0) && story?.seasons.length) out.ids.push(n.id);
  }
  if (story) out.kin = kinOf(nodes, story);
  for (const x of out.ids) {
    const up = mainOf(nodes, x);
    if (up && !out.ids.includes(up)) (out.up ??= {})[x] = up;
  }
  return out;
}
/** The show's name as far as its first subtitle or season, to find the rest of the series by. */
function shortName(t: StoryTitle): string {
  const full = t.romaji || t.english || t.native || '';
  const short = full
    .split(/:\s|\s[-–—~]\s?/)[0]
    .replace(/\s+(?:season|part|cour)\s*\d+.*$/i, '')
    .replace(/\s+\d+(?:st|nd|rd|th)\s+season.*$/i, '')
    .replace(/\s+(?:II|III|IV|V|VI|VII|VIII|IX|[2-9])$/, '')
    .trim();
  return short.length >= 3 ? short : full;
}

/**
 * The series `id` belongs to. Answers from this device when it can; an answer more than a few hours old is checked
 * again behind it and handed to `onFresh`, so a season announced today shows up without waiting or updating.
 */
export async function storyOf(id: number, onFresh?: (s: Story) => void): Promise<Story | null> {
  if (id <= 0) return null;
  const k = recordOf(id);
  const fetchIt = () => {
    let p = loading.get(id);
    if (!p) {
      p = load(id).then((got) => (keep(got), got));
      loading.set(id, p);
      p.finally(() => loading.delete(id)).catch(() => {});
    }
    return p.then((got) => storyFrom(got, id));
  };
  if (!k) return fetchIt();
  if (Date.now() - k.at > FRESH || !k.kin) void fetchIt().then((s) => s && onFresh?.(s), () => {});
  return storyFrom(k, id);
}

/** The seasons of the show `id` belongs to, oldest first. One entry (or none) means there's nothing to pick. */
export const seasonsOf = (id: number): Promise<Season[]> => storyOf(id).then((s) => s?.seasons ?? []);
