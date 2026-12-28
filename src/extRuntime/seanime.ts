// Seanime's online streaming and manga providers: one class named Provider.
import { load } from './dom';
import { ask, bodyOf, clean, CryptoJS, evaluate, isLink, kindOf, MiniBuffer, numberIn, soon, subtitles, usable, wellKnown, type Ctx, type Env, type Item, type Mod } from './util';

const NOTHING = /no (?:anime|manga|results?|matches|titles?)\b|nothing found|not found/i;

/** Seanime's page object: like jQuery, but callbacks get wrapped elements and length is a function. */
function loadDoc(code: string) {
  const $: any = load(String(code ?? ''));
  const wrap = (c: any): any =>
    new Proxy(c, {
      get(t, k) {
        if (k === 'length') return () => t.length;
        if (k === 'attrs') return () => t.get(0)?.attribs ?? {};
        if (k === 'each' || k === 'map' || k === 'filter')
          return (f: any) => {
            if (typeof f !== 'function') return wrap(t.filter(f));
            const all = t.toArray().map((n: any) => wrap($(n)));
            if (k === 'map') return all.map((e: any, i: number) => f(i, e));
            if (k === 'filter') return wrap($(t.toArray().filter((_: any, i: number) => f(i, all[i]))));
            all.forEach((e: any, i: number) => f(i, e));
            return wrap(t);
          };
        const v = t[k];
        if (typeof v !== 'function') return v;
        return (...a: any[]) => {
          const r = v.apply(t, a);
          return r && typeof r === 'object' && typeof r.find === 'function' && typeof r.attr === 'function' ? wrap(r) : r;
        };
      },
    });
  return (sel: any) => wrap($(sel));
}

export function seanime(env: Env): Mod {
  const { info } = env;
  let ctx: Ctx = {};
  const reply = async (url: string, o: any = {}) => {
    const b = bodyOf(o.body, o.headers ?? {});
    const g = await ask(env, url, { method: o.method, headers: b.headers, body: b.body });
    const cookies: Record<string, string> = {};
    for (const c of (g.headers['set-cookie'] ?? '').split(/,(?=[^;,]+=)/)) {
      const [k, ...v] = c.split(';')[0].split('=');
      if (v.length) cookies[k.trim()] = v.join('=');
    }
    return { ok: g.ok, status: g.status, statusText: '', url: g.url, headers: Object.assign({ get: (k: string) => g.headers[k.toLowerCase()] ?? null }, g.headers), cookies, text: () => g.text, json: () => JSON.parse(g.text) };
  };
  const stored = new Map<string, any>();
  const { Provider } = evaluate(
    env.code.replace(/^\s*export\s+(?:default\s+)?(?=class|const|function|async)/gm, ''),
    {
      fetch: reply,
      LoadDoc: loadDoc,
      CryptoJS,
      Buffer: MiniBuffer,
      $sleep: () => {},
      $getUserPreference: (k: string) => ctx.settings?.[k] || info.userConfig?.fields?.find?.((f: any) => f.name === k)?.default,
      $store: { get: (k: string) => stored.get(k), set: (k: string, v: any) => void stored.set(k, v), has: (k: string) => stored.has(k) },
      ChromeDP: undefined,
      module: undefined,
      exports: undefined,
    },
    ['Provider'],
  );
  if (typeof Provider !== 'function') throw new Error('This file isn’t a Seanime provider');
  const ext = new Provider();
  const manga = info.type === 'manga-provider' || (typeof ext.findChapters === 'function' && typeof ext.findEpisodes !== 'function');
  let set: any = { episodeServers: [], supportsDub: false };
  try {
    set = { ...set, ...ext.getSettings?.() };
  } catch {
    /* as above */
  }
  async function search(q: string, dub: boolean): Promise<Item[]> {
    const media = { id: 0, idMal: 0, synonyms: [], englishTitle: q, romajiTitle: q, isAdult: false, format: 'TV', status: 'FINISHED' };
    let found: any[];
    try {
      found = (await ext.search({ query: q, dub, media, year: 0, opts: {} })) ?? [];
    } catch (e: any) {
      if (!NOTHING.test(String(e?.message ?? e))) throw e;
      found = [];
    }
    return found
      .filter((x) => x?.id)
      .map((x) => ({ id: `${dub ? 'dub' : 'sub'}|${x.id}`, title: `${clean(x.title) ?? 'Untitled'}${!manga && x.subOrDub === 'dub' ? ' (Dub)' : ''}`, cover: isLink(x.image) ? x.image : undefined }));
  }
  const wantsDub = (c?: Ctx) => ((ctx = c ?? ctx), !manga && !!set.supportsDub && ctx.audio === 'dub');
  const plain = (id: string) => id.replace(/^(sub|dub)\|/, '');
  const mod: Mod = {
    settings: (info.userConfig?.fields ?? []).map((f: any) => ({ key: f.name, label: String(f.label ?? f.name), type: f.type === 'switch' ? 'toggle' : 'text', placeholder: String(f.default ?? ''), default: f.default === true || f.default === 'true' })),
    getPopular: async (p: number, c: Ctx) => ({ items: p > 1 ? [] : await wellKnown((q) => search(q, wantsDub(c))), hasNextPage: false }),
    search: async (q: string, p: number, _filters: any, c: Ctx) => ({ items: p > 1 ? [] : await search(q, wantsDub(c)), hasNextPage: false }),
    getDetails: async (id: string) => ({ id, title: '' }),
  };
  if (manga) {
    mod.getChapters = async (id: string) =>
      ((await ext.findChapters(plain(id))) ?? []).map((x: any, i: number) => ({ id: String(x.id), number: Number(x.chapter) || numberIn(x.title) || i + 1, title: clean(x.title), group: clean(x.scanlator) }));
    mod.getPages = async (id: string) =>
      ((await ext.findChapterPages(id)) ?? [])
        .sort((a: any, b: any) => (a.index ?? 0) - (b.index ?? 0))
        .map((x: any) => ({ url: x.url, headers: x.headers }))
        .filter((x: any) => isLink(x.url));
    return mod;
  }
  mod.getEpisodes = async (id: string) => {
    const dub = id.startsWith('dub|');
    return ((await ext.findEpisodes(plain(id))) ?? []).map((e: any, i: number) => ({ id: JSON.stringify({ e, dub }), number: Number(e.number) || numberIn(e.title) || i + 1, title: clean(e.title), audio: dub ? ['dub'] : undefined }));
  };
  mod.getStreams = async (id: string, c: Ctx) => {
    ctx = c ?? ctx;
    const { e, dub } = JSON.parse(id);
    const names: string[] = set.episodeServers?.length ? set.episodeServers : ['default'];
    let err: unknown;
    const got: any[] = await Promise.all(names.slice(0, 8).map((n) => soon(Promise.resolve().then(() => ext.findEpisodeServer(e, n))).catch((x) => void (err = x))));
    const out = usable(
      got.flatMap((r, i) =>
        (r?.videoSources ?? []).map((v: any) => ({
          url: String(v.url ?? ''),
          type: kindOf(String(v.url ?? ''), String(v.type ?? '')),
          quality: [names.length > 1 ? (r.server ?? names[i]) : '', v.quality, v.label].filter(Boolean).join(' '),
          audio: dub ? 'dub' : undefined,
          headers: r.headers,
          subtitles: subtitles(v.subtitles),
        })),
      ),
    );
    if (!out.length && err) throw err;
    return out;
  };
  return mod;
}
