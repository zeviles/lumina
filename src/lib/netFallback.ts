// When raw.githubusercontent.com can't be reached. Some internet providers' DNS doesn't answer for it (Android
// then says "No address associated with hostname", Windows "ENOTFOUND" / NAME_NOT_RESOLVED), and right after a
// computer or phone wakes up names fail for a few seconds. GitHub files are also served by jsDelivr's mirror, on
// other names and other networks: repositories, extension files and icons are read from there instead.
// Shared by the desktop main process, the Android bridge and the page (no DOM or Node APIs here).

/** Errors that mean "couldn't reach the server" (name lookup, connection, offline), not "the server said no". */
export function isReachError(e: unknown): boolean {
  const msg = String((e as Error)?.message ?? e);
  return /NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ENOTFOUND|EAI_AGAIN|EAI_NODATA|Unable to resolve host|No address associated|UnknownHost|INTERNET_DISCONNECTED|NETWORK_IO_SUSPENDED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|CONNECTION_(?:RESET|REFUSED|CLOSED|TIMED_OUT|FAILED|ABORTED)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|TIMED_OUT|timeout|timed out|failed to connect|Failed to fetch|NetworkError|SocketException|SSLHandshake|ERR_CERT_|ERR_SSL_|CertPath/i.test(msg);
}

/** A network filter (school, work, hotel Wi-Fi) answering in GitHub's place, or GitHub refusing this network: the mirror may still work. */
const REFUSED = /HTTP (?:403|407|408|429|451|5\d\d)\b|answered with a web page/;

/** GitHub and its mirrors never send a file as a web page: one that comes back is a filter's or a login page. */
export function checkNotBlockPage(url: string, contentType: string | null | undefined) {
  if (/text\/html/i.test(contentType ?? '') && isGithubFile(url)) throw new Error(`${hostOf(url)} answered with a web page (blocked on this network?)`);
}
export const isGithubFile = (url: string) => githubMirrors(url).length > 0 || hostOf(url).endsWith('.jsdelivr.net');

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

/** No answer for this long: the next mirror is asked as well, and the first good answer wins. */
const HEDGE_MS = 4000;
/** Asks `urls` in order, the next one as soon as one fails or stays silent for HEDGE_MS. `final` errors end it. */
function firstGood<T>(urls: string[], get: (url: string) => Promise<T>, final: (e: unknown, url: string) => boolean): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let next = 0;
    let open = 0;
    let firstErr: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      clearTimeout(timer);
      if (next >= urls.length) return;
      const url = urls[next++];
      open++;
      timer = setTimeout(start, HEDGE_MS);
      get(url).then(
        (v) => (clearTimeout(timer), resolve(v)),
        (e) => {
          open--;
          firstErr ??= e;
          if (final(e, url)) {
            clearTimeout(timer);
            reject(e);
          } else if (next < urls.length) start();
          else if (!open) {
            clearTimeout(timer);
            reject(firstErr);
          }
        },
      );
    };
    start();
  });
}

/**
 * Gets `url` with `get`. A GitHub file that can't be reached, that this network refuses (REFUSED) or that stays
 * silent for a few seconds also comes from the jsDelivr mirrors. Anything else is tried once more after a moment
 * (names often fail for a few seconds after waking up). Other answers from the server (404…) are final.
 * `get` can run for several addresses at once: it must not write to a shared place.
 */
export async function getWithFallback<T>(url: string, get: (url: string) => Promise<T>): Promise<T> {
  const mirrors = githubMirrors(url);
  // Stopped on purpose (cancelled, or the caller's own time limit): not ours to retry.
  const stopped = (e: unknown) => /^(AbortError|TimeoutError)$/.test(String((e as Error)?.name));
  if (!mirrors.length) {
    try {
      return await get(url);
    } catch (e) {
      if (!isReachError(e) || stopped(e)) throw e;
      await sleep(1500);
      return get(url);
    }
  }
  const order = recentlyBad(url) ? [...mirrors, url] : [url, ...mirrors];
  return firstGood(order, get, (e, u) => {
    if (u !== url) return false; // a mirror without the file says nothing about the original
    if (stopped(e)) return true;
    if (!isReachError(e) && !REFUSED.test(String((e as Error)?.message))) return true;
    badHosts.set(hostOf(url), Date.now());
    return false;
  });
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
