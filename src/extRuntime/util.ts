import CryptoJS from 'crypto-js';

export interface Ctx {
  audio?: 'sub' | 'dub';
  settings?: Record<string, any>;
}
/** What every adapter is handed: the script, what the repository says about it, and the way to the network. */
export interface Env {
  code: string;
  info: Record<string, any>;
  fetch: (url: string, init?: any) => Promise<Response>;
}

export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export interface Got {
  status: number;
  ok: boolean;
  url: string;
  headers: Record<string, string>;
  text: string;
}
/** A request the way those apps make it: a browser's User-Agent, 30 s at most, the whole answer as text. */
export async function ask(env: Env, url: string, o: { method?: string; headers?: Record<string, any>; body?: any } = {}): Promise<Got> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(o.headers ?? {})) if (v != null) headers[k] = String(v);
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'user-agent')) headers['User-Agent'] = UA;
  const method = String(o.method || 'GET').toUpperCase();
  const job = env.fetch(String(url), { method, headers, body: method === 'GET' || method === 'HEAD' || o.body == null ? undefined : o.body });
  let timer: any;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error(`${hostOf(url)} timed out`)), 30_000)));
  const r = await Promise.race([job, late]).finally(() => clearTimeout(timer));
  const h: Record<string, string> = {};
  r.headers.forEach((v, k) => (h[k.toLowerCase()] = v));
  return { status: r.status, ok: r.status >= 200 && r.status < 300, url: r.url || String(url), headers: h, text: await r.text() };
}
export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return 'the site';
  }
};

/** A body as those apps accept it: text as it is, an object as JSON or as a form. */
export function bodyOf(body: any, headers: Record<string, any> = {}): { body?: string; headers: Record<string, any> } {
  if (body == null || typeof body === 'string') return { body: body ?? undefined, headers };
  const type = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1];
  if (/json/i.test(String(type ?? ''))) return { body: JSON.stringify(body), headers };
  if (body instanceof URLSearchParams) return { body: body.toString(), headers: type ? headers : { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' } };
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) form.append(k, String(v));
  return { body: form.toString(), headers: type ? headers : { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' } };
}

/** 'hls', 'dash', 'mp4', or 'auto' when neither the source nor the address says (Lumina looks at the video then). */
export function kindOf(url: string, hint = ''): string {
  if (/\.mpd(?:$|[?#])/i.test(url) || /dash|mpd/i.test(hint)) return 'dash';
  if (/\.m3u8?(?:$|[?#&])|[=/]m3u8|\/hls\//i.test(url)) return 'hls';
  if (/\.(mp4|mkv|webm|mov|avi|m4v)(?:$|[?#&])/i.test(url)) return 'mp4';
  if (/hls|m3u8/i.test(hint) && !/mp4|mkv/i.test(hint)) return 'hls';
  if (/mp4|mkv|webm/i.test(hint) && !/hls|m3u8/i.test(hint)) return 'mp4';
  return 'auto';
}
export const isLink = (u: unknown): u is string => typeof u === 'string' && /^https?:\/\//i.test(u);

/** Titles most sites have: what a source without a list of its own shows first. */
const WELL_KNOWN = ['one piece', 'solo leveling', 'demon slayer', 'jujutsu kaisen', 'attack on titan', 'frieren'];
export async function wellKnown<T extends { id: string }>(search: (q: string) => Promise<T[]>): Promise<T[]> {
  let err: unknown;
  const lists = await Promise.all(WELL_KNOWN.map((q) => search(q).catch((e) => ((err = e), [] as T[]))));
  const out: T[] = [];
  const seen = new Set<string>();
  // The best hits of each first.
  for (let i = 0; i < 8; i++) for (const l of lists) if (l[i] && !seen.has(l[i].id)) seen.add(l[i].id), out.push(l[i]);
  if (!out.length && err) throw err;
  return out;
}

/** The last number in a name ("Season 2 Episode 12" → 12), or undefined. */
export function numberIn(name: unknown): number | undefined {
  const t = String(name ?? '');
  const m = /(?:ep(?:isode|isodio|\.)?|ch(?:apter|\.)?|cap(?:ítulo|itulo)?|folge|第)\s*[-.:#]?\s*(\d+(?:\.\d+)?)/i.exec(t) ?? /^\D*?(\d+(?:\.\d+)?)\D*$/.exec(t);
  return m ? Number(m[1]) : undefined;
}

export const clean = (t: unknown): string | undefined => {
  const s = String(t ?? '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').trim();
  return s && !/^(n\/?a|error|null|undefined)$/i.test(s) ? s : undefined;
};

export const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The little of Node's Buffer these scripts use. */
export const MiniBuffer = {
  from(data: any, enc = 'utf8') {
    const W = CryptoJS.lib.WordArray as any;
    const words = typeof data === 'string' ? parser(enc).parse(data) : W.create(data instanceof Uint8Array ? data : new Uint8Array(data));
    return { toString: (e = 'utf8') => parser(e).stringify(words), words };
  },
};
function parser(enc: string): any {
  const E = CryptoJS.enc as any;
  return /^base64url$/i.test(enc) ? E.Base64url : /^base64$/i.test(enc) ? E.Base64 : /^hex$/i.test(enc) ? E.Hex : /^(latin1|binary|ascii)$/i.test(enc) ? E.Latin1 : E.Utf8;
}

/** Runs a script in a function of its own and hands back the names asked for. */
export function evaluate(code: string, globals: Record<string, unknown>, names: string[]): Record<string, any> {
  const keys = Object.keys(globals);
  // The newline ends a comment on the script's last line.
  const tail = `\n;return {${names.map((n) => `${JSON.stringify(n)}: typeof ${n} === 'undefined' ? undefined : ${n}`).join(',')}}`;
  return new Function(...keys, code + tail)(...keys.map((k) => globals[k]));
}
export { CryptoJS };

export type Mod = Record<string, any>;
export interface Item {
  id: string;
  title: string;
  cover?: string;
  coverHeaders?: Record<string, string>;
}
/** One answer is used for a title's details and for its episodes: keep it a moment. */
export function remember<T>(ms: number, load: (key: string) => Promise<T>) {
  const had = new Map<string, { at: number; p: Promise<T> }>();
  return (key: string): Promise<T> => {
    const c = had.get(key);
    if (c && Date.now() - c.at < ms) return c.p;
    const p = Promise.resolve().then(() => load(key));
    had.set(key, { at: Date.now(), p });
    p.catch(() => had.delete(key));
    if (had.size > 40) had.delete(had.keys().next().value!);
    return p;
  };
}
/** Links a player can open. Only torrents: those, since Lumina recognises them and says what is wrong. */
export const isTorrent = (u: any) => /^magnet:|\.torrent(?:$|[?#])/i.test(String(u));
export const usable = <T extends { url: string }>(list: T[]): T[] => {
  const web = list.filter((s) => isLink(s.url) && !isTorrent(s.url));
  return web.length ? web : list.filter((s) => isTorrent(s.url));
};
/** Numbers for a list without usable ones: from the names, else by position (`newestFirst`: the last is 1). */
export function numbered(names: (string | undefined)[], newestFirst: boolean): number[] {
  const own = names.map(numberIn);
  if (own.length && own.every((n) => n != null) && new Set(own).size > own.length * 0.6) return own as number[];
  return names.map((_, i) => (newestFirst ? names.length - i : i + 1));
}
export const subtitles = (l: any): { url: string; lang?: string; label?: string }[] =>
  (Array.isArray(l) ? l : l ? [l] : [])
    .map((s) => (typeof s === 'string' ? { url: s } : { url: s?.url ?? s?.file ?? s?.src, lang: s?.language ?? s?.lang, label: s?.label ?? s?.title ?? s?.name ?? s?.language }))
    .filter((s) => isLink(s.url));
/** One slow server doesn't hold up the others. */
export const soon = <T>(p: Promise<T>, ms = 25_000): Promise<T> => Promise.race([p, wait(ms).then(() => { throw new Error('took too long'); })]);
