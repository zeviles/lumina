// Repository index parsing, shared by the desktop main process and the Android bridge.
import type { ContentType, ExtMeta, RepoResult } from '../types';
import { foreignCandidates, parseForeign, sisterIndex } from './foreign';
import { isPbUrl, parsePbRepo } from './pbRepo';
import { anyExtensions, readGithubTree, readJson, repoLinks } from './repoAny';
import { scriptFormat } from './foreign';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/**
 * Lumina repository index (index.json):
 * {
 *   "name": "My repo", "maintainer": "...", "website": "https://...", "icon": "icon.png", "version": "1",
 *   "extensions": [
 *     { "id": "my-source", "name": "My Source", "version": "1.2.0", "type": "anime" | "manga" | "multi",
 *       "lang": "en", "nsfw": false, "script": "my-source.js", "sha256": "<hex>", "icon": "...", "description": "..." }
 *   ]
 * }
 */
export function parseRepoIndex(data: any, indexUrl: string, repoUrl: string): RepoResult {
  if (data && typeof data === 'object' && Array.isArray(data.extensionList?.extensions)) {
    return parseApkIndexV2(data, indexUrl, repoUrl);
  }
  const isApkEntry = (x: any) => x && typeof x === 'object' && ('apk' in x || 'pkg' in x);
  if (Array.isArray(data) && data.some(isApkEntry)) {
    return parseApkIndex(data, indexUrl, repoUrl);
  }
  // Same entries wrapped in an object ({ "extensions": [{ pkg, apk, … }] }).
  if (data && Array.isArray(data.extensions) && data.extensions.some(isApkEntry) && !data.extensions.some((x: any) => x?.script)) {
    return parseApkIndex(data.extensions, indexUrl, repoUrl);
  }
  // A GitHub releases API listing (or one release): the .apk assets of the newest releases.
  if (data && !Array.isArray(data) && Array.isArray(data.assets) && data.tag_name != null) data = [data];
  if (Array.isArray(data) && data.length === 0) throw new Error('Nothing to list there: no releases or extensions.');
  if (Array.isArray(data) && data.some((r) => Array.isArray(r?.assets))) {
    return apkLinksRepo(
      data.flatMap((r: any) => (r.assets ?? []).map((a: any) => String(a.browser_download_url ?? ''))),
      indexUrl,
      repoUrl,
    );
  }
  // Entries with other field names than the ones known here.
  const known = Array.isArray(data?.extensions) && data.extensions.some((x: any) => x?.id && x?.script);
  if (!known && data && typeof data === 'object') {
    const any = anyExtensions(data, indexUrl, repoUrl, str(data.name ?? data.title) || repoNameFromUrl(indexUrl, 'extensions'));
    if (any) return { url: repoUrl, name: any[0].repoName!, website: str(data.website) || undefined, ...(any.every((e) => e.apk) ? { apk: any[0].apk } : {}), extensions: any };
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.extensions)) {
    // Any other JSON that links to APKs (future or unusual index formats).
    const links: string[] = [];
    const walk = (v: any, depth: number) => {
      if (depth > 6 || links.length > 5000) return;
      if (typeof v === 'string') {
        if (/\.apk(?:$|[?#])/i.test(v)) links.push(v);
      } else if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
      else if (v && typeof v === 'object') Object.values(v).forEach((x) => walk(x, depth + 1));
    };
    walk(data, 0);
    if (links.length) return apkLinksRepo(links, indexUrl, repoUrl);
    throw new Error('No extensions found there: it isn’t a repository of any kind Lumina knows (Lumina, Aniyomi, Mihon, Mangayomi, Sora, Miru, Seanime, Stremio) and links to no .apk files.');
  }
  const name = String(data.name || repoUrl);
  // One entry with a broken link must not take the whole repository down.
  const abs = (u: unknown) => {
    try {
      return u ? new URL(String(u), indexUrl).href : undefined;
    } catch {
      return undefined;
    }
  };
  const extensions: ExtMeta[] = data.extensions
    .filter((x: any) => x && x.id && abs(x.script) && /^[\w.-]+$/.test(String(x.id)))
    .map((x: any) => ({
      id: String(x.id),
      name: String(x.name || x.id),
      version: String(x.version || '1.0.0'),
      lang: String(x.lang || 'all'),
      type: (['anime', 'manga', 'multi'].includes(x.type) ? x.type : 'anime') as ContentType,
      nsfw: Boolean(x.nsfw),
      icon: abs(x.icon),
      description: x.description ? String(x.description) : undefined,
      script: abs(x.script)!,
      sha256: typeof x.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(x.sha256) ? x.sha256.toLowerCase() : undefined,
      repo: repoUrl,
      repoName: name,
    }));
  return {
    url: repoUrl,
    name,
    maintainer: data.maintainer ? String(data.maintainer) : undefined,
    website: data.website ? String(data.website) : undefined,
    icon: abs(data.icon),
    version: data.version != null ? String(data.version) : undefined,
    extensions,
  };
}

/**
 * Aniyomi / Mihon / Tachiyomi repository (index.min.json): an array of
 * { name, pkg, apk, lang, code, version, nsfw: 0|1, sources: [{ name, lang, id, baseUrl }] }
 * with APKs under apk/ and icons under icon/<pkg>.png next to the index.
 * The plugins are Android APKs that only run inside those apps, so Lumina lists them (view only).
 */
function parseApkIndex(data: any[], indexUrl: string, repoUrl: string): RepoResult {
  const kind = data.some((x) => String(x?.pkg ?? '').includes('animeextension')) ? 'Aniyomi' : 'Mihon/Tachiyomi';
  const rel = (u: string) => {
    try {
      return new URL(u, indexUrl).href;
    } catch {
      return undefined;
    }
  };
  const extensions: ExtMeta[] = data
    .filter((x) => x && typeof x === 'object' && typeof x.pkg === 'string' && /^[\w.-]+$/.test(x.pkg) && x.apk)
    .map((x) => {
      const sources: any[] = Array.isArray(x.sources) ? x.sources : [];
      const sites = [...new Set(sources.map((s) => s?.baseUrl).filter(Boolean).map((u: string) => u.replace(/^https?:\/\//, '')))];
      return {
        id: x.pkg,
        name: String(x.name || x.pkg).replace(/^(Aniyomi|Tachiyomi|Mihon):\s*/i, ''),
        version: String(x.version ?? x.code ?? '1.0.0'),
        lang: String(x.lang || 'all'),
        type: (String(x.pkg).includes('animeextension') ? 'anime' : 'manga') as ContentType,
        nsfw: x.nsfw === 1 || x.nsfw === true,
        icon: rel(`icon/${x.pkg}.png`),
        description:
          (kind === 'Aniyomi'
            ? 'Aniyomi APK plugin (runs on PC through the Aniyomi bridge).'
            : 'Mihon/Tachiyomi APK plugin (runs on PC through the extension bridge).') +
(sites.length ? ` Sites: ${sites.slice(0, 4).join(', ')}${sites.length > 4 ? '…' : ''}` : ''),
        script: rel(/^https?:/.test(x.apk) ? x.apk : `apk/${x.apk}`) ?? String(x.apk),
        repo: repoUrl,
        repoName: '',
        apk: kind,
      };
    });
  const name = repoNameFromUrl(indexUrl, kind);
  for (const e of extensions) e.repoName = name;
  return { url: repoUrl, name, apk: kind, extensions };
}

/**
 * Mihon repository index v2 (index.json, used by Keiyoushi and others since 2026):
 * { name, extensionList: { extensions: [{ name, packageName, versionName, contentWarning,
 *   resources: { apkUrl, iconUrl }, sources: [{ id, name, language, homeUrl }] }] } }
 */
function parseApkIndexV2(data: any, indexUrl: string, repoUrl: string): RepoResult {
  const list: any[] = data.extensionList.extensions;
  const kind = list.some((x) => String(x?.packageName ?? '').includes('animeextension')) ? 'Aniyomi' : 'Mihon/Tachiyomi';
  const abs = (u: unknown) => {
    try {
      return u ? new URL(String(u), indexUrl).href : undefined;
    } catch {
      return undefined;
    }
  };
  const name = String(data.name || repoNameFromUrl(indexUrl, kind));
  const extensions: ExtMeta[] = list
    .filter((x) => x && typeof x.packageName === 'string' && /^[\w.-]+$/.test(x.packageName) && x.resources?.apkUrl)
    .map((x) => {
      const sources: any[] = Array.isArray(x.sources) ? x.sources : [];
      const langs = [...new Set(sources.map((s) => String(s?.language || '')).filter(Boolean))];
      const sites = [...new Set(sources.map((s) => s?.homeUrl).filter(Boolean).map((u: string) => u.replace(/^https?:\/\//, '')))];
      const anime = String(x.packageName).includes('animeextension');
      return {
        id: x.packageName,
        name: String(x.name || x.packageName).replace(/^(Aniyomi|Tachiyomi|Mihon):\s*/i, ''),
        version: String(x.versionName ?? x.versionCode ?? '1.0.0'),
        lang: langs.length === 1 ? langs[0] : 'all',
        type: (anime ? 'anime' : 'manga') as ContentType,
        nsfw: /NSFW/i.test(String(x.contentWarning ?? '')),
        icon: abs(x.resources.iconUrl),
        description:
          (anime ? 'Aniyomi APK plugin (runs on PC through the Aniyomi bridge).' : 'Mihon APK plugin (runs on PC through the extension bridge).') +
          (sites.length ? ` Sites: ${sites.slice(0, 4).join(', ')}${sites.length > 4 ? '…' : ''}` : ''),
        script: abs(x.resources.apkUrl)!,
        repo: repoUrl,
        repoName: name,
        apk: anime ? 'Aniyomi' : 'Mihon/Tachiyomi',
      } as ExtMeta;
    });
  return { url: repoUrl, name, website: data.contact?.website, icon: abs(data.iconUrl), apk: kind, extensions };
}

/**
 * A repository made from bare .apk links (a GitHub release, a web page or folder listing, an unknown JSON
 * format). Names, ids and anime/manga are guessed from the file names; installing an extension corrects
 * its type from the APK itself.
 */
export function apkLinksRepo(rawLinks: string[], baseUrl: string, repoUrl: string): RepoResult {
  const seen = new Set<string>();
  const extensions: ExtMeta[] = [];
  for (const raw of rawLinks) {
    let href: string;
    try {
      href = new URL(raw, baseUrl).href;
    } catch {
      continue;
    }
    if (!/\.apk(?:$|[?#])/i.test(href)) continue;
    const file = decodeURIComponent(new URL(href).pathname.split('/').pop() ?? '').replace(/\.apk$/i, '');
    // "tachiyomi-en.mangadex-v1.4.199" → lang "en", slug "mangadex", version "1.4.199"
    const m = /^(?:(tachiyomi|aniyomi|mihon|anikku|komikku|extension)[-_.])?(?:([a-z]{2,3}(?:-[a-z]+)?|all)\.)?(.+?)(?:[-_ ]v?(\d+(?:\.\d+)+))?$/i.exec(file);
    const slug = (m?.[3] ?? file).replace(/[^\w.-]+/g, '-');
    const id = `apk.${(m?.[2] ? m[2] + '.' : '') + slug}`.toLowerCase().replace(/[^\w.-]/g, '');
    if (!slug || seen.has(id)) continue; // newest release first: keep the first copy
    seen.add(id);
    const anime = /aniyomi|anikku|anime/i.test(file) || /aniyomi|anime/i.test(href);
    const pretty = slug
      .split(/[._-]+/)
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' ');
    extensions.push({
      id,
      name: pretty || file,
      version: m?.[4] ?? '1.0',
      lang: m?.[2] ?? 'all',
      type: anime ? 'anime' : 'manga',
      nsfw: false,
      description: `${anime ? 'Aniyomi' : 'Mihon'} APK (${file}.apk). Runs on PC through the extension bridge.`,
      script: href,
      repo: repoUrl,
      repoName: '',
      apk: anime ? 'Aniyomi' : 'Mihon/Tachiyomi',
    });
  }
  if (!extensions.length) throw new Error('No extensions or .apk files found at that link.');
  const kind = extensions.every((e) => e.type === 'anime') ? 'Aniyomi' : 'Mihon/Tachiyomi';
  const label = extensions.some((e) => e.type === 'anime') && kind !== 'Aniyomi' ? 'APK' : kind;
  const name = repoNameFromUrl(repoUrl.startsWith('http') ? repoUrl : baseUrl, label);
  for (const e of extensions) e.repoName = name;
  return { url: repoUrl, name, apk: kind, extensions };
}

/** Links in an HTML page (a GitHub Pages site, a folder listing…) to APKs and repository indexes. */
function linksInPage(html: string, base: string): { apks: string[]; indexes: string[] } {
  const apks: string[] = [];
  const indexes: string[] = [];
  for (const m of html.matchAll(/(?:href|src)\s*=\s*["']([^"'#]+)["']/gi)) {
    let u: string;
    try {
      u = new URL(m[1].replace(/&amp;/g, '&'), base).href;
    } catch {
      continue;
    }
    if (/\.apk(?:$|\?)/i.test(u)) apks.push(u);
    else if (/\/index(?:\.min)?\.json(?:$|\?)/i.test(u)) indexes.push(u);
  }
  return { apks, indexes: [...new Set(indexes)] };
}

/** Old-format indexes that only hold an "update your app" notice (Keiyoushi moved to index.json). */
function isPlaceholder(r: RepoResult) {
  return r.extensions.length > 0 && r.extensions.length <= 3 && r.extensions.every((e) => /outdated|update to/i.test(e.name));
}

function repoNameFromUrl(indexUrl: string, kind: string): string {
  try {
    const u = new URL(indexUrl);
    if (u.hostname === 'raw.githubusercontent.com' || u.hostname === 'github.com' || u.hostname === 'api.github.com') {
      const [owner, repo] = u.pathname.split('/').filter(Boolean).slice(u.hostname === 'api.github.com' ? 1 : 0);
      if (owner && repo) return `${owner}/${repo} (${kind})`;
    }
    // jsDelivr GitHub mirror: cdn.jsdelivr.net/gh/<owner>/<repo>@<branch>/…
    const jd = u.hostname === 'cdn.jsdelivr.net' && /^\/gh\/([^/]+)\/([^/@]+)/.exec(u.pathname);
    if (jd) return `${jd[1]}/${jd[2]} (${kind})`;
    // Gitea / Forgejo / Codeberg / GitLab raw links: <host>/<owner>/<repo>/raw/… or /-/raw/…
    const forge = /^\/([^/]+)\/([^/]+)\/(?:-\/)?raw\//.exec(u.pathname);
    if (forge) return `${forge[1]}/${forge[2]} (${kind})`;
    if (u.protocol.startsWith('http')) return `${u.hostname} (${kind})`;
  } catch {
    /* fall through */
  }
  return `${kind} repository`;
}

/**
 * Cleans up what someone pasted as a repository: app deep links (mihon://add-repo?url=…,
 * tachiyomi://, aniyomi://, …), links without https://, stray quotes and spaces.
 */
export function normalizeRepoInput(u: string): string {
  u = u.trim().replace(/^["'<]+|[">']+$/g, '');
  // Stremio writes its add-ons as stremio://host/manifest.json.
  u = u.replace(/^stremio:\/\//i, 'https://');
  // mangayomi://add-repo?…&anime_url=…&manga_url=…, sora://module?url=…
  const other = /^[a-z][\w+.-]*:\/\/[\w-]+\/?\?(?:.*&)?(?:anime_url|repo_url|manga_url|module_url)=([^&]+)/i.exec(u) ?? /^(?:sora|luna|tsumi|anymex|dar)[\w+.-]*:\/\/[\w-]+\/?\?(?:.*&)?url=([^&]+)/i.exec(u);
  if (other) return decodeURIComponent(other[1]);
  const deep = /^[a-z][\w+.-]*:\/\/add-repo\/?\?(?:.*&)?url=([^&]+)/i.exec(u);
  if (deep) u = decodeURIComponent(deep[1]);
  if (/^(www\.)?(github\.com|gitlab\.com|codeberg\.org|raw\.githubusercontent\.com)\//i.test(u) || /^[\w-]+(\.[\w-]+)+\/\S*$/.test(u)) {
    if (!/^[a-z][\w+.-]*:/i.test(u)) u = 'https://' + u;
  }
  return u;
}

/**
 * Index URLs to try, in order. When a folder or GitHub link resolves to …/index.json, the
 * Aniyomi/Mihon layouts are tried after it: the same folder's index.min.json and, for a GitHub
 * repo link, the `repo` branch those projects publish their index on, then the repo's releases.
 * Any other link is also tried as it is (a web page that lists APKs or links to an index).
 */
export function indexCandidates(idx: string): string[] {
  const out = [idx];
  const push = (u: string) => !out.includes(u) && out.push(u);
  // Mihon index v2 sits next to the old index.min.json.
  const MIN = /\/index\.min\.json(?=$|[?#])/;
  if (MIN.test(idx)) push(idx.replace(MIN, '/index.json'));
  const RE = /\/index\.json(?=$|[?#])/;
  if (RE.test(idx)) {
    push(idx.replace(RE, '/index.min.json'));
    const gh = /^(https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+))\/HEAD\/index\.json$/.exec(idx);
    if (gh) {
      push(`${gh[1]}/repo/index.json`);
      push(`${gh[1]}/repo/index.min.json`);
      push(`${gh[1]}/main/repo/index.min.json`);
      foreignCandidates(`${gh[1]}/HEAD`).forEach(push);
      push(`https://api.github.com/repos/${gh[2]}/${gh[3]}/releases?per_page=10`);
    }
    return out;
  }
  // Not an index link: also look for an index next to it.
  if (/^https?:\/\//.test(idx) && !/\.json(?:$|[?#])/i.test(idx) && !isPbUrl(idx) && !/api\.github\.com/.test(idx)) {
    const base = idx.replace(/[?#].*$/, '').replace(/\/?$/, '/');
    push(base + 'index.min.json');
    push(base + 'index.json');
    push(base + 'manifest.json');
  }
  return out;
}

/**
 * Loads and parses the first candidate that is a usable repository (Lumina, Aniyomi/Mihon in any index
 * format, a GitHub release, or a page that lists APKs). If none is, the first candidate's error is reported.
 */
export async function loadRepo(
  candidates: string[],
  get: (url: string) => Promise<string>,
  repoUrl: string,
  getBytes?: (url: string) => Promise<Uint8Array>,
  depth = 0,
): Promise<RepoResult> {
  let firstErr: unknown;
  /** A list of repositories: all of them, as one. */
  const many = async (links: string[], from: string): Promise<RepoResult | null> => {
    if (!links.length || depth > 0) return null;
    const got = await Promise.all(links.slice(0, 30).map((u) => loadRepo(indexCandidates(resolveRemoteRepoUrl(u)), get, repoUrl, getBytes, depth + 1).catch(() => null)));
    const seen = new Set<string>();
    const extensions = got.flatMap((r) => r?.extensions ?? []).filter((e) => !seen.has(e.id) && seen.add(e.id));
    return extensions.length ? { url: repoUrl, name: repoNameFromUrl(from, 'list of repositories'), extensions } : null;
  };
  const pb = (bytes: Uint8Array, idx: string) =>
    parsePbRepo(bytes, idx, repoUrl, {
      loadNested: (u) => loadRepo(indexCandidates(resolveRemoteRepoUrl(u)), get, u, getBytes, depth + 1),
      parseJson: (data) => parseRepoIndex(data, idx, repoUrl),
      fromLinks: (links) => apkLinksRepo(links, idx, repoUrl),
    }, depth);
  for (const idx of candidates) {
    try {
      // Protocol Buffers repositories (.pb, .pb.gz, backups): read as bytes.
      if (getBytes && isPbUrl(idx)) {
        if (depth > 1) throw new Error('Linked .pb files are only followed one level deep.');
        return await pb(await getBytes(idx), idx);
      }
      const text = await get(idx);
      // Binary data at a link without a .pb name: try it as Protocol Buffers.
      // eslint-disable-next-line no-control-regex
      if (getBytes && depth <= 1 && /[\u0000-\u0008\u000e-\u001f]/.test(text.slice(0, 512)) && !/^\s*[[{<]/.test(text)) {
        return await pb(await getBytes(idx), idx);
      }
      let data: unknown;
      try {
        data = readJson(text);
      } catch {
        const list = await many(/<html|<!doctype/i.test(text) ? [] : repoLinks(text), idx);
        if (list) return list;
        // Not JSON: a web page. Follow a link to an index, or list the APKs it links to.
        if (!/<html|<a\s|<!doctype/i.test(text)) {
          throw new Error('The repository link did not return JSON. Check the URL (it should point to an index.json or index.min.json).');
        }
        const { apks, indexes } = linksInPage(text, idx);
        for (const ix of indexes.slice(0, 3)) {
          try {
            const found = readJson(await get(ix));
            return (await parseForeign(found, ix, repoUrl, get)) ?? parseRepoIndex(found, ix, repoUrl);
          } catch {
            /* try the next link */
          }
        }
        return apkLinksRepo(apks, idx, repoUrl);
      }
      const foreign = await parseForeign(data, idx, repoUrl, get);
      if (foreign) {
        // Mangayomi keeps anime and manga apart: both belong to the repository you added.
        const sister = foreign.extensions[0].format === 'mangayomi' ? sisterIndex(idx) : null;
        const more = sister ? await get(sister).then((t) => parseForeign(readJson(t), sister, repoUrl, get), () => null).catch(() => null) : null;
        if (more) foreign.extensions.push(...more.extensions.filter((e) => !foreign.extensions.some((x) => x.id === e.id)));
        return foreign;
      }
      let r: RepoResult;
      try {
        r = parseRepoIndex(data, idx, repoUrl);
        if (!r.extensions.length) throw new Error('This repository is empty right now.');
      } catch (e) {
        const list = await many(repoLinks(data), idx);
        if (!list) throw e;
        r = list;
      }
      if (isPlaceholder(r) && idx !== candidates[candidates.length - 1]) throw new Error('This repository moved to a newer index format.');
      return r;
    } catch (e) {
      // "It's this app's repository, and here's why it can't run" says more than "nothing at index.json".
      if (!firstErr || (KNOWN.test(String(e)) && !KNOWN.test(String(firstErr)))) firstErr = e;
    }
  }
  if (depth === 0) {
    const found = await searchGithub(candidates, get, repoUrl, getBytes).catch((e) => {
      if (KNOWN.test(String(e)) && !KNOWN.test(String(firstErr))) firstErr = e;
      return null;
    });
    if (found) return found;
  }
  throw firstErr;
}

/** A GitHub project with no index where one is expected: looks through its files for one, or for extensions themselves. */
async function searchGithub(tried: string[], get: (url: string) => Promise<string>, repoUrl: string, getBytes?: (url: string) => Promise<Uint8Array>): Promise<RepoResult | null> {
  const m = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/(?:refs\/heads\/)?([^/]+)\/(.*)$/.exec(tried[0] ?? '');
  if (!m) return null;
  const [, owner, repo, ref, path] = m;
  const base = `https://raw.githubusercontent.com/${owner}/${repo}/${ref}`;
  const tree = readJson(
    await get(`https://api.github.com/repos/${owner}/${repo}/git/trees/${ref}?recursive=1`).catch((e) => {
      throw /HTTP 404/.test(String(e)) ? new Error(`Nothing found at github.com/${owner}/${repo}: the project was deleted, renamed or made private.`) : e;
    }),
  );
  let why: unknown;
  const told = (e: unknown) => (KNOWN.test(String(e)) && (why ??= e), null);
  const t = readGithubTree(tree, base, path.includes('/') ? path.replace(/[^/]*$/, '') : '');
  for (const u of t.indexes) {
    if (tried.includes(u)) continue;
    const r = await loadRepo([u], get, repoUrl, getBytes, 1).catch(told);
    if (r?.extensions.length) return r;
  }
  if (t.apks.length) return apkLinksRepo(t.apks, base + '/', repoUrl);
  // One small file for each module, and no list of them.
  for (let i = 0; i < Math.min(t.json.length, 6); i += 2) {
    const r = await parseForeign(t.json.slice(i), base + '/', repoUrl, get).catch(told);
    if (r?.extensions.length) return r;
  }
  // Only the scripts: each says what it is.
  const extensions: ExtMeta[] = [];
  const name = repoNameFromUrl(base, 'scripts');
  const todo = [...t.scripts];
  const next = async (): Promise<void> => {
    const u = todo.shift();
    if (!u) return;
    try {
      const code = await get(u);
      const file = decodeURIComponent(u.split('/').pop()!).replace(/\.(js|ts)$/i, '');
      const own = /module\.exports|exports\./.test(code) && /\b(getPopular|search)\b/.test(code) && /\b(getStreams|getPages)\b/.test(code);
      const known = own ? null : scriptFormat(code);
      const id = `gh.${owner}.${file}`.toLowerCase().replace(/[^\w.-]+/g, '-');
      if ((own || known) && !extensions.some((e) => e.id === id))
        extensions.push({ id, name: known?.meta.name || file, version: known?.meta.version ?? '1.0.0', lang: known?.meta.lang ?? 'all', type: known?.meta.type ?? (/\bgetPages\b/.test(code) ? (/\bgetStreams\b/.test(code) ? 'multi' : 'manga') : 'anime'), nsfw: !!known?.meta.nsfw, icon: known?.meta.icon, description: known?.meta.description, script: u, repo: repoUrl, repoName: name });
    } catch {
      /* not one */
    }
    return next();
  };
  await Promise.all(Array.from({ length: 6 }, next));
  if (!extensions.length) throw why ?? new Error(`Nothing found at github.com/${owner}/${repo} that Lumina can install. The project may only hold source code; its extensions are often in another repository, or need to be built first.`);
  return { url: repoUrl, name, extensions: extensions.sort((a, b) => a.name.localeCompare(b.name)) };
}

const KNOWN = /This is an? |Stremio add-on|has to be set up first|Nothing found at github/;

/** A path that names a repository file itself (an index or a .pb), not a folder. */
const isRepoFile = (path: string) => /\.json$/i.test(path) || isPbUrl(path);

/** GitHub / GitLab / Codeberg repo, tree and release links, deep links and folder URLs → the URL to load. */
export function resolveRemoteRepoUrl(u: string): string {
  u = normalizeRepoInput(u);
  const rel = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)\/releases(?:\/(?:latest|tag\/([^/#?]+)))?\/?$/.exec(u);
  if (rel) {
    const [, owner, repo, tag] = rel;
    const r = repo.replace(/\.git$/, '');
    return tag ? `https://api.github.com/repos/${owner}/${r}/releases/tags/${tag}` : `https://api.github.com/repos/${owner}/${r}/releases?per_page=10`;
  }
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/(?:tree|blob|raw)\/([^/]+)(\/.*)?)?\/?$/.exec(u);
  if (gh) {
    const [, owner, repo, branch = 'HEAD', sub = ''] = gh;
    const path = sub.replace(/\/$/, '');
    const file = isRepoFile(path) ? '' : '/index.json';
    return `https://raw.githubusercontent.com/${owner}/${repo.replace(/\.git$/, '')}/${branch}${path}${file}`;
  }
  const gl = /^(https?:\/\/gitlab\.com\/[^/]+\/[^/]+)\/-\/(?:tree|blob)\/([^/]+)(\/.*)?$/.exec(u);
  if (gl) {
    const path = (gl[3] ?? '').replace(/\/$/, '');
    return `${gl[1]}/-/raw/${gl[2]}${path}${isRepoFile(path) ? '' : '/index.json'}`;
  }
  // Gitea / Forgejo page links on any host (Codeberg, self-hosted forges): …/src/branch/<b>/… → …/raw/branch/<b>/…
  const cb = /^(https?:\/\/[^/]+\/[^/]+\/[^/]+)\/src\/(branch|tag|commit)\/([^/?#]+)(\/[^?#]*)?$/.exec(u);
  if (cb) {
    const path = (cb[4] ?? '').replace(/\/$/, '');
    return `${cb[1]}/raw/${cb[2]}/${cb[3]}${path}${isRepoFile(path) ? '' : '/index.json'}`;
  }
  if (u.endsWith('/')) return u + 'index.json';
  return u;
}

/**
 * A link to one file as people copy it from a code host's web page → the link that downloads the file itself:
 * GitHub blob, GitLab blob and Gitea / Forgejo src links become raw links; anything else is kept.
 */
export function rawFileUrl(u: string): string {
  u = normalizeRepoInput(u);
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/.exec(u);
  if (gh) return `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${gh[3].replace(/[?#].*$/, '')}`;
  const gl = /^(https?:\/\/gitlab\.com\/[^/]+\/[^/]+)\/-\/blob\/(.+)$/.exec(u);
  if (gl) return `${gl[1]}/-/raw/${gl[2]}`;
  const forge = /^(https?:\/\/[^/]+\/[^/]+\/[^/]+)\/src\/(branch|tag|commit)\/(.+)$/.exec(u);
  if (forge) return `${forge[1]}/raw/${forge[2]}/${forge[3]}`;
  return u;
}

/** Methods an extension may implement. The host appends the call context as the last argument. */
export const EXT_METHODS: Record<string, number> = {
  getPopular: 1, // (page)
  getLatest: 1, // (page)
  search: 3, // (query, page, filters)
  getFilters: 0,
  getDetails: 1, // (id)
  getEpisodes: 1, // (id)
  getStreams: 1, // (episodeId)
  getChapters: 1, // (id)
  getPages: 1, // (chapterId)
};
