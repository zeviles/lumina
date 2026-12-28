// Miru extensions: one class that "extends Extension", with the site's address in the comment at the top.
import { Doc, El } from './dom';
import { ask, bodyOf, clean, CryptoJS, evaluate, isLink, kindOf, MiniBuffer, numbered, numberIn, remember, soon, subtitles, usable, type Ctx, type Env, type Item, type Mod } from './util';

export function miru(env: Env): Mod {
  const { info } = env;
  const manga = info.type === 'manga';
  let ctx: Ctx = {};
  const fields: any[] = [];
  const raw = async (url: string, o: any = {}) => {
    const headers: Record<string, any> = {};
    let base = String(info.webSite ?? '');
    for (const [k, v] of Object.entries(o.headers ?? {})) {
      if (k.toLowerCase() === 'miru-url') base = String(v);
      else headers[k] = v;
    }
    const b = bodyOf(o.data ?? o.body, headers);
    return ask(env, /^https?:/i.test(url ?? '') ? url : base + (url ?? ''), { method: o.method, headers: b.headers, body: b.body });
  };
  const html = (c: any): El => (c instanceof El ? c : new Doc(c?.content ?? c));
  class Extension {
    extension = info;
    package = info.package;
    webSite = info.webSite;
    async load() {}
    async request(url: string, o?: any) {
      const g = await raw(url, o);
      try {
        return JSON.parse(g.text);
      } catch {
        return g.text;
      }
    }
    async rawRequest(url: string, o?: any) {
      const g = await raw(url, o);
      return { data: g.text, body: g.text, statusCode: g.status, headers: g.headers, url: g.url };
    }
    querySelector(c: any, sel: string) {
      return html(c).selectFirst(sel);
    }
    querySelectorAll(c: any, sel: string) {
      return html(c).select(sel);
    }
    getAttributeText(c: any, sel: string, attr: string) {
      return html(c).selectFirst(sel).attr(attr) || null;
    }
    queryXPath(c: any, path: string) {
      const l = html(c).xpathNodes(path);
      const text = (x: any) => (x instanceof El ? x.text : String(x ?? ''));
      const code = (x: any) => (x instanceof El ? x.outerHtml : String(x ?? ''));
      const attrs = l.filter((x) => typeof x === 'string');
      return { text: text(l[0]), allText: l.map(text), attr: attrs[0] ?? '', attrs, allAttr: attrs, html: code(l[0]), outerHTML: code(l[0]), allHTML: l.map(code) };
    }
    async registerSetting(f: any) {
      if (f?.key && !fields.some((x) => x.key === f.key)) fields.push(f);
    }
    async getSetting(key: string) {
      const own = ctx.settings?.[key];
      return own !== undefined && own !== '' ? own : fields.find((f) => f.key === key)?.defaultValue;
    }
    async search(): Promise<any> {
      throw new Error('This source has no search');
    }
    async latest(): Promise<any> {
      return [];
    }
  }
  // "export default class extends Extension" is the one thing a plain function can't hold.
  const code = env.code
    .replace(/^\s*import\s[^\n]*$/gm, '')
    .replace(/export\s+default\s+/, '__out = ')
    .replace(/^\s*export\s+(?=const|let|var|class|function|async)/gm, '');
  const { __out: Source } = evaluate(
    'let __out;\n' + code,
    { Extension, CryptoJS, Buffer: MiniBuffer, fetch: env.fetch, module: undefined, exports: undefined, md5: (t: string) => CryptoJS.MD5(t).toString() },
    ['__out'],
  );
  if (typeof Source !== 'function') throw new Error('This file isn’t a Miru extension');
  const ext = new Source();
  const ready = Promise.resolve()
    .then(() => ext.load?.())
    .catch(() => {});
  const withCtx = (n: number, run: (...a: any[]) => Promise<any>) => async (...a: any[]) => {
    ctx = a[n] ?? ctx;
    await ready;
    return run(...a.slice(0, n));
  };
  const list = (r: any) => {
    const items = (Array.isArray(r) ? r : [])
      .filter((x: any) => x?.url && x?.title)
      .map((x: any): Item => ({ id: String(x.url), title: clean(x.title) ?? 'Untitled', cover: x.cover ? String(x.cover).replace(/^\/\//, 'https://') : undefined, coverHeaders: x.headers }));
    return { items, hasNextPage: items.length > 0 };
  };
  const detail = remember(5 * 60_000, (id) => ext.detail(id) as Promise<any>);
  // Each group is a server (or a quality) with the same episodes: one episode with all of them behind it.
  const units = async (id: string) => {
    const groups: any[] = ((await detail(id))?.episodes ?? []).filter((g: any) => g?.urls?.length);
    if (!groups.length) return [];
    const long = groups.reduce((a, b) => (b.urls.length > a.urls.length ? b : a));
    const names: (string | undefined)[] = long.urls.map((u: any) => u?.name);
    const [first, last] = [numberIn(names[0]), numberIn(names[names.length - 1])];
    const nums = numbered(names, first != null && last != null && first > last);
    const same = (g: any, i: number) => (g.urls.length === names.length ? g.urls[i] : g.urls.find((u: any) => u?.name === names[i]));
    return long.urls.map((u: any, i: number) => ({
      id: JSON.stringify(groups.map((g) => [String(g.title ?? ''), same(g, i)?.url]).filter((x) => x[1] != null)),
      number: nums[i],
      title: clean(u.name),
    }));
  };
  const parts = (id: string): [string, string][] => JSON.parse(id);
  const mod: Mod = {
    settings: async () => {
      await ready;
      return fields.map((f) => ({ key: f.key, label: String(f.title ?? f.key), type: /toggle|switch/i.test(String(f.type)) ? 'toggle' : /passw|token/i.test(f.key) ? 'password' : 'text', placeholder: String(f.defaultValue ?? ''), default: f.defaultValue === true || f.defaultValue === 'true' }));
    },
    getPopular: withCtx(1, async (p) => list(await ext.latest(p))),
    getLatest: withCtx(1, async (p) => list(await ext.latest(p))),
    search: withCtx(3, async (q, p) => list(await ext.search(q, p, {}))),
    getDetails: withCtx(1, async (id) => {
      const d = await detail(id);
      return { id, title: clean(d?.title) ?? '', cover: d?.cover || undefined, description: clean(d?.desc ?? d?.description) };
    }),
  };
  if (manga) {
    mod.getChapters = withCtx(1, units);
    mod.getPages = withCtx(1, async (id) => {
      const w = await ext.watch(parts(id)[0][1]);
      return (w?.urls ?? []).filter(isLink).map((url: string) => ({ url, headers: w.headers }));
    });
    return mod;
  }
  mod.getEpisodes = withCtx(1, units);
  mod.getStreams = withCtx(1, async (id) => {
    let err: unknown;
    const got = await Promise.all(
      parts(id)
        .slice(0, 8)
        .map(([name, url]) =>
          soon(Promise.resolve().then(() => ext.watch(url))).then(
            (w: any) => ({ url: String(w?.url ?? ''), type: kindOf(String(w?.url ?? ''), String(w?.type ?? '')), quality: name, headers: w?.headers, subtitles: subtitles(w?.subtitles) }),
            (e) => ((err = e), { url: '' }),
          ),
        ),
    );
    const ok = usable(got);
    if (!ok.length && err) throw err;
    return ok;
  });
  return mod;
}
