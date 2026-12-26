// Repositories in formats nobody told Lumina about: files that aren't quite JSON, lists with other field names,
// lists of repositories, and GitHub projects without an index. Used after every known format was tried, so a
// repository made tomorrow has a good chance of just working. Shared by the desktop's main process and Android.
import type { ContentType, ExtMeta } from '../types';

/** JSON as people write it: a byte-order mark, comments and trailing commas are fine. */
export function readJson(text: string): any {
  const t = text.replace(/^\uFEFF/, '').trim();
  try {
    return JSON.parse(t);
  } catch (e) {
    if (!/^[[{]|^\/[/*]/.test(t)) throw e;
    // Strings are matched first, so what looks like a comment inside one stays.
    const clean = t
      .replace(/("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (_, s) => s ?? '')
      .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[\]}])/g, (_, s) => s ?? '');
    return JSON.parse(clean);
  }
}

const str = (v: unknown) => (v == null || typeof v === 'object' ? '' : String(v).trim());
const pick = (x: any, ...keys: string[]) => {
  for (const k of keys) {
    const v = str(x[k]);
    if (v) return v;
  }
  return '';
};
const isObj = (x: any) => !!x && typeof x === 'object' && !Array.isArray(x);
const FILE = /\.(?:js|ts|apk)(?:$|[?#])/i;
const LINKS = ['script', 'scriptUrl', 'scriptURL', 'apk', 'apkUrl', 'sourceCodeUrl', 'payloadURI', 'downloadUrl', 'downloadURL', 'download', 'file', 'fileUrl', 'src', 'path', 'url', 'link', 'js', 'code', 'main'];
/** The file of one entry: under a usual name first, then any text that ends like one. */
function fileOf(x: any): string {
  for (const k of LINKS) if (FILE.test(str(x[k]))) return str(x[k]);
  for (const v of [...Object.values(x), ...Object.values(x).filter(isObj).flatMap((o: any) => Object.values(o))]) if (typeof v === 'string' && FILE.test(v)) return v.trim();
  return '';
}

/** Entries with a name and a file, wherever they are in the data. Null: there are none. */
export function anyExtensions(data: any, indexUrl: string, repoUrl: string, repoName: string): ExtMeta[] | null {
  let best: any[] = [];
  const walk = (v: any, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 4) return;
    // { "my-source": { … } }: the key is the id.
    const list = Array.isArray(v) ? v : Object.entries(v).map(([k, x]) => (isObj(x) ? { id: k, ...(x as object) } : x));
    const good = list.filter((x) => isObj(x) && pick(x, 'name', 'title', 'sourceName', 'displayName', 'label', 'id', 'pkg', 'packageName') && fileOf(x));
    if (good.length > best.length) best = good;
    for (const x of list.slice(0, 50)) walk(x, depth + 1);
  };
  walk(data, 0);
  const abs = (u: string) => {
    try {
      return new URL(u, indexUrl).href;
    } catch {
      return undefined;
    }
  };
  const out: ExtMeta[] = [];
  const ids = new Set<string>();
  for (const x of best) {
    const file = fileOf(x);
    const apk = /\.apk(?:$|[?#])/i.test(file);
    // Mihon's layout: only the file's name, and the files are in apk/.
    const script = abs(apk && !file.includes('/') ? `apk/${file}` : file);
    const name = pick(x, 'name', 'title', 'sourceName', 'displayName', 'label', 'id', 'pkg', 'packageName');
    const id = pick(x, 'pkg', 'packageName', 'package', 'id', 'identifier', 'key', 'slug') || name;
    const safe = id.replace(/[^\w.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 100);
    if (!script || !safe || ids.has(safe)) continue;
    ids.add(safe);
    const about = `${pick(x, 'type', 'category', 'contentType', 'kind', 'itemType', 'mediaType')} ${x.isManga === true ? 'manga' : ''}`;
    const type: ContentType = /multi|both/i.test(about) ? 'multi' : /manga|manhwa|comic|webtoon|image/i.test(about) ? 'manga' : /anime|video|movie|show|stream/i.test(about) ? 'anime' : apk ? (/anime/i.test(`${id} ${file}`) ? 'anime' : 'manga') : 'anime';
    const lang = (pick(x, 'lang', 'language', 'locale') || str(x.languages?.[0]) || 'all').toLowerCase();
    const sha = pick(x, 'sha256', 'hash', 'checksum').replace(/^sha256[:-]/i, '');
    out.push({
      id: safe,
      name: name.replace(/^(Aniyomi|Tachiyomi|Mihon):\s*/i, ''),
      version: pick(x, 'version', 'versionName', 'ver', 'versionCode', 'code').replace(/^v/i, '') || '1.0.0',
      lang: /^[a-z]{2,3}(-[a-z]{2,4})?$/.test(lang) ? lang : 'all',
      type,
      nsfw: [x.nsfw, x.isNsfw, x.adult, x.is18].some((v) => v === true || v === 1 || v === 'true') || /nsfw|18\+|hentai/i.test(`${pick(x, 'contentRating', 'contentWarning', 'rating')} ${name}`),
      icon: abs(pick(x, 'icon', 'iconUrl', 'iconURL', 'logo', 'image', 'thumbnail')) || undefined,
      description: pick(x, 'description', 'desc', 'summary').slice(0, 200) || undefined,
      script,
      sha256: /^[a-f0-9]{64}$/i.test(sha) ? sha.toLowerCase() : undefined,
      repo: repoUrl,
      repoName,
      ...(apk ? { apk: type === 'anime' ? ('Aniyomi' as const) : ('Mihon/Tachiyomi' as const) } : {}),
    });
    if (out[out.length - 1].icon === indexUrl) out[out.length - 1].icon = undefined;
  }
  return out.length ? out : null;
}

const REPO_LINK = /^(?:https?:\/\/\S+(?:\.json|\.pb|\.pb\.gz)(?:[?#]\S*)?|https?:\/\/(?:www\.)?(?:github|gitlab|codeberg)\.(?:com|org)\/[^/\s]+\/[^/\s]+\/?\S*|[a-z][\w+.-]*:\/\/add-repo\S+)$/i;
/** A list of repositories: plain text with a link on each line, or JSON that names their links. */
export function repoLinks(data: any): string[] {
  const out = new Set<string>();
  if (typeof data === 'string') {
    const lines = data.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^(#|\/\/)/.test(l));
    for (const l of lines) {
      const u = /[a-z][\w+.-]*:\/\/[^\s<>"')\]]+/i.exec(l)?.[0];
      if (u && REPO_LINK.test(u)) out.add(u);
    }
    // Mostly something else: not a list.
    return out.size && out.size >= lines.length / 3 ? [...out] : [];
  }
  const list = Array.isArray(data) ? data : ['repos', 'repositories', 'repoUrls', 'repo_urls', 'urls', 'links', 'sources', 'extensions', 'data'].map((k) => data?.[k]).find(Array.isArray);
  for (const x of list ?? []) {
    const u = typeof x === 'string' ? x.trim() : isObj(x) ? pick(x, 'indexUrl', 'index', 'repoUrl', 'repo', 'repository', 'manifestUrl', 'url', 'link', 'baseUrl') : '';
    if (REPO_LINK.test(u)) out.add(u);
  }
  return [...out];
}

/** Files that say how a project is built, not what it offers. */
const NOT_LISTS = /(^|\/)(package(-lock)?|tsconfig[\w.-]*|composer|deno|renovate|biome|jsconfig|\.[^/]*|settings|launch|vercel|firebase|wrangler)\.json$|(^|\/)(node_modules|tests?|__tests__|\.github|\.vscode|gradle|src\/main\/res)\//i;
export interface GithubTree {
  /** Files that may be an index, likeliest first. */
  indexes: string[];
  apks: string[];
  scripts: string[];
  /** Every other .json: each may describe one module. */
  json: string[];
}
/** A GitHub project's list of files (the "git/trees" API) → what in it could be a repository. */
export function readGithubTree(tree: any, base: string, folder: string): GithubTree {
  const files: string[] = (tree?.tree ?? [])
    .filter((f: any) => f?.type === 'blob' && typeof f.path === 'string' && (!folder || f.path.startsWith(folder)) && !NOT_LISTS.test(f.path))
    .map((f: any) => f.path);
  const link = (p: string) => `${base}/${p.split('/').map(encodeURIComponent).join('/')}`;
  const rank = (p: string) => {
    const n = p.split('/').pop()!.toLowerCase();
    const r = [/^index\.min\.json$/, /^index\.json$/, /^index\.pb(\.gz)?$/, /index[\w.-]*\.json$/, /^(repo|repository|extensions?|modules?|sources?|plugins?|providers?|manifest|list|marketplace|main)[\w.-]*\.json$/, /\.pb(\.gz)?$/].findIndex((re) => re.test(n));
    return r < 0 ? 99 : r * 10 + p.split('/').length;
  };
  const by = (re: RegExp) => files.filter((p) => re.test(p));
  const indexes = by(/\.(json|pb|pb\.gz)$/i).filter((p) => rank(p) < 99).sort((a, b) => rank(a) - rank(b));
  return {
    indexes: indexes.slice(0, 8).map(link),
    apks: by(/\.apk$/i).map(link),
    scripts: by(/\.(js|ts)$/i).filter((p) => !/(^|\/)(gulpfile|webpack|rollup|vite|eslint|jest|scripts?\/|build|\.min\.js)/i.test(p)).slice(0, 80).map(link),
    json: by(/\.json$/i).slice(0, 200).map(link),
  };
}
