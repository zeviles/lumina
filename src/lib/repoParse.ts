// Repository index parsing, shared by the desktop main process and the Android bridge.
import type { ContentType, ExtMeta, RepoResult } from '../types';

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
  if (Array.isArray(data) && data.some((x) => x && typeof x === 'object' && ('apk' in x || 'pkg' in x))) {
    return parseApkIndex(data, indexUrl, repoUrl);
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.extensions)) {
    throw new Error('Not a Lumina repository: the index has no "extensions" list.');
  }
  const name = String(data.name || repoUrl);
  const abs = (u: unknown) => (u ? new URL(String(u), indexUrl).href : undefined);
  const extensions: ExtMeta[] = data.extensions
    .filter((x: any) => x && x.id && x.script && /^[\w.-]+$/.test(String(x.id)))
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
            : `Android APK plugin for ${kind}; it can't run inside Lumina.`) +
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

function repoNameFromUrl(indexUrl: string, kind: string): string {
  try {
    const u = new URL(indexUrl);
    if (u.hostname === 'raw.githubusercontent.com') {
      const [owner, repo] = u.pathname.split('/').filter(Boolean);
      if (owner && repo) return `${owner}/${repo} (${kind})`;
    }
    if (u.protocol.startsWith('http')) return `${u.hostname} (${kind})`;
  } catch {
    /* fall through */
  }
  return `${kind} repository`;
}

/**
 * Index URLs to try, in order. When a folder or GitHub link resolves to …/index.json, the
 * Aniyomi/Mihon layout is tried after it: the same folder's index.min.json and, for a GitHub
 * repo link, the `repo` branch those projects publish their index on.
 */
export function indexCandidates(idx: string): string[] {
  const out = [idx];
  const RE = /\/index\.json(?=$|[?#])/;
  if (!RE.test(idx)) return out;
  out.push(idx.replace(RE, '/index.min.json'));
  const gh = /^(https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+)\/HEAD\/index\.json$/.exec(idx);
  if (gh) out.push(`${gh[1]}/repo/index.min.json`);
  return out;
}

/**
 * Loads and parses the first candidate that is a usable repository (Lumina or Aniyomi/Mihon).
 * If none is, the first candidate's error is reported.
 */
export async function loadRepo(candidates: string[], get: (url: string) => Promise<string>, repoUrl: string): Promise<RepoResult> {
  let firstErr: unknown;
  for (const idx of candidates) {
    try {
      const text = await get(idx);
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch {
        throw new Error('The repository link did not return JSON. Check the URL (it should point to an index.json or index.min.json).');
      }
      return parseRepoIndex(data, idx, repoUrl);
    } catch (e) {
      firstErr ??= e;
    }
  }
  throw firstErr;
}

/** GitHub repo / tree links and folder URLs → the index.json URL. */
export function resolveRemoteRepoUrl(u: string): string {
  u = u.trim();
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/(?:tree|blob)\/([^/]+)(\/.*)?)?\/?$/.exec(u);
  if (gh) {
    const [, owner, repo, branch = 'HEAD', sub = ''] = gh;
    const path = sub.replace(/\/$/, '');
    const file = /\.json$/i.test(path) ? '' : '/index.json';
    return `https://raw.githubusercontent.com/${owner}/${repo.replace(/\.git$/, '')}/${branch}${path}${file}`;
  }
  if (u.endsWith('/')) return u + 'index.json';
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
