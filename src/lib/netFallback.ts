// When raw.githubusercontent.com can't be reached. Some internet providers' DNS doesn't answer for it (Android
// then says "No address associated with hostname", Windows "ENOTFOUND" / NAME_NOT_RESOLVED), and right after a
// computer or phone wakes up names fail for a few seconds. GitHub files are also served by jsDelivr's mirror, on
// other names and other networks: repositories, extension files and icons are read from there instead.
// Shared by the desktop main process, the Android bridge and the page (no DOM or Node APIs here).

/** Errors that mean "couldn't reach the server" (name lookup, connection, offline), not "the server said no". */
export function isReachError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e);
  return /NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ENOTFOUND|EAI_AGAIN|EAI_NODATA|Unable to resolve host|No address associated|UnknownHost|INTERNET_DISCONNECTED|NETWORK_IO_SUSPENDED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|CONNECTION_(?:RESET|REFUSED|CLOSED|TIMED_OUT|FAILED|ABORTED)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|TIMED_OUT|timeout|timed out|failed to connect|Failed to fetch|NetworkError|SocketException|SSLHandshake/i.test(msg);
}

/** jsDelivr copies of a GitHub raw file, best first. Empty for anything else (jsDelivr only mirrors repositories). */
export function githubMirrors(url: string): string[] {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return [];
  }
  const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  let owner: string | undefined;
  let repo: string | undefined;
  let ref: string | undefined;
  let file: string[] = [];
  if (u.hostname === 'raw.githubusercontent.com') {
    [owner, repo, ref, ...file] = parts;
    // raw.githubusercontent.com/<o>/<r>/refs/heads/<branch>/…
    if (ref === 'refs' && (file[0] === 'heads' || file[0] === 'tags')) [, ref, ...file] = file;
  } else if (u.hostname === 'github.com' && (parts[2] === 'raw' || parts[2] === 'blob')) {
    // github.com/<o>/<r>/raw/<branch>/…
    [owner, repo, , ref, ...file] = parts;
  } else return [];
  if (!owner || !repo || !ref || !file.length) return [];
  // jsDelivr has no "HEAD": no version means the default branch there.
  const at = ref === 'HEAD' ? '' : `@${ref}`;
  const tail = `${owner}/${repo}${at}/${file.map(encodeURIComponent).join('/')}`;
  return [`https://cdn.jsdelivr.net/gh/${tail}`, `https://fastly.jsdelivr.net/gh/${tail}`, `https://gcore.jsdelivr.net/gh/${tail}`];
}

/** Hosts that failed to resolve lately: their files go to the mirror first for a while, without waiting again. */
const badHosts = new Map<string, number>();
const BAD_FOR_MS = 10 * 60_000;
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
};
const recentlyBad = (url: string) => {
  const at = badHosts.get(hostOf(url));
  return at !== undefined && Date.now() - at < BAD_FOR_MS;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Gets `url` with `get`. A failure to reach the server is tried once more after a moment (names often fail for a
 * few seconds after waking up), then through the jsDelivr mirrors of a GitHub file. Answers from the server
 * (404, 403…) are final: the mirror would say the same.
 */
export async function getWithFallback<T>(url: string, get: (url: string) => Promise<T>): Promise<T> {
  const mirrors = githubMirrors(url);
  if (mirrors.length && recentlyBad(url)) {
    for (const m of mirrors) {
      try {
        return await get(m);
      } catch {
        /* next mirror */
      }
    }
    // The mirrors failed too: perhaps the original works again.
  }
  try {
    return await get(url);
  } catch (e) {
    // Stopped on purpose (cancelled, or the caller's own time limit): not ours to retry.
    if (!isReachError(e) || /^(AbortError|TimeoutError)$/.test(String((e as Error)?.name))) throw e;
    if (!mirrors.length) {
      await sleep(1500);
      return get(url);
    }
    badHosts.set(hostOf(url), Date.now());
    for (const m of mirrors) {
      try {
        return await get(m);
      } catch {
        /* next mirror */
      }
    }
    throw e;
  }
}

/** For pictures (icons): the original link followed by its mirrors, as candidates to try in turn. */
export function withMirrors(urls: (string | undefined | null | false)[]): string[] {
  const out: string[] = [];
  for (const u of urls) {
    if (!u) continue;
    out.push(u);
    // One mirror is enough for a picture: the icon list has other choices after it.
    const m = githubMirrors(u)[0];
    if (m) out.push(m);
  }
  return [...new Set(out)];
}
