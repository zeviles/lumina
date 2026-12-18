// Protocol Buffers (.pb) repositories, shared by the desktop main process and the Android bridge.
//
// A .pb file has no schema attached, so Lumina reads it without one: it walks every field, keeps the
// strings, and pulls out what a repository needs from them:
//   • links to repository indexes (or Mihon/Aniyomi repo base URLs, e.g. the extension repos saved in a
//     Mihon / Aniyomi backup), which are loaded and merged, and
//   • links to (or file names of) .apk / .js extensions, which are listed directly.
// Gzipped files (.pb.gz, .tachibk) are unpacked first, and a .pb that is really JSON or a plain list of
// links works too.
import type { ExtMeta, RepoResult } from '../types';

/** File names Lumina treats as protobuf repositories. */
export const PB_RE = /\.(?:pb|binpb|proto|tachibk)(?:\.gz)?(?=$|[?#])/i;

export const isPbUrl = (u: string) => PB_RE.test(u);

/** Unpacks gzip data (magic 1f 8b); anything else is returned unchanged. */
export async function maybeGunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes.length < 2 || bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const ds = new DecompressionStream('gzip');
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** One decoded protobuf message: its own string fields and its nested messages. */
export interface PbNode {
  strings: string[];
  children: PbNode[];
  /** Number fields as [field, value]. */
  ints: [number, number][];
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

function readVarint(b: Uint8Array, p: number): [number, number] | null {
  let v = 0;
  let mul = 1;
  for (let i = 0; i < 10; i++) {
    if (p >= b.length) return null;
    const x = b[p++];
    v += (x & 0x7f) * mul;
    mul *= 128;
    if (!(x & 0x80)) return [v, p];
  }
  return null;
}

/** Printable text (allows newlines and tabs), so binary payloads aren't mistaken for strings. */
function asText(b: Uint8Array): string | null {
  if (!b.length) return null;
  let s: string;
  try {
    s = utf8.decode(b);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s) ? null : s;
}

/**
 * Decodes a message without its schema. Returns null if the bytes aren't a well-formed message.
 * Length-delimited fields are read as nested messages when they parse as one and don't read as text.
 */
export function decodePb(b: Uint8Array, depth = 0, budget = { n: 0 }): PbNode | null {
  if (depth > 24) return null;
  const node: PbNode = { strings: [], children: [], ints: [] };
  let p = 0;
  let fields = 0;
  while (p < b.length) {
    if (++budget.n > 2_000_000) return null; // pathological input
    const t = readVarint(b, p);
    if (!t) return null;
    const [tag, np] = t;
    p = np;
    const field = Math.floor(tag / 8);
    const wire = tag % 8;
    if (field < 1) return null;
    if (wire === 0) {
      const v = readVarint(b, p);
      if (!v) return null;
      node.ints.push([field, v[0]]);
      p = v[1];
    } else if (wire === 1) {
      p += 8;
    } else if (wire === 5) {
      p += 4;
    } else if (wire === 2) {
      const l = readVarint(b, p);
      if (!l) return null;
      const [len, q] = l;
      if (q + len > b.length) return null;
      const sub = b.subarray(q, q + len);
      p = q + len;
      const text = asText(sub);
      // Text that starts with "\n" may really be a nested message whose first field is a string.
      const nested = text != null && sub[0] === 0x0a ? decodePb(sub, depth + 1, budget) : null;
      if (nested && nested.strings.length) node.children.push(nested);
      else if (text != null) node.strings.push(text);
      else {
        const child = len ? decodePb(sub, depth + 1, budget) : null;
        if (child) node.children.push(child);
      }
    } else return null; // groups (3/4) and unknown wire types: not a message we can read
    if (p > b.length) return null;
    fields++;
  }
  return fields || depth === 0 ? node : null;
}

function* walk(n: PbNode): Generator<PbNode> {
  yield n;
  for (const c of n.children) yield* walk(c);
}

const URL_RE = /https?:\/\/[^\s"'<>\\]+/gi;
const IMAGE_RE = /\.(?:png|jpe?g|webp|gif|avif|svg|ico)(?:$|[?#])/i;
const EXT_FILE_RE = /\.(?:apk|js)(?:$|[?#])/i;
const HEX64 = /^[a-f0-9]{64}$/i;

/**
 * Files that are never a repository. Mihon's index.pb lists a .jar next to every .apk, on a github.com/…/releases
 * link: those were taken for repositories, and every update check downloaded dozens of them before it went on.
 */
const OTHER_FILE_RE = /\.(?:jar|aar|dex|zip|idsig|asc|sig|sha256|txt|md)(?:$|[?#])/i;

/** Does this link look like an extension repository (rather than a cover image or a website)? */
export function looksLikeRepoUrl(u: string): boolean {
  if (IMAGE_RE.test(u) || EXT_FILE_RE.test(u) || OTHER_FILE_RE.test(u)) return false;
  return (
    /\/index(?:\.min)?\.json(?:$|[?#])/i.test(u) ||
    /\/repo\/?(?:$|[?#])/i.test(u) || // Mihon/Aniyomi repo base URLs (…/extensions/repo)
    /^https?:\/\/(?:www\.)?github\.com\/[^/]+\/[^/#?]+\/?(?:$|tree\/|releases)/i.test(u) ||
    /^https?:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/[^/]+\/?/i.test(u) ||
    /^https?:\/\/(?:gitlab\.com|codeberg\.org)\/[^/]+\/[^/]+/i.test(u) ||
    isPbUrl(u)
  );
}

export interface PbFindings {
  repos: string[];
  extensions: string[];
  /** What an extension's own message says about it (name, icon, site), keyed by its file link. */
  info?: Record<string, PbExtInfo>;
}

export interface PbExtInfo {
  name?: string;
  pkg?: string;
  icon?: string;
  site?: string;
  /** Marked 18+ by the repository. */
  nsfw?: boolean;
}

const PKG_RE = /^[a-z][\w]*(?:\.[\w]+){3,}$/i;

/** Reads an extension entry: the message holding the .apk link, plus its nested source messages. */
function extInfoOf(leaf: PbNode, parents: Map<PbNode, PbNode>): PbExtInfo {
  // The links often sit in a small "resources" message; the name and package are one level up.
  const up = parents.get(leaf);
  const n = up && !leaf.strings.some((s) => PKG_RE.test(s.trim())) ? up : leaf;
  const own = [...n.strings, ...(n === leaf ? [] : leaf.strings)].map((s) => s.trim());
  const info: PbExtInfo = {};
  info.icon = own.find((s) => /^https?:\/\//i.test(s) && IMAGE_RE.test(s));
  info.pkg = own.find((s) => PKG_RE.test(s));
  // Mihon's index.pb: field 7 of an extension entry is its content warning (1 safe, 2 suggestive, 3 18+).
  if (info.pkg && n.ints.some(([f, v]) => f === 7 && v === 3)) info.nsfw = true;
  info.name = own.find((s) => s && s.length <= 60 && !/^https?:\/\//i.test(s) && !PKG_RE.test(s) && /\p{L}/u.test(s) && !/^v?\d+(\.\d+)+$/.test(s));
  for (const c of walk(n)) {
    if (c === n || c === leaf) continue;
    const site = c.strings.map((s) => s.trim()).find((s) => /^https?:\/\/[^/]+\/?$/i.test(s) || (/^https?:\/\//i.test(s) && !IMAGE_RE.test(s) && !EXT_FILE_RE.test(s) && !/\.jar(?:$|[?#])/i.test(s)));
    if (site) {
      info.site = site.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
      break;
    }
  }
  return info;
}

/** Repository links and extension files found in a decoded .pb. */
export function findInPb(root: PbNode, baseUrl: string): PbFindings {
  const repos = new Set<string>();
  const exts = new Set<string>();
  const abs = (u: string) => {
    try {
      return new URL(u, baseUrl).href;
    } catch {
      return null;
    }
  };
  const info: Record<string, PbExtInfo> = {};
  const parents = new Map<PbNode, PbNode>();
  for (const n of walk(root)) for (const c of n.children) parents.set(c, n);
  for (const n of walk(root)) {
    // A message with a signing-key fingerprint is a Mihon/Aniyomi "extension repo" entry: its link is the repo.
    const isRepoEntry = n.strings.some((s) => HEX64.test(s.trim()));
    for (const raw of n.strings) {
      const s = raw.trim();
      const urls = s.match(URL_RE) ?? [];
      for (const u of urls) {
        const clean = u.replace(/[),.;\]]+$/, '');
        if (EXT_FILE_RE.test(clean)) {
          exts.add(clean);
          if (!info[clean]) info[clean] = extInfoOf(n, parents);
        }
        else if (looksLikeRepoUrl(clean) || (isRepoEntry && !IMAGE_RE.test(clean))) repos.add(clean.replace(/\/+$/, ''));
      }
      // A bare file name or relative path of an extension (as in index.min.json's "apk" field).
      if (!urls.length && /^[\w./%-]+\.(?:apk|js)$/i.test(s) && s.length < 300) {
        const u = abs(s.includes('/') || !/\.apk$/i.test(s) ? s : `apk/${s}`);
        if (u) exts.add(u);
      }
    }
  }
  return { repos: [...repos], extensions: [...exts], info };
}

/** Text that isn't JSON: a plain list of links (one per line, or anywhere in the text). */
export function findInText(text: string): PbFindings {
  const repos = new Set<string>();
  const exts = new Set<string>();
  for (const u of text.match(URL_RE) ?? []) {
    const clean = u.replace(/[),.;\]]+$/, '');
    if (EXT_FILE_RE.test(clean)) exts.add(clean);
    else if (!IMAGE_RE.test(clean)) repos.add(clean.replace(/\/+$/, ''));
  }
  return { repos: [...repos], extensions: [...exts] };
}

export interface PbLoaders {
  /** Loads one linked repository (any format Lumina understands). */
  loadNested(url: string): Promise<RepoResult>;
  /** Parses JSON (when the .pb turns out to be a JSON index). */
  parseJson(data: unknown): RepoResult;
  /** Builds a repository from extension links. */
  fromLinks(links: string[]): RepoResult;
}

const fileLabel = (url: string) => {
  try {
    const u = new URL(url);
    const file = decodeURIComponent(u.pathname.split(/[\\/]/).pop() || '');
    // A generic "index.pb" says nothing: name it after the GitHub/GitLab/Codeberg owner and project instead.
    const [owner, repo] = u.pathname.split('/').filter(Boolean);
    if (/^index\./i.test(file) && owner && repo && /github|gitlab|codeberg|jsdelivr/i.test(u.hostname)) {
      return u.hostname === 'cdn.jsdelivr.net' ? file : `${owner}/${repo}`;
    }
    return file || 'Protobuf repository';
  } catch {
    return 'Protobuf repository';
  }
};

/**
 * A repository from a .pb file: the extensions it links to plus those of every repository it links to,
 * merged into one list. Nested .pb links are followed once (no loops).
 */
export async function parsePbRepo(raw: Uint8Array, indexUrl: string, repoUrl: string, load: PbLoaders, depth = 0): Promise<RepoResult> {
  const bytes = await maybeGunzip(raw);
  let found: PbFindings;
  const text = asText(bytes.subarray(0, Math.min(bytes.length, 1 << 20))) != null ? new TextDecoder().decode(bytes) : null;
  if (text != null && /^\s*[[{]/.test(text)) {
    try {
      return load.parseJson(JSON.parse(text));
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
    }
  }
  if (text != null) found = findInText(text);
  else {
    const root = decodePb(bytes);
    if (!root) throw new Error('That .pb file could not be read: it isn’t valid Protocol Buffers data.');
    found = findInPb(root, indexUrl);
  }
  if (depth > 0) found.repos = found.repos.filter((u) => !isPbUrl(u));
  if (!found.repos.length && !found.extensions.length) {
    throw new Error('No repositories or extensions found in that .pb file.');
  }

  const parts: RepoResult[] = [];
  const errors: string[] = [];
  if (found.extensions.length) {
    try {
      const linked = load.fromLinks(found.extensions);
      // Give each extension the real name, icon and site its own entry in the .pb carries.
      for (const e of linked.extensions) {
        const i = found.info?.[e.script];
        if (!i) continue;
        if (i.icon) e.icon = i.icon;
        if (i.nsfw) e.nsfw = true;
        if (i.name) e.name = i.name.replace(/^(Aniyomi|Tachiyomi|Mihon):\s*/i, '');
        if (i.pkg) {
          const anime = i.pkg.includes('animeextension');
          e.type = anime ? 'anime' : 'manga';
          e.apk = anime ? 'Aniyomi' : 'Mihon/Tachiyomi';
        }
        if (i.site && !/Sites?:/.test(e.description ?? '')) e.description = `${e.description ?? ''} Sites: ${i.site}`.trim();
      }
      parts.push(linked);
    } catch (e: any) {
      errors.push(String(e?.message ?? e));
    }
  }
  // Load linked repositories a few at a time.
  const queue = found.repos.slice(0, 40);
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (let u = queue.shift(); u; u = queue.shift()) {
      try {
        const r = await load.loadNested(u);
        if (r.error) errors.push(`${u}: ${r.error}`);
        else parts.push(r);
      } catch (e: any) {
        errors.push(`${u}: ${String(e?.message ?? e)}`);
      }
    }
  });
  await Promise.all(workers);
  if (!parts.length) throw new Error(`Nothing in that .pb file could be loaded. ${errors[0] ?? ''}`.trim());

  const seen = new Set<string>();
  const extensions: ExtMeta[] = [];
  for (const p of parts) {
    for (const e of p.extensions) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      // Keep the sub-repository's name so the list still says where each extension comes from.
      extensions.push({ ...e, repo: repoUrl, repoName: p.name });
    }
  }
  const kinds = new Set(parts.map((p) => p.apk));
  const nested = parts.length - (found.extensions.length ? 1 : 0);
  const name =
    parts.length === 1 && nested === 1
      ? parts[0].name
      : nested > 0
        ? `${fileLabel(indexUrl)} (${nested} ${nested === 1 ? 'repository' : 'repositories'})`
        : fileLabel(indexUrl);
  return {
    url: repoUrl,
    name,
    maintainer: parts.length === 1 ? parts[0].maintainer : undefined,
    website: parts.length === 1 ? parts[0].website : undefined,
    icon: parts.length === 1 ? parts[0].icon : undefined,
    apk: kinds.size === 1 ? parts[0].apk : extensions.every((e) => e.apk) ? 'Mihon/Tachiyomi' : undefined,
    extensions,
  };
}

/** Decodes base64 (Android's binary HTTP responses). */
export function base64Bytes(s: string): Uint8Array {
  const bin = atob(s.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
