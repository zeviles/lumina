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
    const n = data.length;
    const kind = data.some((x) => String(x?.pkg ?? '').includes('animeextension')) ? 'Aniyomi' : 'Mihon/Tachiyomi';
    throw new Error(
      `This is ${/^[AEIOU]/.test(kind) ? "an" : "a"} ${kind} repository: it lists ${n} Android APK plugins, which only run inside ${kind}. ` +
        'Lumina extensions are JavaScript files listed in a Lumina index.json, so this repository can’t be used here.',
    );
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
