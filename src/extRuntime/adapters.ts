// Scripts written for other apps, dressed as Lumina extensions: each adapter answers getPopular, search,
// getEpisodes, getStreams… with whatever that app's scripts offer.
import { mangayomi } from './mangayomi';
import { miru } from './miru';
import { seanime } from './seanime';
import { stremio } from './stremio';
import { ask, bodyOf, clean, CryptoJS, evaluate, isLink, isTorrent, kindOf, numberIn, subtitles, usable, wellKnown, type Env, type Item, type Mod } from './util';
import { unpack } from './hosts';

// ───────────────────────── Sora, Luna (and apps that take their modules) ─────────────────────────
function sora(env: Env): Mod {
  const { info } = env;
  const manga = /manga/i.test(String(info.type ?? ''));
  /** Older modules use the answer as text, newer ones call .text() on it: this is both. */
  const reply = (g: Awaited<ReturnType<typeof ask>>) =>
    Object.assign(new String(g.text), {
      status: g.status,
      ok: g.ok,
      url: g.url,
      headers: Object.assign({ get: (k: string) => g.headers[k.toLowerCase()] ?? null }, g.headers),
      text: async () => g.text,
      json: async () => JSON.parse(g.text),
    });
  const req = async (url: string, headers: any, method?: string, body?: any) => {
    const b = bodyOf(body && typeof body === 'object' && !(body instanceof URLSearchParams) ? JSON.stringify(body) : body, headers ?? {});
    return reply(await ask(env, url, { method: method || 'GET', headers: b.headers, body: b.body }));
  };
  const s = evaluate(
    env.code,
    {
      fetchv2: (url: string, headers?: any, method?: string, body?: any) => req(url, headers, method, body),
      fetch: (url: string, o: any = {}) => req(url, o?.headers ?? (o?.method || o?.body ? {} : o), o?.method, o?.body),
      unpack,
      CryptoJS,
      module: undefined,
      exports: undefined,
    },
    ['searchResults', 'extractDetails', 'extractEpisodes', 'extractStreamUrl', 'extractChapters', 'extractImages'],
  );
  const parse = (v: any) => {
    if (typeof v !== 'string' && !(v instanceof String)) return v;
    try {
      return JSON.parse(String(v));
    } catch {
      return String(v);
    }
  };
  /** Modules without asyncJS are handed the page's code, the others its address. */
  const run = async (name: string, url: string, asLink = info.asyncJS !== false) => {
    if (typeof s[name] !== 'function') throw new Error(`This module has no ${name}()`);
    return parse(await s[name](asLink ? url : (await ask(env, url)).text));
  };
  const bad = (x: any) => !x || /^error\b/i.test(String(x.title ?? '')) || /^(error|n\/a)?$/i.test(String(x.href ?? x.id ?? ''));
  const full = (u: any) => {
    const t = String(u ?? '');
    if (!t || /^https?:/i.test(t)) return t;
    try {
      return /^(\/|\.)/.test(t) ? new URL(t, info.baseUrl).href : t;
    } catch {
      return t;
    }
  };
  async function search(q: string): Promise<Item[]> {
    const asLink = info.asyncJS !== false;
    const found = asLink ? parse(await s.searchResults(q, 1)) : await run('searchResults', String(info.searchBaseUrl ?? '').replace('%s', encodeURIComponent(q)), false);
    return (Array.isArray(found) ? found : (found?.results ?? []))
      .filter((x: any) => !bad(x))
      .map((x: any) => ({ id: String(x.href ?? x.id), title: clean(x.title) ?? 'Untitled', cover: full(x.image ?? x.imageURL ?? x.imageUrl) || undefined }));
  }
  // "English (Dubbed)" on a module that has nothing else: its videos don't need to say it.
  const types = ([] as string[]).concat(info.languageType ?? []).map((x) => String(x).toLowerCase());
  const says = `${info.language ?? ''} ${types.length === 1 ? types[0] : ''}`;
  const only = /dub/i.test(says) && !/sub/i.test(says) ? 'dub' : /sub/i.test(says) && !/dub/i.test(says) ? 'sub' : undefined;
  const mod: Mod = {
    getPopular: async (p: number) => ({ items: p > 1 ? [] : await wellKnown(search), hasNextPage: false }),
    search: async (q: string, p: number) => ({ items: p > 1 ? [] : await search(q), hasNextPage: false }),
    getDetails: async (id: string) => {
      const d = ([] as any[]).concat(await run('extractDetails', id).catch(() => []))[0];
      return { id, title: '', description: clean(d?.description), genres: Array.isArray(d?.tags) ? d.tags.map(String) : undefined };
    },
  };
  if (manga) {
    mod.getChapters = async (id: string) => {
      const r = await run('extractChapters', id);
      // { en: [["1", [{ id, title, chapter, scanlation_group }]]] }, or a plain list.
      const lists: any[] = Array.isArray(r) ? r : ((r?.en ?? Object.values(r ?? {})[0] ?? []) as any[]);
      return lists.flatMap((c: any) =>
        Array.isArray(c)
          ? (c[1] ?? []).map((x: any) => ({ id: String(x.id ?? x.href), number: Number(x.chapter ?? c[0]) || 0, title: clean(x.title), group: clean(x.scanlation_group) }))
          : [{ id: String(c.id ?? c.href), number: Number(c.number ?? c.chapter ?? numberIn(c.title)) || 0, title: clean(c.title) }],
      );
    };
    mod.getPages = async (id: string) => {
      const r = await run('extractImages', id);
      return (Array.isArray(r) ? r : (r?.images ?? []))
        .map((x: any) => (typeof x === 'string' ? { url: x, headers: { Referer: String(info.baseUrl ?? '') } } : { url: x.url ?? x.image, headers: x.headers }))
        .filter((x: any) => isLink(x.url));
    };
    return mod;
  }
  mod.getEpisodes = async (id: string) => {
    const r = await run('extractEpisodes', id);
    const list: any[] = (Array.isArray(r) ? r : (r?.episodes ?? [])).flat().filter((x: any) => x?.href && !/^error$/i.test(x.href));
    const seen = new Map<number, number>();
    return list.map((x, i) => {
      const number = Number(x.number) || numberIn(x.title) || i + 1;
      // Seasons listed one after the other start again at 1.
      const season = (seen.get(number) ?? 0) + 1;
      seen.set(number, season);
      return { id: String(x.href), number, title: clean(x.title), thumbnail: isLink(x.image) ? x.image : undefined, season: Number(x.season) || (season > 1 ? season : undefined) };
    });
  };
  mod.getStreams = async (id: string) => {
    const r: any = await run('extractStreamUrl', id, info.asyncJS !== false || info.streamAsyncJS === true);
    const subs = subtitles(r?.subtitles ?? r?.subtitle);
    const own = Array.isArray(r) || typeof r === 'string' ? r : (r?.streams ?? r?.stream ?? r?.url ?? null);
    const out: any[] = [];
    const add = (url: any, title?: any, headers?: any, sub?: any[]) =>
      out.push({
        url: String(url ?? ''),
        type: kindOf(String(url ?? ''), String(info.streamType ?? '')),
        quality: String(title ?? info.quality ?? ''),
        audio: /\b(dub|sub)/i.test(String(title ?? '')) ? undefined : only,
        headers: headers ?? r?.headers,
        subtitles: sub?.length ? sub : subs,
      });
    if (Array.isArray(own)) {
      // ["1080p", "https://…", "720p", "https://…"], ["https://…"], or [{ title, streamUrl, headers }].
      for (let i = 0; i < own.length; i++) {
        const x = own[i];
        if (typeof x === 'string') {
          if (isLink(x) || isTorrent(x)) add(x);
          else if (isLink(own[i + 1]) || isTorrent(own[i + 1])) add(own[++i], x);
        } else if (x) add(x.streamUrl ?? x.url ?? x.stream ?? x.file, x.title ?? x.quality ?? x.name ?? x.label, x.headers, subtitles(x.subtitles ?? x.subtitle));
      }
    } else if (own && typeof own === 'object') {
      for (const [k, v] of Object.entries<any>(own)) add(typeof v === 'string' ? v : (v?.url ?? v?.streamUrl), k, v?.headers);
    } else if (typeof own === 'string') add(own);
    return usable(out);
  };
  return mod;
}

export const ADAPTERS: Record<string, (env: Env) => Mod> = { sora, mangayomi, miru, seanime, stremio };
