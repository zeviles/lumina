// The video hosts Mangayomi has built in: its scripts call these by name ("streamTapeExtractor(url)").
import { ask, hostOf, kindOf, type Env } from './util';

/** Code packed with Dean Edwards' packer: eval(function(p,a,c,k,e,d)…). */
export function unpack(code: string): string {
  const m = /\}\s*\(\s*'((?:[^'\\]|\\.)*)'\s*,\s*(\d+|\[\])\s*,\s*(\d+)\s*,\s*'((?:[^'\\]|\\.)*)'\s*\.split\('\|'\)/s.exec(code);
  if (!m) return '';
  const base = Number(m[2]) || 62;
  const words = m[4].split('|');
  const digit = (c: string) => (c <= '9' ? c.charCodeAt(0) - 48 : c >= 'a' ? c.charCodeAt(0) - 87 : c.charCodeAt(0) - 29);
  const num = (w: string) => [...w].reduce((n, c) => n * base + digit(c), 0);
  return m[1].replace(/\\(['"\\])/g, '$1').replace(/\b\w+\b/g, (w) => words[num(w)] || w);
}

type Video = { url: string; originalUrl: string; quality: string; headers?: Record<string, string>; subtitles?: { file: string; label: string }[] };

/** Most hosts: a page with the video's address in it, often inside packed code. */
async function plain(env: Env, url: string, label: string, headers: Record<string, any> = {}): Promise<Video[]> {
  const origin = new URL(url).origin;
  const page = await ask(env, url, { headers: { Referer: origin + '/', ...headers } });
  const packed = [...page.text.matchAll(/eval\(function\(p,a,c,k,e,[dr]\)[\s\S]*?\.split\('\|'\)[^<]*/g)].map((m) => unpack(m[0]));
  const text = [page.text, ...packed].join('\n').replace(/\\\//g, '/');
  const links = [...text.matchAll(/["'](https?:)?(\/\/[^"'\s<>\\]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?|\/[^"'\s<>\\]+?\.(?:m3u8|mp4)(?:\?[^"'\s<>\\]*)?)["']/g)].map((m) => new URL((m[1] ?? '') + m[2], page.url || url).href);
  const own = { Referer: origin + '/', Origin: origin };
  return [...new Set(links)].filter((l) => !/preview|thumb|sample/i.test(l)).map((l) => ({ url: l, originalUrl: l, quality: `${label}${/(\d{3,4})p/.exec(l)?.[0] ? ' ' + /(\d{3,4})p/.exec(l)![0] : ''}`.trim(), headers: own }));
}
async function streamTape(env: Env, url: string, label: string): Promise<Video[]> {
  const page = await ask(env, url.replace('/v/', '/e/'));
  const m = /getElementById\('(?:robot|no\w*)link'\)\.innerHTML\s*=\s*["']([^"']*)["']\s*\+\s*\(?["']([^"']*)["']\)?((?:\.substring\(\d+\))*)/.exec(page.text);
  if (!m) return [];
  let tail = m[2];
  for (const s of m[3].matchAll(/substring\((\d+)\)/g)) tail = tail.substring(Number(s[1]));
  const link = new URL((m[1] + tail).replace(/^\/*/, 'https://')).href + '&stream=1';
  return [{ url: link, originalUrl: link, quality: label }];
}
async function dood(env: Env, url: string, label: string): Promise<Video[]> {
  const page = await ask(env, url.replace('/d/', '/e/'));
  const base = new URL(page.url || url).origin;
  const pass = /\/pass_md5\/[^'"]+/.exec(page.text)?.[0];
  if (!pass) return [];
  const head = (await ask(env, base + pass, { headers: { Referer: page.url || url } })).text.trim();
  if (!/^https?:/.test(head)) return [];
  const rnd = Array.from({ length: 10 }, () => 'abcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 36)]).join('');
  const link = `${head}${rnd}?token=${pass.split('/').pop()}&expiry=${Date.now()}`;
  return [{ url: link, originalUrl: link, quality: label, headers: { Referer: base + '/' } }];
}
async function okru(env: Env, url: string, label: string): Promise<Video[]> {
  const page = await ask(env, url);
  const raw = /data-options="([^"]+)"/.exec(page.text)?.[1]?.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  if (!raw) return [];
  const meta = JSON.parse(JSON.parse(raw).flashvars.metadata);
  const heights: Record<string, string> = { mobile: '144p', lowest: '240p', low: '360p', sd: '480p', hd: '720p', full: '1080p', quad: '1440p', ultra: '2160p' };
  const list: Video[] = (meta.videos ?? []).map((v: any) => ({ url: v.url, originalUrl: v.url, quality: `${label} ${heights[v.name] ?? v.name}` }));
  if (meta.hlsManifestUrl) list.push({ url: meta.hlsManifestUrl, originalUrl: meta.hlsManifestUrl, quality: label });
  return list.reverse();
}
/** An HLS master playlist → one entry per quality. */
async function variants(env: Env, url: string, label: string, headers: Record<string, any> = {}): Promise<Video[]> {
  const list = await ask(env, url, { headers });
  const out: Video[] = [];
  for (const m of list.text.matchAll(/#EXT-X-STREAM-INF:([^\n]*)\n\s*([^#\s][^\n]*)/g)) {
    const u = new URL(m[2].trim(), list.url || url).href;
    out.push({ url: u, originalUrl: u, quality: `${label} ${/RESOLUTION=\d+x(\d+)/.exec(m[1])?.[1] ?? ''}p`.trim(), headers });
  }
  return out.length ? out : [{ url, originalUrl: url, quality: label, headers }];
}

/** Every name → what opens it. The arguments differ per host: the address comes first, the label is the last text. */
export function hostFunctions(env: Env): Record<string, (...a: any[]) => Promise<any>> {
  const label = (a: any[], url: string) => [...a].slice(1).reverse().find((x) => typeof x === 'string' && x && !/^https?:/.test(x) && x.length < 60) ?? hostOf(url);
  const heads = (a: any[]) => a.slice(1).find((x) => x && typeof x === 'object' && !Array.isArray(x)) ?? {};
  const out: Record<string, (...a: any[]) => Promise<any>> = {};
  for (const n of ['sibnet', 'myTv', 'voe', 'vidBom', 'streamlare', 'sendVid', 'yourUpload', 'gogoCdn', 'mp4Upload', 'streamWish', 'filemoon', 'vidoza', 'mixdrop', 'luluvdo', 'vidHide', 'vidmoly'])
    out[n + 'Extractor'] = (...a) => plain(env, String(a[0]), label(a, a[0]), heads(a));
  out.streamTapeExtractor = (...a) => streamTape(env, String(a[0]), label(a, a[0]));
  out.doodExtractor = (...a) => dood(env, String(a[0]), label(a, a[0]));
  out.okruExtractor = (...a) => okru(env, String(a[0]), label(a, a[0]));
  out.m3u8Extractor = (...a) => variants(env, String(a[0]), label(a, a[0]), heads(a));
  return out;
}
export { kindOf };
