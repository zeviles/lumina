// Seasons of a show: AniList keeps every season as its own entry ("One Punch Man", "One Punch Man Season 2", …)
// linked by PREQUEL / SEQUEL relations. This follows those links through the TV seasons so the anime page can
// show one "Season 1 · Season 2 · …" picker instead of separate titles.
import { gql, titleOf, type Media } from './anilist';

export interface Season {
  id: number;
  /** "Season 1", "Season 3 Part 2", "Final Season"… */
  label: string;
  title: string;
  year?: number | null;
  episodes?: number | null;
  status?: string | null;
  isAdult?: boolean;
}

/** Formats that count as a season (movies, OVAs and specials stay under "Related"). */
const SEASON_FORMATS = new Set(['TV', 'TV_SHORT', 'ONA']);
const MAX_SEASONS = 16;

type Node = Pick<Media, 'id' | 'title'> & {
  format?: string | null;
  type?: string | null;
  seasonYear?: number | null;
  episodes?: number | null;
  status?: string | null;
  isAdult?: boolean;
  startDate?: { year?: number | null } | null;
  relations?: { edges: { relationType: string; node: { id: number; format?: string | null; type?: string | null } }[] };
};

const FIELDS = `id format type seasonYear episodes status isAdult startDate { year }
  title { romaji english native userPreferred }
  relations { edges { relationType(version: 2) node { id format type } } }`;

const nodes = new Map<number, Promise<Node | null>>();
function node(id: number): Promise<Node | null> {
  let p = nodes.get(id);
  if (!p) {
    p = gql<{ Media: Node | null }>(`query ($id: Int) { Media(id: $id) { ${FIELDS} } }`, { id }).then(
      (d) => d.Media,
      () => {
        nodes.delete(id); // try again next time
        return null;
      },
    );
    nodes.set(id, p);
  }
  return p;
}

const isSeason = (n?: { format?: string | null; type?: string | null } | null) => !!n && n.type !== 'MANGA' && SEASON_FORMATS.has(n.format ?? '');
const next = (n: Node, rel: 'PREQUEL' | 'SEQUEL') => n.relations?.edges.find((e) => e.relationType === rel && isSeason(e.node))?.node.id;

/** Chains found so far, by every id in them (each season of a show shares one lookup). */
const chains = new Map<number, Promise<Season[]>>();
const STORE_KEY = 'lumina.seasons.v1';
const DAY = 24 * 3600_000;
function stored(): Record<string, { at: number; seasons: Season[] }> {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
  } catch {
    return {};
  }
}

/** The seasons of the show `id` belongs to, oldest first. One entry (or none) means there's nothing to pick. */
export function seasonsOf(id: number): Promise<Season[]> {
  const hit = chains.get(id);
  if (hit) return hit;
  const saved = stored()[id];
  if (saved && Date.now() - saved.at < DAY && saved.seasons.some((s) => s.id === id)) {
    const p = Promise.resolve(saved.seasons);
    for (const s of saved.seasons) chains.set(s.id, p);
    return p;
  }
  const p = build(id);
  chains.set(id, p);
  void p.then((seasons) => {
    for (const s of seasons) chains.set(s.id, p);
    if (seasons.length > 1) {
      const all = stored();
      for (const k of Object.keys(all)) if (Date.now() - all[k].at > DAY) delete all[k];
      for (const s of seasons) all[s.id] = { at: Date.now(), seasons };
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(all));
      } catch {
        /* storage full: it is only a cache */
      }
    }
  });
  p.catch(() => chains.delete(id));
  return p;
}

async function build(id: number): Promise<Season[]> {
  const start = await node(id);
  if (!start || !isSeason(start)) return [];
  const seen = new Set([start.id]);
  const before: Node[] = [];
  let cur: Node | null = start;
  while (cur && before.length < MAX_SEASONS) {
    const pid = next(cur, 'PREQUEL');
    if (!pid || seen.has(pid)) break;
    seen.add(pid);
    cur = await node(pid);
    if (cur) before.unshift(cur);
  }
  const after: Node[] = [];
  cur = start;
  while (cur && before.length + after.length < MAX_SEASONS) {
    const sid = next(cur, 'SEQUEL');
    if (!sid || seen.has(sid)) break;
    seen.add(sid);
    cur = await node(sid);
    if (cur) after.push(cur);
  }
  return label([...before, start, ...after]);
}

/** "Season 1", "Season 2"… or the part of the title that names it ("Season 3 Part 2", "The Final Season"). */
function label(list: Node[]): Season[] {
  const base = (titleOf(list[0]) || '').trim();
  return list.map((n, i) => {
    const title = titleOf(n) || '';
    let rest = base && title.toLowerCase().startsWith(base.toLowerCase()) ? title.slice(base.length) : '';
    rest = rest.replace(/^[\s:–—\-.]+/, '').trim();
    const named = /^(the\s+)?(final\s+season|season\s*\d+|\d+(st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+)/i.exec(rest);
    const seasonLabel = named ? rest.split(/[:–—]/)[0].trim() : `Season ${i + 1}`;
    return {
      id: n.id,
      label: seasonLabel.length > 28 ? `Season ${i + 1}` : seasonLabel,
      title,
      year: n.seasonYear ?? n.startDate?.year ?? null,
      episodes: n.episodes ?? null,
      status: n.status ?? null,
      isAdult: n.isAdult,
    };
  });
}
