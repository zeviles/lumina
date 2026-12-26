// What else a title is called. AniList's names are often not the ones a site uses, so when a source doesn't know them,
// other catalogues are asked: MAL-Sync (which keeps the very names anime and manga sites list a title under) and
// MyAnimeList. Only the title's public number is sent. Answers are kept for a month; new titles are asked again sooner.
import type { Media } from './anilist';
import { playableUrl } from './extensions';
import { peekNodes, peekStory, storyOf } from './seasons';
import { mainTitle, namesOf, ownNames, parseTitle, type Named } from './titleMatch';

const KEY = 'lumina.otherNames.v1';
const MAX = 400;
const DAY = 24 * 3600_000;
interface Kept {
  at: number;
  names: string[];
}
let kept: Record<string, Kept> | null = null;
function all(): Record<string, Kept> {
  if (!kept) {
    try {
      kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Kept>;
    } catch {
      kept = {};
    }
  }
  return kept;
}
function keep(id: number, names: string[]) {
  const list = all();
  delete list[id];
  list[id] = { at: Date.now(), names };
  const keys = Object.keys(list);
  if (keys.length > MAX) for (const k of keys.sort((a, b) => list[a].at - list[b].at).slice(0, keys.length - MAX)) delete list[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    /* storage full: asked again next time */
  }
}

/** Streaming services list every season under the show's name, which would pass season 1 off as season 2. */
const ONE_PAGE_PER_SHOW = /crunchyroll|netflix|hulu|disney|amazon|prime|hidive|adn/i;
async function ask(url: string): Promise<any> {
  const r = await fetch(await playableUrl(url, { 'User-Agent': 'Lumina/1.0 (anime and manga app)' }), { signal: AbortSignal.timeout(8000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}
type SitePage = { title?: string; url?: string };
const sites = new Map<string, Promise<Record<string, Record<string, SitePage>>>>();
/** What MAL-Sync knows about a title: its page on each site. Asked once. */
function sitePages(kind: string, mal: number): Promise<Record<string, Record<string, SitePage>>> {
  const key = `${kind}/${mal}`;
  let p = sites.get(key);
  if (!p) {
    p = ask(`https://api.malsync.moe/mal/${key}`).then((j) => j?.Sites ?? {});
    sites.set(key, p);
    p.catch(() => sites.delete(key));
    if (sites.size > 60) sites.delete(sites.keys().next().value!);
  }
  return p;
}
async function siteNames(kind: string, mal: number): Promise<string[]> {
  return Object.entries(await sitePages(kind, mal))
    .filter(([site]) => !ONE_PAGE_PER_SHOW.test(site))
    .flatMap(([, pages]) => Object.values(pages).map((p) => String(p?.title ?? '')));
}
/**
 * A title's own page on a manga site, so it needn't be searched there (Weeb Central's search takes 2 to 8 s). Only for
 * sites whose addresses are known to work as they are.
 */
const DIRECT: { ext: RegExp; site: string; item: (path: string) => string | undefined }[] = [
  { ext: /weeb ?central/i, site: 'Weebcentral', item: (p) => /^\/series\/[0-9A-Z]{26}/.exec(p)?.[0] },
];
export async function directPages(ext: { id: string; name: string }, m: Media): Promise<{ id: string; title: string }[]> {
  const d = DIRECT.find((x) => x.ext.test(`${ext.name} ${ext.id}`));
  if (!d || !m.idMal || m.type !== 'MANGA') return [];
  const pages = (await sitePages('manga', m.idMal).catch(() => null))?.[d.site] ?? {};
  return Object.values(pages).flatMap((p) => {
    const id = p.url && URL.canParse(p.url) ? d.item(new URL(p.url).pathname) : undefined;
    return id ? [{ id, title: String(p.title ?? '') }] : [];
  });
}
async function malNames(kind: string, mal: number): Promise<string[]> {
  const j = await ask(`https://api.jikan.moe/v4/${kind}/${mal}`);
  const d = j?.data;
  return d ? [d.title_english, d.title, ...(d.title_synonyms ?? []), ...(d.titles ?? []).map((t: { title?: string }) => t?.title)].filter(Boolean).map(String) : [];
}

const asking = new Map<number, Promise<string[]>>();
/** Asks the other catalogues (once; then from memory). Never fails: no answer is an empty list. */
export function loadOtherNames(m: Media): Promise<string[]> {
  const had = all()[m.id];
  const settled = m.status === 'FINISHED';
  if (had && Date.now() - had.at < (had.names.length ? (settled ? 30 : 7) : 1) * DAY) return Promise.resolve(had.names);
  if (!m.idMal) return Promise.resolve(had?.names ?? []);
  const running = asking.get(m.id);
  if (running) return running;
  const kind = m.type === 'MANGA' ? 'manga' : 'anime';
  const p = Promise.allSettled([siteNames(kind, m.idMal), malNames(kind, m.idMal)])
    .then((r) => {
      const own = new Set(namesOf(m).map((t) => t.toLowerCase()));
      const seen = new Set<string>();
      const names = r
        .flatMap((x) => (x.status === 'fulfilled' ? x.value : []))
        .map((t) => t.replace(/\s+/g, ' ').trim())
        .filter((t) => t.length > 1 && t.length < 200 && !own.has(t.toLowerCase()) && !seen.has(t.toLowerCase()) && !!seen.add(t.toLowerCase()))
        .slice(0, 30);
      // Nobody answered: not the same as "no other names".
      if (r.some((x) => x.status === 'fulfilled')) keep(m.id, names);
      return names.length ? names : (had?.names ?? []);
    })
    .finally(() => asking.delete(m.id));
  asking.set(m.id, p);
  return p;
}

/**
 * The show with every name known so far, for matching. Its season number, worked out from the whole series, gives names
 * too: "Dr. STONE: STONE WARS" is "Dr. STONE Season 2" on many sites.
 */
export function withOtherNames(m: Media): Media & { sequel?: boolean } {
  // Some site always lists a later season under the bare name of the show; that isn't a name of this season.
  const bare = new Set([m.title.english, m.title.romaji].flatMap((t) => (t && mainTitle(t) !== t ? [parseTitle(mainTitle(t)).joined] : [])));
  const numbered = namesOf(m).some((t) => parseTitle(t).season > 1 || parseTitle(t).tail > 1);
  const more = (all()[m.id]?.names ?? []).filter((t) => {
    const p = parseTitle(t);
    return p.season > 1 || (!bare.has(p.joined) && !(numbered && !p.tail && namesOf(m).some((n) => parseTitle(n).season > 1 && parseTitle(n).joined === p.joined)));
  });
  if (m.type !== 'MANGA') {
    const story = peekStory(m.id);
    const s = story?.seasons.find((x) => x.id === m.id);
    const n = +(/^Season (\d+)$/.exec(s?.group ?? '')?.[1] ?? 0);
    if (story && s && n && (n > 1 || (s.part ?? 1) > 1)) {
      const nodes = new Map(peekNodes(m.id).map((x) => [x.id, x]));
      const first = nodes.get(story.seasons[0].id)?.title;
      const shows = [...new Set([story.name, first?.english, first?.romaji].filter((t): t is string => !!t))];
      // "Season 4 Part 3", and where that season is called the final one, "Final Season Part 3".
      const last = story.seasons.some((x) => x.group === s.group && nodes.has(x.id) && namesOf(nodes.get(x.id)!).some((t) => parseTitle(t).final));
      const part = (s.part ?? 1) > 1 ? ` Part ${s.part}` : '';
      for (const show of shows) {
        if (n > 1) more.push(`${show} Season ${n}${part}`);
        else more.push(`${show}${part}`);
        if (last) more.push(`${show} Final Season${part}`);
      }
    }
  }
  const edges = (m as { relations?: { edges?: { relationType: string; node: { type?: string | null } }[] } }).relations?.edges ?? [];
  const seasons = m.type === 'MANGA' ? [] : (peekStory(m.id)?.seasons ?? []);
  const sequel = edges.some((e) => e.relationType === 'PREQUEL' && (e.node.type ?? 'ANIME') === (m.type ?? 'ANIME')) || seasons.findIndex((x) => x.id === m.id) > 0;
  const others = rivalsOf(m);
  const good = others?.length ? ownNames(m, more, others) : more;
  return good.length || sequel ? { ...m, sequel, synonyms: [...(m.synonyms ?? []), ...good.filter((t) => parseTitle(t).words.length)] } : m;
}

const ready = new Map<number, { from: unknown[]; names: Media; rivals: Named[] | null }>();
/** Loads the other names and, if it isn't known yet, the rest of the series (to tell its entries apart). */
export async function learnAbout(m: Media): Promise<string[]> {
  const [names] = await Promise.all([loadOtherNames(m), rivalsOf(m) ? null : storyOf(m.id).catch(() => null)]);
  return names;
}
/** Both of the below for one show, worked out once: only again when more is known about it or its series. */
export function knownAbout(m: Media): { names: Media; rivals: Named[] | null } {
  const from = [all()[m.id]?.at, peekNodes(m.id), (m as { relations?: unknown }).relations, m.title.english, m.title.romaji, m.title.native, m.synonyms, m.format, m.type, m.seasonYear];
  const had = ready.get(m.id);
  if (had && from.every((x, i) => x === had.from[i])) return had;
  const now = { from, names: withOtherNames(m), rivals: rivalsOf(m) };
  ready.set(m.id, now);
  if (ready.size > 60) ready.delete(ready.keys().next().value!);
  return now;
}

/** The other entries of the same series, whose titles are not this one's; null when they aren't known yet. */
export function rivalsOf(m: Media): Named[] | null {
  const kind = m.type === 'MANGA' ? 'MANGA' : 'ANIME';
  const edges = (m as { relations?: { edges?: { node: Named & { id: number } }[] } }).relations?.edges;
  const nodes = peekNodes(m.id);
  if (!edges && !nodes.length) return null;
  const out = new Map<number, Named>();
  for (const n of [...nodes, ...(edges ?? []).map((e) => e.node)]) if ((n.type ?? kind) === kind && n.id !== m.id && n.format !== 'NOVEL' && n.format !== 'MUSIC') out.set(n.id, n as Named);
  return [...out.values()];
}
