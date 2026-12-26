// Repositories and extensions made for other apps: recognised here, run by src/extRuntime. Shared by the desktop's
// main process and Android.
import type { ContentType, ExtMeta, ForeignFormat, RepoResult } from '../types';
import { readJson } from './repoAny';

export const FORMAT_NAME: Record<ForeignFormat, string> = { sora: 'Sora / Luna', mangayomi: 'Mangayomi', miru: 'Miru', seanime: 'Seanime', stremio: 'Stremio' };

const str = (v: unknown) => (v == null ? '' : String(v));
const idPart = (v: unknown) => str(v).toLowerCase().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const LANGS: Record<string, string> = { english: 'en', spanish: 'es', español: 'es', french: 'fr', german: 'de', italian: 'it', arabic: 'ar', portuguese: 'pt', russian: 'ru', japanese: 'ja', indonesian: 'id', turkish: 'tr', polish: 'pl', vietnamese: 'vi', hindi: 'hi', chinese: 'zh', korean: 'ko' };
/** "English (Dubbed)" → en; "en" stays; anything unclear is every language. */
function langOf(v: unknown): string {
  const t = str(v).trim().toLowerCase();
  if (/^[a-z]{2,3}([-_][a-z]{2,4})?$/.test(t) && !LANGS[t]) return t === 'multi' ? 'all' : t.replace('_', '-');
  const named = Object.keys(LANGS).filter((n) => t.includes(n));
  return named.length === 1 ? LANGS[named[0]] : 'all';
}
const ADULT = /hentai|porn|xxx|\bjav|rule ?34|18\+|\bsex/i;
const yes = (v: unknown) => v === true || v === 1 || v === 'true';

function abs(u: unknown, base: string): string | undefined {
  try {
    return u ? new URL(str(u), base).href : undefined;
  } catch {
    return undefined;
  }
}

/** What an app's files are called, for a clear answer instead of "not a repository". */
function cannotRun(data: any): string | undefined {
  const list = Array.isArray(data) ? data : [];
  if (Array.isArray(data?.pluginLists) || list.some((x) => /\.cs3(?:$|\?)/i.test(str(x?.url)))) return 'CloudStream';
  if (list.some((x) => /\.aix(?:$|\?)/i.test(str(x?.file ?? x?.downloadURL))) || (Array.isArray(data?.sources) && data.sources.some((x: any) => /\.aix(?:$|\?)/i.test(str(x?.downloadURL))))) return 'Aidoku';
  if (data?.buildTime && Array.isArray(data?.sources)) return 'Paperback';
  if (list.some((x) => /lnreader/i.test(str(x?.url)) && x?.site)) return 'LNReader';
  return undefined;
}

const isSora = (x: any) => x && typeof x === 'object' && typeof x.scriptUrl === 'string' && (x.sourceName || x.searchBaseUrl);
const isMangayomi = (x: any) => x && typeof x === 'object' && 'sourceCodeUrl' in x && ('itemType' in x || 'isManga' in x || 'typeSource' in x);
const isMiru = (x: any) => x && typeof x === 'object' && typeof x.package === 'string' && typeof x.url === 'string' && /^(bangumi|manga|fikushon)$/.test(str(x.type));
const isSeanime = (x: any) => x && typeof x === 'object' && /^(onlinestream-provider|manga-provider|anime-torrent-provider|plugin|custom-source)$/.test(str(x.type)) && (x.manifestURI || x.payloadURI || x.payload);
const isStremio = (x: any) => x && typeof x === 'object' && x.id && x.name && Array.isArray(x.resources) && Array.isArray(x.types);

function soraMeta(x: any, at: string): ExtMeta | null {
  const kind = str(x.type);
  if (/novel/i.test(kind) && !/anime|movie|show/i.test(kind)) return null; // text, nothing to watch or look at
  const manga = /manga/i.test(kind);
  const script = abs(x.scriptUrl ?? x.scriptURL, at);
  if (!script) return null;
  const { sourceName, baseUrl, searchBaseUrl, asyncJS, streamAsyncJS, streamType, language, languageType, quality } = x;
  return {
    id: `sora.${idPart(x.sourceName)}${/dub/i.test(str(language)) && !/dub/i.test(str(sourceName)) ? '.dub' : ''}`,
    name: str(sourceName).trim() || 'Sora module',
    version: str(x.version) || '1.0.0',
    lang: langOf(language),
    type: manga ? 'manga' : 'anime',
    nsfw: ADULT.test(`${sourceName} ${kind} ${baseUrl}`),
    icon: abs(x.iconUrl ?? x.iconURL, at),
    description: [`Sora module`, language && str(language), baseUrl && str(baseUrl).replace(/^https?:\/\/|\/$/g, '')].filter(Boolean).join(' · '),
    script,
    repo: '',
    format: 'sora',
    info: JSON.parse(JSON.stringify({ baseUrl, searchBaseUrl, asyncJS: asyncJS === true || asyncJS === 'true', streamAsyncJS: streamAsyncJS === true || streamAsyncJS === 'true', streamType, language, languageType, quality, type: kind })),
  };
}

function mangayomiMeta(x: any, at: string): ExtMeta | null {
  // 0 is Dart, which only Mangayomi itself can run; 1 is JavaScript. 2 is a novel.
  const js = x.sourceCodeLanguage === 1 || /\.js(?:$|\?)/i.test(str(x.sourceCodeUrl));
  if (!js || x.itemType === 2) return null;
  const script = abs(x.sourceCodeUrl, at);
  if (!script) return null;
  const { name, lang, baseUrl, apiUrl, itemType, isManga, id, typeSource, additionalParams, dateFormat, dateFormatLocale, hasCloudflare } = x;
  return {
    id: `mangayomi.${idPart(id ?? `${name}-${lang}`)}`,
    name: str(name),
    version: str(x.version) || '1.0.0',
    lang: langOf(lang),
    type: itemType === 0 || (itemType == null && yes(isManga)) ? 'manga' : 'anime',
    nsfw: yes(x.isNsfw) || ADULT.test(str(name)),
    icon: abs(x.iconUrl, at),
    description: ['Mangayomi source', str(baseUrl).replace(/^https?:\/\/|\/$/g, '')].filter(Boolean).join(' · '),
    script,
    repo: '',
    format: 'mangayomi',
    info: JSON.parse(JSON.stringify({ id, name, lang, baseUrl, apiUrl, itemType, isManga, typeSource, additionalParams, dateFormat, dateFormatLocale, hasCloudflare })),
  };
}

function miruMeta(x: any, at: string): ExtMeta | null {
  // Novels, and the newer ones written in Go, which only Miru itself can run.
  if (x.type === 'fikushon' || (!/\.js(?:$|\?)/i.test(str(x.url)) && str(x.url) !== 'https://x/')) return null;
  // The list names the file; the files are in repo/ next to it.
  const script = /^https?:/i.test(str(x.url)) ? str(x.url) : abs(`repo/${x.url}`, at);
  if (!script) return null;
  return {
    id: `miru.${idPart(x.package)}`,
    name: str(x.name) || str(x.package),
    version: str(x.version).replace(/^v/i, '') || '1.0.0',
    lang: langOf(x.lang),
    type: x.type === 'manga' ? 'manga' : 'anime',
    nsfw: yes(x.nsfw) || ADULT.test(`${x.name} ${x.package}`),
    icon: abs(x.icon, at),
    description: ['Miru extension', str(x.webSite).replace(/^https?:\/\/|\/$/g, '')].filter(Boolean).join(' · '),
    script,
    repo: '',
    format: 'miru',
    info: { package: str(x.package), name: str(x.name), webSite: str(x.webSite), type: x.type, lang: str(x.lang) },
  };
}

function seanimeMeta(x: any, at: string): ExtMeta | null {
  if (!/^(onlinestream|manga)-provider$/.test(str(x.type))) return null; // torrents and changes to Seanime itself
  const script = abs(x.payloadURI ?? x.manifestURI, at);
  if (!script) return null;
  return {
    id: `seanime.${idPart(x.id)}`,
    name: str(x.name) || str(x.id),
    version: str(x.version) || '1.0.0',
    lang: langOf(x.lang),
    type: x.type === 'manga-provider' ? 'manga' : 'anime',
    nsfw: yes(x.nsfw) || ADULT.test(`${x.name} ${x.description}`),
    icon: abs(x.icon, at),
    description: ['Seanime provider', str(x.description)].filter(Boolean).join(' · ').slice(0, 200),
    script,
    repo: '',
    format: 'seanime',
    info: { type: x.type, ...(x.payloadURI ? { language: x.language, userConfig: x.userConfig } : { manifest: true }) },
  };
}

function stremioMeta(x: any, at: string): ExtMeta | null {
  const can = x.resources.map((r: any) => r?.name ?? r);
  if (!can.includes('stream')) throw new Error(`“${x.name}” is a Stremio add-on that only adds ${can.join(' and ') || 'nothing'}: it has no videos of its own.`);
  if (x.behaviorHints?.configurationRequired) throw new Error(`“${x.name}” has to be set up first. Open its page, choose your options, and paste the link it gives you.`);
  const base = at.replace(/\/manifest\.json.*$/i, '');
  const { catalogs, resources, types, idPrefixes } = x;
  return {
    id: `stremio.${idPart(x.id)}`,
    name: str(x.name),
    version: str(x.version) || '1.0.0',
    lang: 'all',
    type: 'anime',
    nsfw: yes(x.behaviorHints?.adult) || ADULT.test(str(x.name)),
    icon: abs(x.logo, at),
    description: ['Stremio add-on', str(x.description)].filter(Boolean).join(' · ').slice(0, 200),
    script: at,
    repo: '',
    format: 'stremio',
    info: { base, resources, types, idPrefixes, catalogs: (catalogs ?? []).slice(0, 30) },
  };
}

/** The same, for a list or a single one of them. */
const KINDS: { format: ForeignFormat; is: (x: any) => boolean; meta: (x: any, at: string) => ExtMeta | null; left: string }[] = [
  { format: 'sora', is: isSora, meta: soraMeta, left: 'novels' },
  { format: 'mangayomi', is: isMangayomi, meta: mangayomiMeta, left: 'written in Dart (only Mangayomi itself runs those) or novels' },
  { format: 'miru', is: isMiru, meta: miruMeta, left: 'novels or ones written in Go (only Miru itself runs those)' },
  { format: 'seanime', is: isSeanime, meta: seanimeMeta, left: 'plugins and torrent providers for Seanime itself' },
  { format: 'stremio', is: isStremio, meta: stremioMeta, left: '' },
];

function ownerOf(url: string): string {
  try {
    const u = new URL(url);
    const p = u.pathname.split('/').filter(Boolean);
    if (/^(raw\.githubusercontent|github)\.com$/.test(u.hostname) && p.length > 1) return `${p[0]}/${p[1]}`;
    if (u.hostname === 'cdn.jsdelivr.net' && p[0] === 'gh') return `${p[1]}/${p[2]?.split('@')[0]}`;
    if (/\.github\.io$/.test(u.hostname)) return `${u.hostname.split('.')[0]}${p.length > 1 ? '/' + p[0] : ''}`;
    return u.hostname;
  } catch {
    return url;
  }
}

/** A catalogue that only links to each module's own file ({ modules: [{ manifestUrl }] }): those links. */
function manifestLinks(data: any, at: string): string[] {
  const list: any[] = Array.isArray(data) ? data : (data?.modules ?? data?.data ?? data?.sources ?? []);
  if (!Array.isArray(list)) return [];
  return [...new Set(list.map((x) => abs(typeof x === 'string' ? (/\.json(?:$|\?)/i.test(x) ? x : '') : (x?.manifestUrl ?? x?.manifestURL ?? x?.moduleUrl ?? x?.jsonUrl ?? x?.metadataUrl), at)).filter((u): u is string => !!u && /^https?:/i.test(u)))];
}

/**
 * Reads another app's repository. Null: it isn't one of those (then it may be one of ours). Throws when it is one
 * that can't run here, with the reason.
 */
export async function parseForeign(data: any, indexUrl: string, repoUrl: string, get: (url: string) => Promise<string>): Promise<RepoResult | null> {
  if (!data || typeof data !== 'object') return null;
  const never = cannotRun(data);
  if (never) throw new Error(`This is a ${never} repository. Its extensions are programs made for the ${never} app and can’t run in Lumina. Aniyomi, Mihon, Mangayomi, Sora, Miru, Seanime and Stremio ones can.`);
  let items: any[] = Array.isArray(data) ? data : [data];
  if (!Array.isArray(data)) for (const k of ['modules', 'extensions', 'sources', 'data']) if (Array.isArray(data[k]) && data[k].some((x: any) => KINDS.some((f) => f.is(x)))) items = data[k];
  let kind = KINDS.find((k) => items.some(k.is));
  // Where each entry's own relative links start.
  const from = new Map<any, string>();
  if (!kind) {
    const links = manifestLinks(data, indexUrl).slice(0, 400);
    if (!links.length) return null;
    const first = await get(links[0]).then(readJson).catch(() => null);
    const next = links.length > 1 && !KINDS.some((k) => k.is(first)) ? await get(links[1]).then(readJson).catch(() => null) : null;
    if (![first, next].some((x) => KINDS.some((k) => k.is(x)))) return null;
    items = [];
    const todo = [...links];
    const one = async (): Promise<void> => {
      const u = todo.shift();
      if (!u) return;
      const x = await get(u).then(readJson).catch(() => null);
      if (x) (items.push(x), from.set(x, u));
      return one();
    };
    await Promise.all(Array.from({ length: 8 }, one));
    kind = KINDS.find((k) => items.some(k.is));
    if (!kind) return null;
  }
  const { format, is, meta, left } = kind;
  const all = items.filter(is);
  const name = !Array.isArray(data) && data.name && items[0] !== data ? str(data.name) : all.length === 1 && items[0] === data ? '' : `${ownerOf(indexUrl)} (${FORMAT_NAME[format]})`;
  const extensions: ExtMeta[] = [];
  const ids = new Set<string>();
  for (const x of all) {
    const m = meta(x, from.get(x) ?? indexUrl);
    if (!m || /^\w+\.$/.test(m.id)) continue;
    for (let n = 2, id = m.id; ids.has(m.id); n++) m.id = `${id}-${n}`;
    ids.add(m.id);
    extensions.push({ ...m, repo: repoUrl });
  }
  if (!extensions.length) throw new Error(`This is a ${FORMAT_NAME[format]} repository, but nothing in it can run in Lumina: it only has ${left || 'other kinds of extensions'}.`);
  const title = name || extensions[0].name;
  for (const e of extensions) e.repoName = title;
  extensions.sort((a, b) => a.name.localeCompare(b.name));
  return { url: repoUrl, name: title, extensions };
}

/** Other places these projects keep their list, next to an index.json that isn't there or isn't all. */
export function foreignCandidates(base: string): string[] {
  return ['anime_index.json', 'modules.json', 'marketplace/main.json', 'manifest.json', 'repo.json', 'plugins.json'].map((f) => `${base}/${f}`);
}
/** Mangayomi keeps anime and manga in two files: the one that goes with this. */
export function sisterIndex(url: string): string | null {
  const m = /^(.*\/)(anime_index|index)\.json((?:[?#].*)?)$/.exec(url);
  return m ? `${m[1]}${m[2] === 'index' ? 'anime_index' : 'index'}.json${m[3]}` : null;
}

// ───────────────────────── Installing ─────────────────────────
/** An installed script starts with this line, so whoever runs it knows how. The script itself stays as it was. */
const MARK = '/*lumina-format ';
export const withMark = (format: ForeignFormat, info: Record<string, any> | undefined, code: string) => `${MARK}${JSON.stringify({ format, info: info ?? {} }).replace(/\*\//g, '*\\/')}*/\n${code}`;
export function readMark(code: string): { format: ForeignFormat; info: Record<string, any>; code: string } | null {
  if (!code.startsWith(MARK)) return null;
  const end = code.indexOf('*/\n');
  return { ...JSON.parse(code.slice(MARK.length, end)), code: code.slice(end + 3) };
}

const NOT_ONE = 'isn’t an extension Lumina can run. It knows Aniyomi and Mihon .apk files, and .js ones made for Lumina, Mangayomi, Sora, Miru or Seanime.';
/** One script added by hand (a link or a file): what it is, ready to be saved. */
export async function loneScript(name: string, script: string, code: string): Promise<{ meta: ExtMeta; code: string }> {
  const id = `custom.${idPart(name) || 'extension'}`;
  const meta: ExtMeta = { id, name, version: '1.0.0', lang: 'all', type: 'anime', nsfw: false, script, repo: 'custom', repoName: 'Added by you' };
  const other = scriptFormat(code);
  if (!other) {
    if (/<html|<!doctype/i.test(code.slice(0, 500))) throw new Error('That link opens a web page, not an extension file. Use the page’s direct download link.');
    if (!/module\.exports|exports\./.test(code)) throw new Error(`That file ${NOT_ONE}`);
    return { meta, code };
  }
  const { info, description, name: own, version, lang, type, nsfw, icon, id: known } = other.meta;
  Object.assign(meta, { info, format: other.format, name: own || name, version: version ?? '1.0.0', lang: lang ?? 'all', type: type ?? 'anime', nsfw: !!nsfw, icon, description, id: known && !/\.$/.test(known) ? known : id });
  return { meta, code: withMark(other.format, info, await plainJs(code)) };
}

/** What a lone script is, from what's written in it. Null: Lumina's own format, or nothing known. */
export function scriptFormat(code: string): { format: ForeignFormat; meta: Partial<ExtMeta> } | null {
  if (/==MiruExtension==/.test(code)) {
    const tag = (n: string) => new RegExp(`^//\\s*@${n}\\s+(.+)$`, 'mi').exec(code)?.[1].trim();
    const x = { package: tag('package') ?? tag('name'), name: tag('name'), version: tag('version'), lang: tag('lang'), type: tag('type') ?? 'bangumi', nsfw: tag('nsfw'), icon: tag('icon'), webSite: tag('webSite'), url: 'https://x/' };
    const m = miruMeta(x, 'https://x/');
    if (!m) throw new Error('That Miru extension is for novels, which Lumina can’t show.');
    return { format: 'miru', meta: m };
  }
  if (/\bextends\s+MProvider\b/.test(code)) {
    const raw = /mangayomiSources\s*=\s*(\[[\s\S]*?\])\s*;?\s*(?:\n|$)/.exec(code)?.[1] ?? '[]';
    let x: any = {};
    try {
      x = JSON.parse(raw.replace(/,\s*([\]}])/g, '$1'))[0] ?? {};
    } catch {
      // Not strict JSON: the fields that matter.
      for (const k of ['name', 'lang', 'baseUrl', 'apiUrl', 'iconUrl', 'version']) x[k] = new RegExp(`["']?${k}["']?\\s*:\\s*["']([^"']*)["']`).exec(raw)?.[1];
      x.itemType = Number(/["']?itemType["']?\s*:\s*(\d)/.exec(raw)?.[1] ?? (/["']?isManga["']?\s*:\s*true/.test(raw) ? 0 : 1));
    }
    const { id: _, ...rest } = x;
    const m = mangayomiMeta({ ...rest, sourceCodeUrl: 'https://x/x.js', sourceCodeLanguage: 1 }, 'https://x/');
    if (!m) throw new Error('That Mangayomi source is for novels, which Lumina can’t show.');
    return { format: 'mangayomi', meta: m };
  }
  if (/\bclass\s+Provider\b/.test(code) && /\bfind(EpisodeServer|ChapterPages)\s*\(/.test(code)) {
    const type = /\bfindChapterPages\s*\(/.test(code) ? 'manga-provider' : 'onlinestream-provider';
    return { format: 'seanime', meta: { type: type === 'manga-provider' ? 'manga' : 'anime', info: { type }, description: 'Seanime provider' } };
  }
  if (/\bfunction\s+searchResults\s*\(/.test(code) && /\bextract(StreamUrl|Images)\b/.test(code)) {
    const manga = /\bfunction\s+extractImages\s*\(/.test(code);
    return { format: 'sora', meta: { type: manga ? 'manga' : 'anime', info: { asyncJS: true, type: manga ? 'mangas' : 'anime' }, description: 'Sora module' } };
  }
  return null;
}

/** A script from a list that doesn't say who it was made for: the script itself does. */
export async function ownOrForeign(meta: ExtMeta, code: string): Promise<{ meta: ExtMeta; code: string }> {
  if (/module\.exports|exports\./.test(code)) return { meta, code };
  const other = scriptFormat(code);
  if (!other) throw new Error(`“${meta.name}” ${NOT_ONE}`);
  const { info, type } = other.meta;
  return { meta: { ...meta, format: other.format, info, type: type ?? meta.type }, code: withMark(other.format, info, await plainJs(code)) };
}

/** Gets a foreign extension ready to be saved: its script (found through its manifest if need be), marked. */
export async function foreignInstall(meta: ExtMeta, get: (url: string) => Promise<string>, check: (code: string) => Promise<void>): Promise<{ meta: ExtMeta; code: string }> {
  const format = meta.format!;
  if (format === 'stremio') {
    const fresh = readJson(await get(meta.script));
    const m = isStremio(fresh) ? stremioMeta(fresh, meta.script)! : meta;
    return { meta: { ...meta, version: m.version, info: m.info }, code: withMark(format, m.info, '') };
  }
  let { script, info } = meta;
  if (format === 'seanime' && info?.manifest) {
    const man = readJson(await get(script));
    const m = seanimeMeta({ ...man, type: man.type ?? info.type }, script);
    if (!m || (!man.payloadURI && !man.payload)) throw new Error('its manifest names no script');
    info = { ...m.info, language: man.language, manifest: undefined };
    const code = man.payload ? str(man.payload) : await get(m.script);
    return { meta: { ...meta, version: m.version }, code: withMark(format, info, await plainJs(code, man.language)) };
  }
  const code = await get(script);
  await check(code);
  return { meta, code: withMark(format, info, await plainJs(code, info?.language)) };
}
/** TypeScript providers: the types are taken out, nothing else changes. */
export async function plainJs(code: string, language?: unknown): Promise<string> {
  try {
    if (!/typescript/i.test(str(language))) {
      new Function(code.replace(/^\s*(?:import|export)\b[^\n]*$/gm, ''));
      return code;
    }
  } catch {
    // Doesn't read as JavaScript (or the app doesn't allow checking): the types may be why.
    if (!/:\s*(?:string|number|boolean|any|Promise<)|\binterface\s+\w+\s*\{/.test(code)) return code;
  }
  const { transform } = await import('sucrase');
  return transform(code, { transforms: ['typescript'], disableESTransforms: true }).code;
}
export type { ContentType };
