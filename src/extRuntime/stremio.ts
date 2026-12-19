// Stremio add-ons: a web address that answers in JSON, no script to run.
import { ask, clean, hostOf, kindOf, remember, subtitles, usable, type Env, type Item, type Mod } from './util';

/** Add-ons without a catalogue of their own number their titles the way one of these two does. */
const KITSU = 'https://anime-kitsu.strem.fun';
const CINEMETA = 'https://v3-cinemeta.strem.io';

interface Cat {
  base: string;
  type: string;
  id: string;
  extra: string[];
  must: string[];
}
const cats = (base: string, list: any[]): Cat[] =>
  (list ?? []).map((c) => ({
    base,
    type: c.type,
    id: c.id,
    extra: [...(c.extraSupported ?? []), ...(c.extra ?? []).map((e: any) => e.name)],
    must: [...(c.extraRequired ?? []), ...(c.extra ?? []).filter((e: any) => e.isRequired).map((e: any) => e.name)],
  }));

export function stremio(env: Env): Mod {
  const man = env.info;
  const base = String(man.base).replace(/\/+$/, '');
  const has = (name: string) => (man.resources ?? []).some((r: any) => (r?.name ?? r) === name);
  const prefixes: string[] = [...(man.idPrefixes ?? []), ...(man.resources ?? []).flatMap((r: any) => r?.idPrefixes ?? [])];
  const get = async (url: string) => {
    const g = await ask(env, url);
    if (!g.ok) throw new Error(`${hostOf(url)} answered HTTP ${g.status}`);
    return JSON.parse(g.text);
  };
  const own = has('catalog') ? cats(base, man.catalogs) : [];
  const paged = { name: 'skip' };
  const borrowed = prefixes.some((p) => /^kitsu/.test(p))
    ? cats(KITSU, [
        { type: 'anime', id: 'kitsu-anime-popular', extra: [paged] },
        { type: 'anime', id: 'kitsu-anime-list', extra: [{ name: 'search', isRequired: true }] },
      ])
    : cats(CINEMETA, [
        { type: 'series', id: 'top', extra: [paged, { name: 'search' }] },
        { type: 'movie', id: 'top', extra: [paged, { name: 'search' }] },
      ]);
  const all = own.length ? own : borrowed;
  const askAll = async (list: Cat[], extra: string): Promise<Item[]> => {
    let err: unknown;
    const got = await Promise.all(
      list.map((c) =>
        get(`${c.base}/catalog/${c.type}/${encodeURIComponent(c.id)}${extra}.json`).then(
          (r) => (r?.metas ?? []).filter((m: any) => m?.id && m?.name).map((m: any): Item => ({ id: JSON.stringify([c.base, m.type ?? c.type, m.id]), title: m.name, cover: m.poster })),
          (e) => ((err = e), [] as Item[]),
        ),
      ),
    );
    const seen = new Set<string>();
    const out = got.flat().filter((x) => !seen.has(x.id) && seen.add(x.id));
    if (!out.length && err) throw err;
    return out;
  };
  const meta = remember(10 * 60_000, async (id) => {
    const [from, type, mid] = JSON.parse(id);
    const at = from !== base || has('meta') ? from : /^kitsu/.test(mid) ? KITSU : CINEMETA;
    return (await get(`${at}/meta/${type}/${encodeURIComponent(mid)}.json`))?.meta ?? {};
  });
  return {
    getPopular: async (p: number) => {
      const open = all.filter((c) => !c.must.length).slice(0, 2);
      if (!open.length) throw new Error('This add-on has no popular list: search it instead');
      const use = open.filter((c) => p === 1 || c.extra.includes('skip'));
      const items = use.length ? await askAll(use, p > 1 ? `/skip=${(p - 1) * 100}` : '') : [];
      return { items, hasNextPage: items.length > 0 };
    },
    search: async (q: string, p: number) => {
      if (p > 1) return { items: [], hasNextPage: false };
      const mine = all.filter((c) => c.extra.includes('search'));
      return { items: await askAll(mine.length ? mine : borrowed.filter((c) => c.extra.includes('search')), `/search=${encodeURIComponent(q)}`), hasNextPage: false };
    },
    getDetails: async (id: string) => {
      const m = await meta(id);
      return { id, title: String(m.name ?? ''), cover: m.poster, banner: m.background, description: clean(m.description), genres: m.genres ?? m.genre };
    },
    getEpisodes: async (id: string) => {
      const [, type, mid] = JSON.parse(id);
      const m = await meta(id);
      const videos: any[] = (m.videos ?? []).filter((x: any) => x?.id && x.season !== 0);
      if (!videos.length) return [{ id: JSON.stringify([type, m.behaviorHints?.defaultVideoId ?? mid]), number: 1, title: m.name }];
      return videos.map((x, i) => ({
        id: JSON.stringify([type, x.id]),
        number: Number(x.episode ?? x.number) || i + 1,
        title: clean(x.title ?? x.name),
        season: Number(x.season) || undefined,
        thumbnail: x.thumbnail,
        date: Date.parse(x.released) || undefined,
        summary: clean(x.overview),
      }));
    },
    getStreams: async (id: string) => {
      const [type, vid] = JSON.parse(id);
      const list: any[] = (await get(`${base}/stream/${type}/${encodeURIComponent(vid)}.json`))?.streams ?? [];
      const out = usable(
        list.map((s) => ({
          url: String(s.url ?? ''),
          type: kindOf(String(s.url ?? ''), String(s.behaviorHints?.filename ?? '')),
          quality: [s.name, s.title ?? s.description].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 160),
          headers: s.behaviorHints?.proxyHeaders?.request,
          subtitles: subtitles(s.subtitles),
        })),
      );
      if (out.length) return out;
      // Only torrents: Lumina recognises these addresses and says so.
      return list.filter((s) => s.infoHash).slice(0, 3).map((s) => ({ url: `magnet:?xt=urn:btih:${s.infoHash}`, type: 'mp4', quality: String(s.name ?? '') }));
    },
  };
}
