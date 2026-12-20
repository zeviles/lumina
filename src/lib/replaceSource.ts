// A source that is blocked or gone: finds another of the same kind that really works, by using it. Your other
// installed sources first, then the extensions in your repositories (trial-installed, removed again unless kept).
import { getState } from '../state';
import type { ExtMeta } from '../types';
import { parseTitle } from './titleMatch';
import { callIsMetadataOnly, latestPage, playableUrl, popularPage, rankStreams, sortStreams, sourceChapters, sourceDown, sourceEpisodes, sourcePages, sourceStreams, supports, usableExtensions, withoutChecks } from './extensions';
import { reallyPlays } from './playCheck';
import { availableMap, refreshRepos } from './repos';
import { addTrial, dropTrial, firstHit } from './sourceFinder';

export interface Replacement {
  /** As installed (what goes into your extension list if you keep it). */
  ext: ExtMeta;
  /** Already one of your sources: nothing to install. */
  mine: boolean;
  /** The title that was opened to check it. */
  title: string;
}
export interface FindState {
  alive: () => boolean;
  /** Ones that failed or were already offered: not tried again. */
  skip: Set<string>;
  onTry: (e: ExtMeta, tried: number, of: number) => void;
}

const MAX_TRIES = 60;
const AT_ONCE = 3;
const LIMIT_MS = 75_000;

/** "nHentai.com (unoriginal)" and "NHentai" are the same thing to a reader. */
const plainName = (e: ExtMeta) => parseTitle(e.name.replace(/\(.*?\)/g, '').replace(/\.(com|net|org|to|tv|me|io|xxx|cc)\b/gi, '')).joined;
const anyLang = (l: string) => l === 'all' || l === 'multi';

/** How alike two extensions are (lower is closer), or null when one can't stand in for the other. */
export function closeness(bad: ExtMeta, e: ExtMeta): number | null {
  const kinds = (['anime', 'manga'] as const).filter((k) => supports(bad, k) && supports(e, k));
  if (e.id === bad.id || !kinds.length || !!e.nsfw !== !!bad.nsfw || callIsMetadataOnly(e.id)) return null;
  const lang = e.lang === bad.lang ? 0 : anyLang(e.lang) || (anyLang(bad.lang) && e.lang === 'en') ? 1 : e.lang === 'en' ? 2 : null;
  if (lang == null) return null;
  return (plainName(e) === plainName(bad) ? 0 : 10) + lang;
}

async function pageLoads(url: string, headers?: Record<string, string>) {
  const r = await fetch(await playableUrl(url, headers), { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) return false;
  const img = await createImageBitmap(await r.blob());
  const ok = img.width > 50;
  img.close();
  return ok;
}

/** Uses the source like you would: its list, a title, and then a video that plays or a page that loads. */
async function reallyWorks(e: ExtMeta, kind: 'anime' | 'manga', alive: () => boolean): Promise<string | null> {
  const page = await popularPage(e.id).catch(() => null);
  const items = page?.items.length ? page.items : (await latestPage(e.id)).items;
  for (const it of items.slice(0, 3)) {
    if (!alive()) return null;
    try {
      if (kind === 'manga') {
        const ch = (await sourceChapters(e.id, it.id))[0];
        const p = ch && (await sourcePages(e.id, ch.id))[0];
        if (p && (await pageLoads(p.url, p.headers))) return it.title;
      } else {
        const { audio } = getState().settings;
        const ep = (await sourceEpisodes(e.id, it.id, audio))[0];
        const streams = ep ? await sourceStreams(e.id, ep.id, audio) : [];
        if (!streams.length) continue;
        const rank = await rankStreams(sortStreams(streams, audio));
        // Downloading isn't watching: one of the best three has to show a moving picture.
        for (const s of rank.streams.slice(0, Math.min(3, rank.played))) if (alive() && (await reallyPlays(s))) return it.title;
      }
    } catch {
      /* the next title */
    }
  }
  return null;
}

const within = <T>(p: Promise<T>): Promise<T | null> => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), LIMIT_MS))]);

/** Goes through similar sources, closest first, until one works. Null when none did (or you stopped it). */
export function findReplacement(bad: ExtMeta, st: FindState): Promise<Replacement | null> {
  return withoutChecks(async () => {
    const s = getState();
    const kind = supports(bad, 'manga') && !supports(bad, 'anime') ? 'manga' : 'anime';
    const ranked = (list: ExtMeta[]) =>
      list
        .map((e) => ({ e, c: closeness(bad, e) }))
        .filter((x): x is { e: ExtMeta; c: number } => x.c != null && !st.skip.has(x.e.id))
        .sort((a, b) => a.c - b.c || a.e.name.localeCompare(b.e.name))
        .map((x) => x.e);
    let tried = 0;
    let of = 0;
    let found = false;
    const going = () => st.alive() && !found;

    const mine = ranked(usableExtensions(s.installed, s.settings.showAdult)).filter((e) => !sourceDown(e.id));
    const repos = ranked([...availableMap(await refreshRepos().catch(() => null)).values()].filter((e) => !s.installed[e.id] && (s.settings.showAdult || !e.nsfw))).slice(0, MAX_TRIES);
    of = mine.length + repos.length;

    const run = (list: ExtMeta[]) =>
      firstHit<Replacement>(
        list.map((meta) => async () => {
          if (!going()) return null;
          const own = !!s.installed[meta.id];
          st.onTry(meta, ++tried, of);
          let ext: ExtMeta | undefined = meta;
          let title: string | null = null;
          try {
            if (!own) {
              addTrial(meta.id);
              ext = (await window.lumina.ext.install(meta))[meta.id];
            }
            title = ext && going() ? await within(reallyWorks(ext, kind, going)) : null;
          } catch {
            /* doesn't install, doesn't answer: the next one */
          }
          // Stopped halfway isn't a verdict: it may be tried again later.
          if (going()) st.skip.add(meta.id);
          if (ext && title && going()) {
            found = true;
            return { ext, mine: own, title };
          }
          if (!own) await dropTrial(meta.id);
          return null;
        }),
        AT_ONCE,
      );
    // The same thing on another site is worth an install; after that, what you already have.
    const same = (e: ExtMeta) => plainName(e) === plainName(bad);
    const all = [...mine, ...repos];
    for (const list of [all.filter(same), mine.filter((e) => !same(e)), repos.filter((e) => !same(e))]) {
      const hit = going() ? await run(list) : null;
      if (hit) return hit;
    }
    return null;
  });
}
