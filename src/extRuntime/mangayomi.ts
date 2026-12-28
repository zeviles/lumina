// Mangayomi's JavaScript sources (AnymeX takes the same ones).
import { Doc, El } from './dom';
import { hostFunctions, unpack } from './hosts';
import { ask, bodyOf, clean, CryptoJS, evaluate, isLink, kindOf, numbered, remember, subtitles, usable, type Ctx, type Env, type Item, type Mod } from './util';

const KINDS = ['listPreference', 'multiSelectListPreference', 'editTextPreference', 'switchPreferenceCompat', 'checkBoxPreference'] as const;
const STATUS = ['Ongoing', 'Completed', 'Hiatus', 'Canceled', 'Completed'];

export function mangayomi(env: Env): Mod {
  const { info } = env;
  const manga = info.itemType === 0 || (info.itemType == null && info.isManga === true);
  let ctx: Ctx = {};
  let prefs: any[] = [];
  const call = async (method: string, url: string, headers: any, body?: any) => {
    const b = bodyOf(body, headers ?? {});
    const g = await ask(env, url, { method, headers: b.headers, body: b.body });
    return { body: g.text, statusCode: g.status, headers: g.headers, isRedirect: g.url !== url, reasonPhrase: '', request: { url: g.url, method, headers: headers ?? {} } };
  };
  class Client {
    get = (u: string, h?: any) => call('GET', u, h);
    head = (u: string, h?: any) => call('HEAD', u, h);
    post = (u: string, h?: any, b?: any) => call('POST', u, h, b);
    put = (u: string, h?: any, b?: any) => call('PUT', u, h, b);
    patch = (u: string, h?: any, b?: any) => call('PATCH', u, h, b);
    delete = (u: string, h?: any, b?: any) => call('DELETE', u, h, b);
  }
  const kept: Record<string, any> = {};
  /** What the user set in Lumina, else what the source starts with. */
  const prefOf = (key: string): any => {
    const own = ctx.settings?.[key];
    if (own !== undefined && own !== '') return own;
    if (key in kept) return kept[key];
    const p = prefs.find((x) => x?.key === key);
    const kind = KINDS.find((k) => p?.[k]);
    if (!kind) return undefined;
    const v = p[kind];
    return kind === 'listPreference' ? v.entryValues?.[v.valueIndex ?? 0] : kind === 'multiSelectListPreference' ? (v.values ?? []) : v.value;
  };
  class SharedPreferences {
    get = prefOf;
    getString = (k: string, or = '') => kept[k] ?? or;
    setString = (k: string, v: any) => void (kept[k] = v);
  }
  class MProvider {
    source = { ...info, baseUrl: String(info.baseUrl ?? '') };
    get supportsLatest() {
      return true;
    }
    getHeaders() {
      return {};
    }
  }
  const aes = (text: string, iv: string, key: string, encrypt: boolean) => {
    const o = { iv: CryptoJS.enc.Utf8.parse(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 };
    const k = CryptoJS.enc.Utf8.parse(key);
    return encrypt ? CryptoJS.AES.encrypt(text, k, o).toString() : CryptoJS.AES.decrypt(text, k, o).toString(CryptoJS.enc.Utf8);
  };
  strings();
  const { DefaultExtension } = evaluate(
    env.code,
    {
      ...hostFunctions(env),
      MProvider,
      Client,
      Document: Doc,
      Element: El,
      SharedPreferences,
      CryptoJS,
      unpackJs: unpack,
      unpackJsAndCombine: unpack,
      encryptAESCryptoJS: (t: string, p: string) => CryptoJS.AES.encrypt(t, p).toString(),
      decryptAESCryptoJS: (t: string, p: string) => CryptoJS.AES.decrypt(t, p).toString(CryptoJS.enc.Utf8),
      cryptoHandler: aes,
      parseDates: (l: any[]) => l.map((d) => String(Date.parse(d) || '')),
      module: undefined,
      exports: undefined,
    },
    ['DefaultExtension'],
  );
  if (!DefaultExtension) throw new Error('This file isn’t a Mangayomi source');
  const ext = new DefaultExtension();
  try {
    prefs = ext.getSourcePreferences?.() ?? [];
  } catch {
    prefs = [];
  }
  const full = (u: any) => String(u ?? '').replace(/^\/\//, 'https://');
  const referer = info.baseUrl ? { Referer: info.baseUrl + '/' } : undefined;
  const list = (r: any) => {
    const items = (r?.list ?? (Array.isArray(r) ? r : []))
      .filter((x: any) => (x?.link ?? x?.url) && x?.name)
      .map((x: any): Item => ({ id: String(x.link ?? x.url), title: clean(x.name) ?? 'Untitled', cover: full(x.imageUrl) || undefined, coverHeaders: referer }));
    return { items, hasNextPage: !!r?.hasNextPage && items.length > 0 };
  };
  const detail = remember(5 * 60_000, (id) => ext.getDetail(id) as Promise<any>);
  const people = (a: any) => (Array.isArray(a) ? a : String(a ?? '').split(',')).map((x: any) => clean(x)).filter(Boolean);
  const units = async (id: string) => {
    const d = await detail(id);
    const all: any[] = d?.chapters ?? d?.episodes ?? [];
    const nums = numbered(all.map((c) => c?.name), true);
    return all.map((c, i) => ({ id: String(c.url ?? c.link), number: nums[i], title: clean(c.name), date: Number(c.dateUpload) || undefined, group: clean(c.scanlator) }));
  };
  const heads = (h: any) => (h && typeof h === 'object' && Object.keys(h).length ? h : undefined);
  /** Lumina's context comes after the method's own arguments. */
  const withCtx = (n: number, run: (...a: any[]) => Promise<any>) => (...a: any[]) => ((ctx = a[n] ?? ctx), run(...a.slice(0, n)));
  const mod: Mod = {
    settings: prefs
      .filter((p) => p?.key && (p.editTextPreference || p.switchPreferenceCompat || p.checkBoxPreference))
      .map((p) => {
        const text = p.editTextPreference;
        const t = text ?? p.switchPreferenceCompat ?? p.checkBoxPreference;
        return { key: p.key, label: String(t.title ?? p.key), type: text ? (/passw|token|secret/i.test(p.key) ? 'password' : 'text') : 'toggle', placeholder: text ? String(text.value ?? '') : undefined, default: text ? undefined : !!t.value };
      }),
    getPopular: withCtx(1, async (p) => list(await ext.getPopular(p))),
    getLatest: withCtx(1, async (p) => list(await ext.getLatestUpdates(p))),
    search: withCtx(3, async (q, p) => {
      try {
        return list(await ext.search(q, p, []));
      } catch (e) {
        // Some read their filters without looking whether there are any: give them their own, as they come.
        if (!(e instanceof TypeError) || !ext.getFilterList) throw e;
        return list(await ext.search(q, p, ext.getFilterList()));
      }
    }),
    getDetails: withCtx(1, async (id) => {
      const d = await detail(id);
      return { id, title: clean(d?.name ?? d?.title) ?? '', cover: full(d?.imageUrl) || undefined, coverHeaders: referer, description: clean(d?.description), authors: people(d?.author), genres: people(d?.genre), status: STATUS[d?.status] };
    }),
  };
  if (manga) {
    mod.getChapters = withCtx(1, units);
    mod.getPages = withCtx(1, async (id) =>
      (((await ext.getPageList(id)) ?? []) as any[]).map((x) => (typeof x === 'string' ? { url: x, headers: referer } : { url: x?.url, headers: heads(x?.headers) ?? referer })).filter((x) => isLink(x.url)),
    );
  } else {
    mod.getEpisodes = withCtx(1, units);
    mod.getStreams = withCtx(1, async (id) =>
      usable(
        (((await ext.getVideoList(id)) ?? []) as any[]).map((v) => ({
          url: String(v?.url ?? v?.originalUrl ?? ''),
          type: kindOf(String(v?.url ?? ''), String(v?.quality ?? '')),
          quality: String(v?.quality ?? ''),
          headers: heads(v?.headers),
          subtitles: subtitles(v?.subtitles),
        })),
      ),
    );
  }
  return mod;
}

/** Text helpers Mangayomi adds to every string. */
function strings() {
  const add = (name: string, value: (this: string, ...a: string[]) => string) => {
    if (!(name in String.prototype)) Object.defineProperty(String.prototype, name, { value, configurable: true, writable: true });
  };
  add('substringAfter', function (p) {
    const i = this.indexOf(p);
    return i < 0 ? String(this) : this.substring(i + p.length);
  });
  add('substringAfterLast', function (p) {
    return this.split(p).pop()!;
  });
  add('substringBefore', function (p) {
    const i = this.indexOf(p);
    return i < 0 ? String(this) : this.substring(0, i);
  });
  add('substringBeforeLast', function (p) {
    const i = this.lastIndexOf(p);
    return i < 0 ? String(this) : this.substring(0, i);
  });
  add('substringBetween', function (l, r) {
    const i = this.indexOf(l);
    const e = i < 0 ? -1 : this.indexOf(r, i + l.length);
    return e < 0 ? '' : this.substring(i + l.length, e);
  });
}
