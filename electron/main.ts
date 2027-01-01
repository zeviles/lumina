import { app, BrowserWindow, dialog, ipcMain, nativeImage, protocol, net, Menu, powerMonitor, safeStorage, session, shell, Tray, utilityProcess, WebContentsView, type UtilityProcess } from 'electron';
import { decodeText } from '../src/lib/textFile';
import { PLAYER_FROM, PLAYER_TAKE, PLAYER_URL, playerStart, playerUrl } from '../src/lib/playerScript';
import { browsingHost, setupSiteBrowser } from './siteBrowser';
import { downloadUpdate } from './updateDownload';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import type { DownloadRequest, DownloadTask, ExtMeta, ExtPageImage, ExtStream, RepoResult } from '../src/types';
import { withSoundTracks } from '../src/lib/soundTracks';
import { isPlaylist, readSubPlaylist } from '../src/lib/subPlaylist';
import { indexCandidates, loadRepo, rawFileUrl, resolveRemoteRepoUrl } from '../src/lib/repoParse';
import { foreignInstall, ownOrForeign, loneScript, scriptFormat } from '../src/lib/foreign';
import { isPbUrl } from '../src/lib/pbRepo';
import { checkNotBlockPage, getWithFallback, isGithubFile } from '../src/lib/netFallback';
import { bestVariant, soundOf, variantSize, withSound, rewritePlaylist, subToVtt } from './hls';
import { pictures } from './pictures';
import { readZipEntry, writeZip, type ZipFile } from './zip';
import { closeAllWebViews, initWebViews, webViewOp, webViewReply } from './webview';

// Covers have a store of their own (pictures.ts): this is for icons, banners and pages. It was 1 GB until 1.0.15.
app.commandLine.appendSwitch('disk-cache-size', String(256 * 1024 * 1024));
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lumina-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true },
  },
]);

const DEV_URL = process.env.LUMINA_DEV_URL;
// Dev / tests only: keep this run's data (library, progress, logins) in its own folder, apart from the installed app.
if (!app.isPackaged && process.env.LUMINA_USER_DATA) app.setPath('userData', path.resolve(process.env.LUMINA_USER_DATA));
let win: BrowserWindow | null = null;

const userDir = () => app.getPath('userData');
const extDir = () => path.join(userDir(), 'extensions');
const dlDir = () => path.join(userDir(), 'downloads');
const storeFile = () => path.join(userDir(), 'lumina.json');

// ───────────────────────── Persistent store ─────────────────────────
let store: Record<string, any> = {};
let storeLoaded = false;
let saveTimer: NodeJS.Timeout | undefined;
let saveBy = 0;

// The store is written to a temp file and renamed over the old one (never half-written, even if Lumina
// is closed mid-save, e.g. by an update), and the previous good copy is kept as lumina.json.bak.
// The AniList login also lives in its own small file, so it survives anything that happens to the store.
const authFile = () => path.join(userDir(), 'auth.json');
function readJson(file: string): any {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}
function writeAtomic(file: string, text: string) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
  } catch {
    /* keep going: the new copy matters more */
  }
  fs.renameSync(tmp, file);
}
function loadStore() {
  store = readJson(storeFile()) ?? readJson(`${storeFile()}.bak`) ?? {};
  storeLoaded = true;
  const auth = readJson(authFile());
  if (auth && (auth.tokenEnc || auth.token)) store.auth = auth;
  else if (store.auth?.tokenEnc || store.auth?.token) saveAuth(); // logins from before auth.json existed
}
/** Counts the saves, so one that is still being written can't replace a newer one. */
let storeTurn = 0;
let storeBusy = false;
let bakAt = 0;
/** The ordinary save: off the main thread's hands, as every video piece and picture passes through here too. */
async function writeStoreSoon() {
  if (!storeLoaded) return;
  if (storeBusy) return saveStore();
  storeBusy = true;
  const turn = ++storeTurn;
  const file = storeFile();
  const tmp = `${file}.next`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(store));
    // The copy to fall back on needn't be newer than a minute.
    if (Date.now() - bakAt > 60_000) {
      await fsp.copyFile(file, `${file}.bak`).catch(() => {});
      bakAt = Date.now();
    }
    if (turn === storeTurn) fs.renameSync(tmp, file);
  } catch (e) {
    console.error('store save failed', e);
    // A virus scanner had the file open, say.
    if (turn === storeTurn) setTimeout(saveStore, 1500);
  } finally {
    storeBusy = false;
  }
}
function writeStoreNow() {
  // Never write before loading (e.g. quitting at start-up while an update installs): that would save an empty store.
  if (!storeLoaded) return;
  storeTurn++;
  try {
    writeAtomic(storeFile(), JSON.stringify(store));
  } catch (e) {
    console.error('store save failed', e);
  }
}
function saveAuth() {
  try {
    if (store.auth) writeAtomic(authFile(), JSON.stringify(store.auth));
    else fs.rmSync(authFile(), { force: true });
  } catch (e) {
    console.error('auth save failed', e);
  }
}
function saveStore() {
  // Together with what follows right after, but never put off for more than 2 seconds.
  const now = Date.now();
  if (!saveTimer) saveBy = now + 2000;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    void writeStoreSoon();
  }, Math.max(0, Math.min(300, saveBy - now)));
}
function flushStore() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  writeStoreNow();
}

// ───────────────────────── Repositories ─────────────────────────
const BUILTIN_REPO = 'builtin:sample-repo';

function builtinRepoIndex() {
  const base = app.isPackaged ? path.join(process.resourcesPath, 'sample-repo') : path.join(app.getAppPath(), 'sample-repo');
  return pathToFileURL(path.join(base, 'index.json')).href;
}

/** Accepts index.json URLs, GitHub repo links, folder URLs and local paths. */
function resolveRepoUrl(u: string): string {
  u = u.trim();
  if (u === BUILTIN_REPO) return builtinRepoIndex();
  if (/^[a-zA-Z]:[\\/]/.test(u) || u.startsWith('/') || u.startsWith('\\\\')) {
    const p = u.endsWith('.json') || isPbUrl(u) ? u : path.join(u, 'index.json');
    return pathToFileURL(p).href;
  }
  return resolveRemoteRepoUrl(u);
}

/**
 * cfFetch for repositories and extension files, with a time limit: on a network that silently drops GitHub the
 * request never ended, so the mirror was never tried and every later update check waited behind it.
 */
async function fetchFile(url: string, headers?: Record<string, string>): Promise<Response> {
  const c = new AbortController();
  const late = new Error(`timed out reading ${url}`);
  // Elsewhere a Cloudflare check may be open for you to tick.
  const start = setTimeout(() => c.abort(late), isGithubFile(url) ? 15_000 : url.startsWith('https://github.com/') ? 30_000 : 200_000);
  try {
    const r = await cfFetch(url, headers, { signal: c.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    checkNotBlockPage(url, r.headers.get('content-type'));
    setTimeout(() => c.abort(late), 5 * 60_000).unref();
    return r;
  } catch (e) {
    throw c.signal.aborted ? late : e;
  } finally {
    clearTimeout(start);
  }
}

async function readText(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  if (url.startsWith('file:')) return fsp.readFile(fileURLToPath(url), 'utf8');
  // GitHub files fall back to jsDelivr's mirror when raw.githubusercontent.com can't be found (see netFallback.ts).
  return getWithFallback(url, async (u) => {
    if (!signal) return (await fetchFile(u, headers)).text();
    const r = await cfFetch(u, headers, { signal });
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${u}`);
    return r.text();
  });
}

async function readBytes(url: string): Promise<Uint8Array> {
  if (url.startsWith('file:')) return new Uint8Array(await fsp.readFile(fileURLToPath(url)));
  // Through the Cloudflare path too: .pb repositories and extension files can sit behind a check.
  return getWithFallback(url, async (u) => new Uint8Array(await (await fetchFile(u)).arrayBuffer()));
}

async function fetchRepo(url: string): Promise<RepoResult> {
  try {
    return await loadRepo(indexCandidates(resolveRepoUrl(url)), (u) => readText(u), url, readBytes);
  } catch (e: any) {
    return { url, name: url, error: friendlyNetError(e, url), extensions: [] };
  }
}

/** Chromium's net::ERR_… codes, in words people can act on. */
function friendlyNetError(e: unknown, url: string): string {
  const msg = String((e as Error)?.message ?? e);
  let host = '';
  try {
    host = new URL(url.replace(/^[a-z]+:\/\/add-repo\?url=/i, '')).hostname;
  } catch {
    /* not a URL */
  }
  const where = host || 'the site';
  if (/NAME_NOT_RESOLVED|NAME_RESOLUTION_FAILED|ENOTFOUND|EAI_AGAIN/.test(msg))
    return `Your network can't find ${where} right now (its name didn't resolve). If it keeps happening, your internet provider may be blocking it: a VPN or a different DNS (1.1.1.1) helps.`;
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED|NETWORK_IO_SUSPENDED/.test(msg)) return "You're offline. Check your connection and try again.";
  if (/CONNECTION_REFUSED|CONNECTION_CLOSED|CONNECTION_RESET|HTTP2_PROTOCOL_ERROR|EMPTY_RESPONSE|SSL_PROTOCOL_ERROR|CONNECTION_ABORTED/.test(msg))
    return `${where} closed the connection. The site may be down, or blocked on your network (a VPN can help).`;
  if (/TIMED_OUT/.test(msg)) return `${where} took too long to answer. Try again later.`;
  if (/CERT_|SSL/.test(msg)) return `${where} has a broken security certificate, so Lumina won't load it.`;
  if (/HTTP 404/.test(msg)) return 'Nothing at that link (404). Check that it points to a repository (an index.min.json, a GitHub repo, or a repo link from the source).';
  if (/HTTP 403/.test(msg)) return `${where} refused the request (403).`;
  return msg;
}

// ───────────────────────── Extension host ─────────────────────────
let host: UtilityProcess | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; again?: () => boolean }>();

function getHost(): UtilityProcess {
  if (host) return host;
  const h = utilityProcess.fork(path.join(__dirname, 'extHost.js'), [], {
    serviceName: 'Lumina Extensions',
    stdio: 'pipe',
    // Closes the way out of the extensions' vm (see lockDown in extHost.ts). The plain flag without --js-flags does nothing.
    execArgv: ['--js-flags=--disallow-code-generation-from-strings'],
    env: {},
  });
  // The host's console output and crash reports end up in the main process log.
  h.stdout?.on('data', (d) => process.stdout.write(`[ext] ${d}`));
  h.stderr?.on('data', (d) => process.stderr.write(`[ext] ${d}`));
  h.on('message', (m: { reqId: number; ok: boolean; result?: unknown; error?: string; cf?: number; req?: any }) => {
    if (m.cf != null) {
      // A JS extension hit a Cloudflare check: make the request with Lumina's browser engine.
      void browserFetchForExtension(m.req ?? {}).then(
        (result) => h.postMessage({ cfReply: m.cf, ok: true, result }),
        (e) => h.postMessage({ cfReply: m.cf, ok: false, error: String(e?.message ?? e) }),
      );
      return;
    }
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
  });
  h.on('exit', (code) => {
    if (code) console.error(`[ext] extension host exited with code ${code}`);
    // One that was replaced takes along only its own calls: they were all made before the new one started.
    if (host === h) host = null;
    const last = lastSeqOf.get(h) ?? seq;
    for (const [id, p] of pending) {
      if (id > last) continue;
      if (!quitting && p.again?.()) continue; // not its fault: asked again on a new host
      pending.delete(id);
      p.reject(new Error('The extension host stopped unexpectedly'));
    }
  });
  host = h;
  return h;
}
/** Calls up to this number went to a host that has been replaced since. */
const lastSeqOf = new WeakMap<UtilityProcess, number>();

// ───────────────────────── Aniyomi APK bridge ─────────────────────────
// Aniyomi extensions are Android APKs. On PC they run in a Java process (aniyomi-bridge/): it converts
// each APK's dex code to a jar and answers Lumina-shaped JSON, one request/reply per line on stdin/stdout.
const apkDir = () => path.join(extDir(), 'apk');
const apkFile = (id: string) => path.join(apkDir(), `${id}.apk`);
const APK_METHODS = ['getPopular', 'getLatest', 'search', 'getFilters', 'getDetails', 'getEpisodes', 'getStreams'];
/** Mihon / Tachiyomi manga APKs (same bridge). */
const MANGA_APK_METHODS = ['getPopular', 'getLatest', 'search', 'getFilters', 'getDetails', 'getChapters', 'getPages'];

let bridge: import('node:child_process').ChildProcessWithoutNullStreams | null = null;
let bridgeReady: Promise<void> | null = null;
let bridgeSeq = 0;
const bridgePending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function bridgeJar(): string {
  const candidates = app.isPackaged
    ? [path.join(process.resourcesPath, 'aniyomi-bridge.jar')]
    : [path.join(app.getAppPath(), 'aniyomi-bridge', 'anitester', 'build', 'lumina-aniyomi-bridge.jar')];
  const jar = candidates.find((p) => fs.existsSync(p));
  if (!jar) throw new Error('The Aniyomi bridge is missing. Build it with "npm run build:bridge".');
  return jar;
}

function javaExe(): string {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java';
  const bundled = path.join(app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'build'), 'jre', 'bin', exe);
  if (fs.existsSync(bundled)) return bundled;
  if (process.env.JAVA_HOME && fs.existsSync(path.join(process.env.JAVA_HOME, 'bin', exe))) {
    return path.join(process.env.JAVA_HOME, 'bin', exe);
  }
  return exe; // on PATH
}

// The security manager: see Guard.kt, which keeps extensions out of the user's files.
// tmpdir: in the bridge's own folder (Java reads it once, before Guard.kt could set it), where extensions may write.
const bridgeArgs = () => ['-Xmx512m', '-Xss256m', '-Djava.security.manager=allow', '-Djava.io.tmpdir=tmp', '-Dfile.encoding=UTF-8', `-Dlumina.ua=${BROWSER_UA}`, '-jar', bridgeJar()];
/**
 * What Java has loaded and checked by the time the bridge is up, saved in one file (a class data archive): the next
 * start takes about half the time. Made once per version by a second, quiet run; Java ignores a file that doesn't fit.
 * Named without a folder (it lies in the bridge's own), as Java can't open every user name's path.
 */
function quickStartFile(): string {
  const at = [bridgeJar(), javaExe()].map((p) => fs.statSync(p, { throwIfNoEntry: false })).map((s) => (s ? s.size + Math.round(s.mtimeMs) : 0));
  return `start-${at.map((n) => n.toString(36)).join('-')}.jsa`;
}
let quickMaker: import('node:child_process').ChildProcess | null = null;
let quickTried = false;
async function makeQuickStart() {
  const dir = path.join(userDir(), 'aniyomi');
  const name = quickStartFile();
  if (quickTried || quitting || fs.existsSync(path.join(dir, name))) return;
  // Not while something is being looked for or played.
  if (!bridge || bridgePending.size) return void setTimeout(() => void makeQuickStart().catch(() => {}), 30_000);
  quickTried = true;
  for (const n of await fsp.readdir(dir)) if (/^start-.*\.jsa(\.tmp)?$/.test(n)) await fsp.rm(path.join(dir, n), { force: true }).catch(() => {});
  const apks = Object.values((store.installed ?? {}) as Record<string, ExtMeta>).filter((m) => m.apk).map((m) => apkFile(m.id)).filter((p) => fs.existsSync(p));
  const p = spawn(javaExe(), [`-XX:ArchiveClassesAtExit=${name}.tmp`, ...bridgeArgs()], { cwd: dir, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  quickMaker = p;
  try {
    os.setPriority(p.pid!, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    /* only politeness */
  }
  const giveUp = setTimeout(() => p.kill(), 120_000);
  p.stdin!.on('error', () => {});
  let left = apks.length;
  let buf = '';
  p.stdout!.setEncoding('utf8');
  p.stdout!.on('data', (chunk: string) => {
    buf += chunk;
    const lines = buf.split('\n');
    buf = lines.pop()!;
    for (const l of lines) {
      if (l.startsWith('{"id":0,')) apks.forEach((apk, i) => p.stdin!.write(JSON.stringify({ id: i + 1, op: 'info', apk }) + '\n'));
      else if (l.startsWith('{"id":')) left--;
      if (left <= 0) p.stdin!.end(); // it closes, and Java writes the file
    }
  });
  const code = await new Promise<number | null>((ok) => p.on('exit', ok).on('error', () => ok(-1)));
  clearTimeout(giveUp);
  quickMaker = null;
  const made = path.join(dir, `${name}.tmp`);
  if (code === 0 && fs.existsSync(made)) await fsp.rename(made, path.join(dir, name));
  else {
    await fsp.rm(made, { force: true }).catch(() => {});
    // It can't be made here: an empty file, so it isn't tried at every start.
    if (code !== null && !quitting) await fsp.writeFile(path.join(dir, name), '');
  }
}

/** The secret the addresses of APK extensions' pages are made with: the same one every start, so kept pages are found again. */
function imgSalt(dir: string): string {
  const file = path.join(dir, 'img-salt');
  try {
    const had = fs.readFileSync(file, 'utf8');
    if (had) return had;
  } catch {
    /* the first start */
  }
  const made = crypto.randomUUID();
  try {
    fs.writeFileSync(file, made);
  } catch {
    /* for this run only then */
  }
  return made;
}
/** Where the helper serves pages now, once it has given some. */
let imgPort = '';
const imgAddress = /^http:\/\/127\.0\.0\.1:(\d+)\/img\//;
/** A page's address from before the helper's last start, with the port of now (waited for while the chapter's list is on its way). */
async function nowImage(url: string, signal?: AbortSignal): Promise<string> {
  for (let i = 0; !imgPort && i < 150 && !signal?.aborted; i++) await sleep(100);
  return imgPort ? url.replace(imgAddress, `http://127.0.0.1:${imgPort}/img/`) : url;
}

function startBridge(): Promise<void> {
  if (bridge && bridgeReady) return bridgeReady;
  const cwd = path.join(userDir(), 'aniyomi');
  fs.mkdirSync(cwd, { recursive: true });
  imgPort = '';
  // The bridge adds stack-map frames to converted APK code, so the JVM verifies it normally: a broken
  // method fails that one call instead of crashing the JVM. Never let Playwright download a browser.
  // -Xss: Android gives threads bigger stacks than Java's default; deep regex work in some extensions needs it.
  const quick = quickStartFile();
  const args = [...((fs.statSync(path.join(cwd, quick), { throwIfNoEntry: false })?.size ?? 0) > 0 ? [`-XX:SharedArchiveFile=${quick}`] : []), ...bridgeArgs()];
  const env = { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1', LUMINA_IMG_SALT: imgSalt(cwd) };
  const p = spawn(javaExe(), args, { cwd, env, windowsHide: true });
  bridge = p;
  // Extensions' WebViews: hidden windows that talk to this bridge process.
  initWebViews({
    write: (o) => {
      if (!p.killed && p.stdin?.writable) p.stdin.write(JSON.stringify(o) + '\n');
    },
    userAgent: BROWSER_UA,
    clearanceCookies: (url) => cfSession().cookies.get({ url }),
  });
  let buf = '';
  let errTail = '';
  bridgeReady = new Promise<void>((resolve, reject) => {
    p.on('error', (e) =>
      reject(new Error(`Couldn't start Java for Aniyomi extensions (${e.message}). Install Java 17+ or use a build with the bundled runtime.`)),
    );
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let m: { id: number; ok: boolean; result?: unknown; error?: string; host?: number; op?: string; args?: any; wvr?: number };
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.host != null) {
          void answerBridge(p, m.host, m.op ?? '', m.args ?? {});
          continue;
        }
        // The bridge answering a WebView event (see webview.ts).
        if (m.wvr != null) {
          webViewReply(m.wvr, m.result);
          continue;
        }
        if (m.id === 0) {
          resolve();
          continue;
        }
        const req = bridgePending.get(m.id);
        if (!req) continue;
        bridgePending.delete(m.id);
        if (m.ok) req.resolve(m.result);
        else req.reject(new Error(m.error || 'The extension failed'));
      }
    });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (chunk: string) => {
      errTail = (errTail + chunk).slice(-2000);
      // LUMINA_BRIDGE_DEBUG=1: show the bridge's Java log (stack traces) in the app's own output.
      if (process.env.LUMINA_BRIDGE_DEBUG === '1') process.stderr.write(`[bridge] ${chunk}`);
    });
    p.on('exit', (code) => {
      closeAllWebViews();
      if (bridge === p) {
        bridge = null;
        bridgeReady = null;
      }
      const why = new Error(`The Aniyomi bridge stopped (exit ${code}). ${errTail.split('\n').filter(Boolean).slice(-2).join(' ')}`.trim());
      reject(why);
      for (const r of bridgePending.values()) r.reject(why);
      bridgePending.clear();
    });
  });
  bridgeReady.catch(() => {
    if (bridge === p) {
      bridge = null;
      bridgeReady = null;
    }
  });
  return bridgeReady;
}

async function bridgeCall(req: Record<string, unknown>, timeoutMs = 95_000): Promise<unknown> {
  await startBridge();
  const id = ++bridgeSeq;
  return new Promise((resolve, reject) => {
    // The deadline waits while a Cloudflare check window is open: the user may be solving it.
    let timer: NodeJS.Timeout;
    const arm = (ms: number) =>
      (timer = setTimeout(() => {
        if (cfOpen > 0) return arm(5000);
        if (bridgePending.delete(id)) reject(new Error('The extension took too long to respond'));
      }, ms));
    arm(timeoutMs);
    bridgePending.set(id, {
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    bridge!.stdin.write(JSON.stringify({ ...req, id }) + '\n');
  });
}

// ───────────────────────── Requests from the bridge ─────────────────────────
/** The User-Agent of Lumina's own Chromium, without the Electron and app tokens. Extensions default to it. */
const BROWSER_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
let cfOpen = 0;
const cfSolving = new Map<string, Promise<Electron.Cookie[]>>();

async function answerBridge(p: ReturnType<typeof spawn>, host: number, op: string, args: any) {
  const send = (o: object) => {
    if (!p.killed && p.stdin?.writable) p.stdin.write(JSON.stringify({ host, ...o }) + '\n');
  };
  try {
    if (op === 'fetch') {
      send({ ok: true, result: await browserFetchForExtension(args) });
      return;
    }
    if (op.startsWith('wv.')) {
      send({ ok: true, result: await webViewOp(op, args) });
      return;
    }
    if (op !== 'cf') throw new Error(`Unknown request ${op}`);
    // Same rules as cfFetch: a blocked site, or a check that just failed / was closed, doesn't open another window.
    const cfUrl = new URL(String(args.url));
    const blockedAt = cfBlockedAt.get(cfUrl.origin);
    if (blockedAt && Date.now() - blockedAt < CF_BLOCK_MS) throw cfBlockError(cfUrl.hostname);
    if (cfRefusedLately(cfUrl.origin)) throw cfRefusedError(cfUrl.hostname);
    const failedAt = cfFailedAt.get(cfUrl.origin);
    if (failedAt && Date.now() - failedAt < CF_RETRY_MS)
      throw new Error(`${cfUrl.hostname}'s Cloudflare check wasn't passed a moment ago. Try again in a few minutes.`);
    let cookies: Electron.Cookie[];
    try {
      // A pass you already earned is reused: if Lumina's browser still gets through with it, hand it back
      // instead of throwing it away and asking you to tick the box again. (The bridge then makes the
      // requests through this browser engine if Java alone is still turned away.)
      // One browser identity for every check and every request after it: a pass only works with the identity it
      // was earned with, and an extension's own (a phone's, say) would make the requests Lumina's browser makes for
      // it (when Java is turned away) ask for a second tick.
      cookies = (await stillPasses(String(args.url), uaFor(String(args.url)))) ?? (await solveCloudflare(String(args.url), BROWSER_UA));
      cfOrigins.add(cfUrl.origin);
      cfFailedAt.delete(cfUrl.origin);
    } catch (e) {
      if ((e as Error).message === CF_BLOCKED) {
        cfBlockedAt.set(cfUrl.origin, Date.now());
        throw cfBlockError(cfUrl.hostname);
      }
      if (CF_REFUSED.test((e as Error).message)) throw e;
      if (!/in the background/.test((e as Error).message) && !CF_LATER.test((e as Error).message)) cfFailedAt.set(cfUrl.origin, Date.now());
      throw e;
    }
    send({
      ok: true,
      result: {
        cookies: cookies.map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expirationDate,
          secure: c.secure,
          httpOnly: c.httpOnly,
        })),
      },
    });
  } catch (e: any) {
    send({ ok: false, error: e?.message ?? String(e) });
  }
}

/** The saved Cloudflare pass for this URL, if Lumina's browser engine still gets through with it; else null. */
async function stillPasses(url: string, userAgent: string): Promise<Electron.Cookie[] | null> {
  const ses = cfSession();
  if (!(await shareClearance(url))) return null;
  try {
    const r = await ses.fetch(url, { headers: { 'User-Agent': userAgent }, signal: AbortSignal.timeout(15_000) });
    void r.body?.cancel().catch(() => {});
    if (isCfChallenge(r)) return null;
    return await ses.cookies.get({ url });
  } catch {
    return null;
  }
}

/**
 * Cloudflare sets its pass (cf_clearance) as a partitioned cookie: Chromium only sends it while the site itself is
 * open as a page. Lumina's own requests (search, chapter lists, images, video, the APK bridge) are never "on" the
 * site, so the pass was never sent and every request was challenged again. This copies the pass into an ordinary
 * cookie for the same site, which every request carries. Returns true if this URL now has a pass.
 */
async function shareClearance(url: string): Promise<boolean> {
  const ses = cfSession();
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return false;
  }
  const covers = (d?: string) => !!d && (host === d.replace(/^\./, '') || host.endsWith(d.startsWith('.') ? d : '.' + d));
  const all = (await ses.cookies.get({ name: 'cf_clearance' }).catch(() => [] as Electron.Cookie[])).filter((c) => covers(c.domain));
  if (!all.length) return false;
  const usable = await ses.cookies.get({ url, name: 'cf_clearance' }).catch(() => [] as Electron.Cookie[]);
  // The newest pass (a fresh check replaces an older one).
  const newest = all.sort((a, b) => (b.expirationDate ?? 0) - (a.expirationDate ?? 0))[0];
  if (usable.some((c) => c.value === newest.value)) return true;
  await ses.cookies
    .set({
      url: `https://${host}/`,
      name: 'cf_clearance',
      value: newest.value,
      domain: newest.domain,
      path: newest.path || '/',
      secure: true,
      httpOnly: newest.httpOnly,
      expirationDate: newest.expirationDate,
      sameSite: 'no_restriction',
    })
    .catch(() => {});
  return true;
}

/** This site's Cloudflare passes, in any form. */
async function passValues(url: string): Promise<string[]> {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return [];
  }
  const all = await cfSession().cookies.get({ name: 'cf_clearance' }).catch(() => [] as Electron.Cookie[]);
  return all.filter((c) => !!c.domain && (host === c.domain.replace(/^\./, '') || host.endsWith(c.domain.startsWith('.') ? c.domain : '.' + c.domain))).map((c) => c.value);
}
const hasClearance = async (url: string) => (await passValues(url)).length > 0;
/** The site's cookies once a check is done, with the pass made usable for every request. */
async function sharedCookies(url: string): Promise<Electron.Cookie[]> {
  await shareClearance(url);
  return cfSession().cookies.get({ url }).catch(() => [] as Electron.Cookie[]);
}

/** The session that passes Cloudflare checks and makes the requests that need them (shared cookies). */
const cfSession = () => session.fromPartition('persist:lumina-cf');
/** Origins that needed a Cloudflare check: requests to them use the browser User-Agent the check was passed with. */
const cfOrigins = new Set<string>();
/** Origins whose check failed recently: don't open a window for them again straight away. */
const cfFailedAt = new Map<string, number>();
/** Origins that answered with Cloudflare's "you have been blocked" page: no window, a clear error instead. */
const cfBlockedAt = new Map<string, number>();
/** Origins whose check wants a click, found while you weren't watching: nothing is shown until you are. */
const cfWantsClick = new Map<string, number>();
/**
 * The check panel opens only right after you press Retry on a source. It used to open while a video was playing
 * too, but requests left over from the automatic source search then put it in front of the episode, and ticking it
 * rarely got through anyway. Now a site that wants a click is skipped (another source plays) unless you ask for it.
 */
let cfAllowUntil = 0;
/** The site Retry was pressed for ('' when not known: then any). Leftover searches of other sites don't open theirs. */
let cfAllowHost = '';
const siteOf = (host: string) => host.split('.').slice(-2).join('.');
const cfMayShow = (host: string) => Date.now() < cfAllowUntil && (!cfAllowHost || siteOf(cfAllowHost) === siteOf(host));
/**
 * Sites that hand Lumina a pass and then turn that same pass away on the next page (measured on nhentai.com, also
 * without any click): their check starts over for ever, so it is closed and the source counts as blocked for a while.
 */
const cfRefusedAt = new Map<string, number>();
const cfRefusedLately = (origin: string) => Date.now() - (cfRefusedAt.get(origin) ?? 0) < CF_BLOCK_MS;
const CF_REFUSED = /turned its own pass away/;
// "blocking Lumina" is what the UI looks for to count a source as down (DOWN_ERROR in extensions.ts).
const cfRefusedError = (host: string) =>
  new Error(`${host} is blocking Lumina: its Cloudflare check passed, then turned its own pass away. Ticking again won't help. Pick another source.`);
/** The UI looks for this wording (NEEDS_CHECK in extensions.ts). */
const cfLaterError = (host: string) => new Error(`${host} needs a quick check first.`);
const CF_LATER = /needs a quick check first/;
/** A failed or closed check isn't retried (no new window) for this long. */
const CF_RETRY_MS = 10 * 60_000;
const CF_BLOCK_MS = 30 * 60_000;
const CF_BLOCKED = 'cf-blocked';
const CF_BLOCK_PAGE = /you have been blocked|cf-error-details|error code:?\s*10(0[0-9]|1[0-9]|20)\b|access denied \| [^<]*cloudflare/i;
const cfBlockError = (host: string) =>
  new Error(
    `${host} is blocking Lumina (Cloudflare "you have been blocked", not a check you can pass). The site may only allow some countries or networks. Try again later, use a VPN, or pick another source.`,
  );

/** Is this response Cloudflare's challenge page (rather than the site's own answer)? */
function isCfChallenge(r: Response): boolean {
  if (r.status !== 403 && r.status !== 503 && r.status !== 429) return false;
  if (r.headers.get('cf-mitigated') === 'challenge') return true;
  return /cloudflare/i.test(r.headers.get('server') ?? '') && /text\/html/i.test(r.headers.get('content-type') ?? '') && r.status !== 429;
}

/**
 * mediaFetch that gets past Cloudflare: when the answer is a challenge page, the check is passed in a browser
 * window (hidden unless the site wants a click) and the request is made again with its clearance.
 */
async function cfFetch(url: string, headers: Record<string, string> = {}, init: FetchInit = {}): Promise<Response> {
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    /* not a URL: mediaFetch reports it */
  }
  // A Cloudflare pass only works with the browser identity it was earned with. A site with a saved pass (from
  // this run or an earlier one: the cookies are kept on disk) always gets that identity, so a pass ticked once keeps
  // working after Lumina restarts instead of asking again.
  if (origin && ((await shareClearance(url)) || uaFor(url) !== BROWSER_UA)) cfOrigins.add(origin);
  const withUa = () => (cfOrigins.has(origin) ? { ...dropHeader(headers, 'user-agent'), 'User-Agent': uaFor(url) } : headers);
  // A site with a Cloudflare pass: only the usual connections have it.
  const r = await mediaFetch(url, withUa(), cfOrigins.has(origin) ? { ...init, lane: 0 } : init);
  if (!isCfChallenge(r) || !origin || init.signal?.aborted) return r;
  const host = new URL(url).hostname;
  const blocked = cfBlockedAt.get(origin);
  if (blocked && Date.now() - blocked < CF_BLOCK_MS) throw cfBlockError(host);
  if (cfRefusedLately(origin)) throw cfRefusedError(host);
  const failed = cfFailedAt.get(origin);
  if (failed && Date.now() - failed < CF_RETRY_MS) return r;
  // "Sorry, you have been blocked" (a Cloudflare firewall rule, often by country) is not a check anyone can pass:
  // say so, and don't open a window for it.
  if (r.headers.get('cf-mitigated') !== 'challenge') {
    const text = await r.clone().text().catch(() => '');
    if (CF_BLOCK_PAGE.test(text)) {
      cfBlockedAt.set(origin, Date.now());
      void r.body?.cancel().catch(() => {});
      throw cfBlockError(host);
    }
  }
  void r.body?.cancel().catch(() => {});
  try {
    await solveCloudflare(url, BROWSER_UA);
  } catch (e) {
    if ((e as Error).message === CF_BLOCKED) {
      cfBlockedAt.set(origin, Date.now());
      throw cfBlockError(host);
    }
    if (CF_LATER.test((e as Error).message) || CF_REFUSED.test((e as Error).message)) throw e;
    if (!/in the background/.test((e as Error).message)) cfFailedAt.set(origin, Date.now());
    throw new Error(`${host} is behind a Cloudflare check that wasn't passed (${(e as Error).message})`);
  }
  cfOrigins.add(origin);
  cfFailedAt.delete(origin);
  return mediaFetch(url, withUa(), init);
}

function dropHeader(h: Record<string, string>, name: string) {
  return Object.fromEntries(Object.entries(h).filter(([k]) => k.toLowerCase() !== name));
}

/** Headers Chromium sets itself (or refuses from callers). */
const BROWSER_OWNED = new Set(['host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding', 'keep-alive', 'te', 'upgrade', 'cookie']);
/** Sec-Fetch-…, Sec-CH-…, Proxy-…: Chromium writes these itself and refuses a whole request that brings its own. */
const browserSets = (name: string) => BROWSER_OWNED.has(name.toLowerCase()) || /^(sec|proxy)-/i.test(name);

/**
 * A request for an extension (APK bridge or JS host) made by Lumina's browser engine: same network stack and
 * cookies as the window that passed the Cloudflare check, so the site sees a browser.
 * args: { url, method, headers, body (base64), cookies: [{ name, value, domain, path }] }
 */
async function browserFetchForExtension(args: any) {
  const url = String(args.url);
  const ses = cfSession();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries((args.headers ?? {}) as Record<string, string>)) {
    if (k.toLowerCase() === 'cookie') {
      // A Cookie header the extension set itself: put it in the session's jar.
      for (const part of String(v).split(';')) {
        const i = part.indexOf('=');
        // Never the Cloudflare pass: Lumina's own (from the check) is the one that works; an extension's copy may be stale.
        if (i > 0 && part.slice(0, i).trim() !== 'cf_clearance') await ses.cookies.set({ url, name: part.slice(0, i).trim(), value: part.slice(i + 1).trim() }).catch(() => {});
      }
    } else if (!browserSets(k)) headers[k] = String(v);
  }
  for (const c of (args.cookies ?? []) as { name: string; value: string; domain?: string; path?: string }[]) {
    if (c.name === 'cf_clearance') continue;
    await ses.cookies.set({ url, name: c.name, value: c.value, path: c.path || '/', domain: c.domain || undefined }).catch(() => {});
  }
  const method = String(args.method || 'GET').toUpperCase();
  const body = args.body && method !== 'GET' && method !== 'HEAD' ? Buffer.from(String(args.body), 'base64') : undefined;
  const r = await cfFetch(url, headers, { method, body, redirect: 'follow' });
  const buf = Buffer.from(await r.arrayBuffer());
  const outHeaders: Record<string, string> = {};
  r.headers.forEach((v, k) => (outHeaders[k] = v));
  const cookies = await ses.cookies.get({ url: r.url || url }).catch(() => [] as Electron.Cookie[]);
  return {
    status: r.status,
    statusText: r.statusText,
    url: r.url || url,
    headers: outHeaders,
    body: buf.toString('base64'),
    cookies: cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expirationDate, secure: c.secure, httpOnly: c.httpOnly })),
  };
}

/**
 * Passes a site's Cloudflare check the way Aniyomi does with its WebView: load the page in a real browser
 * with the extension's User-Agent and wait for the clearance cookie. The window stays hidden while the
 * check runs by itself, and shows when the site wants the user to tick the box.
 */
// ───── Passes earned by older versions (in Edge or Chrome) ─────
/** Site (cookie domain, e.g. "nhentai.com") → the User-Agent its pass was earned with (kept until it's replaced). */
const passUa = (): Record<string, string> => (store.cfUa && typeof store.cfUa === 'object' ? store.cfUa : (store.cfUa = {}));
/** The User-Agent requests to this URL must use: the one its Cloudflare pass belongs to, else Lumina's. */
function uaFor(url: string): string {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    return BROWSER_UA;
  }
  for (const [d, ua] of Object.entries(passUa())) if (host === d || host.endsWith('.' + d)) return ua;
  return BROWSER_UA;
}
/** The check shown inside Lumina (when a site wants a click). */
interface InAppControl {
  /** Where the panel's frame is, in the window; null hides the page. */
  place(r: Electron.Rectangle | null): void;
  cancel(): void;
}
let inApp: { host: string; control: InAppControl } | null = null;
function showInApp(host: string, control: InAppControl) {
  if (!win || win.isDestroyed()) return null;
  inApp = { host, control };
  win.webContents.send('cf:show', { host });
  const w = win;
  const again = () => !w.isDestroyed() && w.webContents.send('cf:place');
  const away = () => control.place(null);
  w.on('move', again);
  w.on('resize', again);
  w.on('restore', again);
  w.on('focus', again);
  w.on('minimize', away);
  const stop = () => {
    w.off('move', again);
    w.off('resize', again);
    w.off('restore', again);
    w.off('focus', again);
    w.off('minimize', away);
  };
  return {
    close: () => {
      if (inApp?.control !== control) return;
      inApp = null;
      stop();
      if (win && !win.isDestroyed()) win.webContents.send('cf:close');
    },
  };
}

/**
 * Passes a site's Cloudflare check, always inside Lumina: no other browser or window is opened. First silently, in
 * Lumina's own hidden browser (most checks pass by themselves there in a few seconds). One that wants a click
 * opens in the check panel, for you to tick, but only while you're watching or reading (or pressed Retry). Searches
 * and lists never open it: that site is skipped with a clear message, at once for the next 10 minutes.
 */
function solveCloudflare(url: string, userAgent: string): Promise<Electron.Cookie[]> {
  const origin = new URL(url).origin;
  const running = cfSolving.get(origin);
  if (running) return running;
  const host = new URL(url).hostname;
  // You have the site open in Lumina's browser: a second check would throw away the pass you're earning there.
  if (browsingHost() === host) return Promise.reject(cfLaterError(host));
  const asked = cfWantsClick.get(origin);
  const known = !!asked && Date.now() - asked < CF_RETRY_MS;
  if (known && !cfMayShow(host)) return Promise.reject(cfLaterError(host));
  // Already known to want a click: straight to the panel instead of another hidden try.
  const job = (known ? Promise.reject(new Error(CF_NEEDS_CLICK)) : solveInWindow(url, userAgent))
    .catch((e: Error) => {
      if (e.message !== CF_NEEDS_CLICK) throw e;
      cfWantsClick.set(origin, Date.now());
      if (!cfMayShow(host)) throw cfLaterError(host);
      return solveInPanel(url, userAgent);
    })
    .catch((e: Error) => {
      if (CF_REFUSED.test(e.message)) cfRefusedAt.set(origin, Date.now());
      throw e;
    })
    .then((cookies) => {
      cfWantsClick.delete(origin);
      forgetPassUa(url);
      return cookies;
    });
  cfSolving.set(origin, job);
  job.finally(() => cfSolving.delete(origin)).catch(() => {});
  return job;
}

/** A pass earned in Lumina's own browser goes with Lumina's User-Agent, not one from an earlier check in Edge. */
function forgetPassUa(url: string) {
  const host = new URL(url).hostname;
  let changed = false;
  for (const d of Object.keys(passUa()))
    if (host === d || host.endsWith('.' + d)) {
      delete passUa()[d];
      changed = true;
    }
  if (changed) saveStore();
}

const CF_NEEDS_CLICK = 'cf-needs-click';
/** How a check is going: passed, still on Cloudflare's page, or refused outright. */
async function checkState(wc: Electron.WebContents, url: string): Promise<'passed' | 'open' | 'waiting' | 'blocked'> {
  const ask = <T>(code: string, none: T) =>
    Promise.race([wc.executeJavaScript(code).catch(() => none) as Promise<T>, new Promise<T>((r) => setTimeout(() => r(none), 1500))]);
  const title = wc.getTitle();
  // Don't copy the pass while Cloudflare's page is still working: two passes at once can send it round again.
  const cleared = await hasClearance(url);
  const titleSaysChallenge = /just a moment|attention required|un instant|einen moment|un momento|checking your browser|security verification/i.test(title);
  // Cloudflare's own challenge page and widget. (Not the plain /cdn-cgi/challenge-platform/ script: Cloudflare
  // adds that to ordinary pages too.) executeJavaScript waits for the page to stop loading, which some sites
  // never do, so it gets a short deadline: no answer counts as "unknown", not as "still on the challenge".
  const challengeDom = await ask<boolean | null>(
    `!!document.querySelector('#challenge-form, #challenge-stage, #challenge-running, #cf-challenge-running, #turnstile-wrapper, script[src*="/cdn-cgi/challenge-platform/h/"], iframe[src*="challenges.cloudflare.com"]')`,
    null,
  );
  // A firewall block page ("Sorry, you have been blocked"): there's nothing to tick, so don't show it.
  const blocked = await ask<boolean>(
    `!!document.querySelector('#cf-error-details, .cf-error-code') || /you have been blocked/i.test(document.body ? document.body.innerText : '')`,
    false,
  );
  const loading = wc.isLoading();
  if (process.env.LUMINA_CF_DEBUG) console.log(`[cf] ${new URL(url).hostname} title="${title}" cleared=${cleared} loading=${loading} dom=${challengeDom}`);
  if (blocked) return 'blocked';
  // Cleared and off Cloudflare's page: done, even if the site itself is still loading ads.
  if (cleared && !titleSaysChallenge && challengeDom !== true) return 'passed';
  // 'open': let through without a challenge (Cloudflare only stopped the extension's client). Requests then go
  // through this browser engine.
  return titleSaysChallenge || challengeDom === true || (loading && challengeDom === null) ? 'waiting' : 'open';
}

/** Watches a check page until it's passed (two calm looks in a row when there was no challenge at all). */
function watchCheck(wc: Electron.WebContents, url: string, finish: (err: Error | null, cookies?: Electron.Cookie[]) => void) {
  const started = Date.now();
  let calm = 0;
  let busy = false;
  const poll = setInterval(async () => {
    if (wc.isDestroyed() || busy) return;
    busy = true;
    try {
      const st = await checkState(wc, url);
      if (st === 'blocked') return finish(new Error(CF_BLOCKED));
      calm = st === 'open' ? calm + 1 : 0;
      if (st === 'passed' || (calm >= 2 && Date.now() - started > 2500)) finish(null, await sharedCookies(url));
    } catch {
      /* page going away */
    } finally {
      busy = false;
    }
  }, 1000);
  // A challenge again although the site just gave a pass: once can happen, twice (with two different passes) is a no.
  const seen = new Set<string>();
  const ready = passValues(url).then((v) => v.forEach((x) => seen.add(x)));
  let refused = 0;
  const onNav = async (_e: unknown, _url: string, code: number) => {
    if (process.env.LUMINA_CF_DEBUG) console.log(`[cf] nav ${code} passes=${(await passValues(url)).map((v) => v.slice(0, 6)).join()} seen=${seen.size} refused=${refused}`);
    if (code !== 403 && code !== 503) return;
    await ready;
    const fresh = (await passValues(url)).filter((v) => !seen.has(v));
    if (!fresh.length) return;
    fresh.forEach((v) => seen.add(v));
    if (++refused >= 2) finish(cfRefusedError(new URL(url).hostname));
  };
  wc.on('did-navigate', onNav);
  return () => {
    clearInterval(poll);
    if (!wc.isDestroyed()) wc.off('did-navigate', onNav);
  };
}
/** Opens the site in a check page, without the old pass (a stale one is why we're here). */
function openCheck(wc: Electron.WebContents, url: string, userAgent: string, fail: (e: Error) => void) {
  const ses = cfSession();
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  ses.cookies
    .get({ url, name: 'cf_clearance' })
    .then((old) => Promise.all(old.map((c) => ses.cookies.remove(url, c.name))))
    .catch(() => {})
    .then(() => wc.loadURL(url, { userAgent: userAgent || BROWSER_UA }))
    // Cloudflare's page reloads itself, which aborts the first load: only a dead connection is fatal.
    .catch((e) => {
      if (/NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|CONNECTION_REFUSED|ADDRESS_UNREACHABLE/.test(e.message)) fail(new Error(`couldn't reach ${new URL(url).hostname} (${e.message})`));
    });
}

/** Passes a check unseen. One that still wants something after a few seconds (a click) fails with CF_NEEDS_CLICK. */
function solveInWindow(url: string, userAgent: string): Promise<Electron.Cookie[]> {
  return new Promise<Electron.Cookie[]>((resolve, reject) => {
    const cf = new BrowserWindow({
      width: 520,
      height: 680,
      show: false,
      // A hidden or minimised main window would hide its child too: the check window stands on its own then.
      parent: win && win.isVisible() && !win.isMinimized() ? win : undefined,
      autoHideMenuBar: true,
      backgroundColor: '#09080f',
      skipTaskbar: true,
      focusable: false,
      // Chromium slows down and pauses hidden windows, and Cloudflare's automatic check then never finishes
      // (it did in Aniyomi's WebView, which isn't throttled). So the window runs "visible" but fully
      // transparent and click-through: the check runs at full speed and you don't see it.
      webPreferences: { session: cfSession(), sandbox: true, contextIsolation: true, backgroundThrottling: false },
    });
    cf.setOpacity(0);
    cf.setIgnoreMouseEvents(true);
    cf.showInactive();
    cfOpen++;
    let finished = false;
    const finish = (err: Error | null, cookies?: Electron.Cookie[]) => {
      if (finished) return;
      finished = true;
      stop();
      clearTimeout(giveUp);
      cfOpen--;
      if (!cf.isDestroyed()) cf.destroy();
      if (err) reject(err);
      else resolve(cookies!);
    };
    const stop = watchCheck(cf.webContents, url, finish);
    // Checks that pass by themselves took about 15 s when measured; after Retry you can tick sooner.
    const giveUp = setTimeout(() => finish(new Error(CF_NEEDS_CLICK)), cfMayShow(new URL(url).hostname) ? 8000 : 20_000);
    cf.on('closed', () => finish(new Error('the check was closed before it finished')));
    openCheck(cf.webContents, url, userAgent, finish);
  });
}

/** One check at a time in the panel: others wait their turn. */
let panelQueue: Promise<unknown> = Promise.resolve();
/** The check page itself, shown inside Lumina's window over the check panel's frame, for you to tick the box. */
function solveInPanel(url: string, userAgent: string): Promise<Electron.Cookie[]> {
  const host = new URL(url).hostname;
  const turn = panelQueue.then(
    () =>
      new Promise<Electron.Cookie[]>((resolve, reject) => {
        const owner = win;
        // Minimised or in the tray: don't pull Lumina up over what you're doing.
        if (!owner || owner.isDestroyed() || !owner.isVisible() || owner.isMinimized()) return reject(new Error('it wants a click, and Lumina is in the background'));
        const view = new WebContentsView({ webPreferences: { session: cfSession(), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
        view.setBackgroundColor('#111111');
        view.setVisible(false);
        owner.contentView.addChildView(view);
        cfOpen++;
        let finished = false;
        let loads = 0;
        const finish = (err: Error | null, cookies?: Electron.Cookie[]) => {
          if (finished) return;
          finished = true;
          stop();
          clearTimeout(giveUp);
          cfOpen--;
          panel?.close();
          if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
          if (!view.webContents.isDestroyed()) view.webContents.close();
          if (err) reject(err);
          else resolve(cookies!);
        };
        const panel = showInApp(host, {
          place: (r) => {
            if (finished) return;
            if (r) view.setBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
            view.setVisible(!!r);
          },
          cancel: () => finish(new Error('the check was canceled')),
        });
        const stop = watchCheck(view.webContents, url, finish);
        // A pass that arrives at the last moment still gets time to finish.
        let giveUp = setTimeout(async () => {
          if (await hasClearance(url)) giveUp = setTimeout(() => finish(new Error('the check took too long')), 30_000);
          else finish(new Error('the check took too long'));
        }, 3 * 60_000);
        // Some sites don't accept Lumina's browser and start the check over each time: say so instead of looping.
        view.webContents.on('did-navigate', () => {
          if (++loads > 6) finish(new Error(`${host} keeps starting its check over and doesn't accept Lumina's browser. Another source is the way round it`));
        });
        openCheck(view.webContents, url, userAgent, finish);
      }),
  );
  panelQueue = turn.catch(() => {});
  return turn;
}

async function runCfSelfTest(urls: string[]) {
  // Stands in for the main window: without one, closing a check window would quit the app (window-all-closed).
  win = new BrowserWindow({ show: false });
  if (process.env.LUMINA_CF_PROBE) {
    if (process.env.LUMINA_CF_IMPORT) {
      const imp = JSON.parse(await fsp.readFile(process.env.LUMINA_CF_IMPORT, 'utf8'));
      for (const c of imp.cookies) await cfSession().cookies.set({ url: `https://${String(c.domain).replace(/^\./, '')}/`, name: c.name, value: c.value, domain: c.domain, path: c.path, secure: true, httpOnly: c.httpOnly, expirationDate: c.expires, sameSite: 'no_restriction' });
      process.env.LUMINA_CF_PROBE = imp.ua;
      console.log('[cf-probe] imported pass from Edge');
    }
    for (const url of urls) {
      await shareClearance(url);
      const have = await cfSession().cookies.get({ url, name: 'cf_clearance' });
      const all = await cfSession().cookies.get({});
      console.log(`[cf-probe] ${url} saved pass: ${have.length ? 'yes' : 'no'} (cookies in store: ${all.length}, cf_clearance hosts: ${all.filter((c) => c.name === 'cf_clearance').map((c) => c.domain).join(' ')})`);
      for (const c of all.filter((c) => c.name === 'cf_clearance' && /nhentai/.test(c.domain ?? ''))) console.log('[cf-probe] cookie', JSON.stringify({ ...c, value: c.value.length + ' chars' }));
      for (const ua of [BROWSER_UA, ...String(process.env.LUMINA_CF_PROBE).split('|').filter((x) => x.length > 5)]) {
        const r = await cfSession().fetch(url, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(15000) }).catch((e) => e as Error);
        console.log(`[cf-probe]   ${r instanceof Error ? r.message : r.status + (isCfChallenge(r) ? ' CHALLENGE' : ' ok')}  ua=${ua.slice(0, 110)}`);
      }
    }
    return void app.quit();
  }
  for (const url of urls.map((u) => u.trim()).filter(Boolean)) {
    const t0 = Date.now();
    try {
      const plain = await mediaFetch(url);
      const plainCf = isCfChallenge(plain);
      void plain.body?.cancel().catch(() => {});
      const r = await cfFetch(url);
      const text = await r.text();
      const title = /<title[^>]*>([^<]*)/i.exec(text)?.[1]?.trim() ?? '';
      const cookies = await cfSession().cookies.get({ url });
      console.log(
        `[cf-test] ${url}\n  first try: ${plain.status}${plainCf ? ' (challenge)' : ''}\n  final: ${r.status} challenge=${isCfChallenge(r)} title="${title.slice(0, 80)}" bytes=${text.length} cf_clearance=${cookies.some((c) => c.name === 'cf_clearance')} ${Date.now() - t0}ms`,
      );
    } catch (e) {
      console.log(`[cf-test] ${url}\n  FAILED: ${(e as Error).message} ${Date.now() - t0}ms`);
    }
  }
  // The same URLs from a JS extension (Node's fetch, non-browser User-Agent) through the extension host.
  const file = path.join(app.getPath('temp'), 'lumina-cf-test-ext.js');
  await fsp.writeFile(
    file,
    `module.exports.search = async (q) => { let r; try { r = await fetch(q, { headers: { 'User-Agent': 'okhttp/4.12.0' } }); } catch (e) { throw new Error(e.message + ' / ' + (e.cause && (e.cause.code || e.cause.message))); } const t = await r.text();
       return { status: r.status, title: ((/<title[^>]*>([^<]*)/i.exec(t) || [])[1] || '').trim().slice(0, 80), bytes: t.length }; };`,
  );
  for (const url of urls.map((u) => u.trim()).filter(Boolean)) {
    const t0 = Date.now();
    const reqId = ++seq;
    const res = await new Promise<unknown>((resolve, reject) => {
      pending.set(reqId, { resolve, reject });
      getHost().postMessage({ reqId, file, method: 'search', args: [url, 1, {}], ctx: {} });
    }).catch((e) => ({ error: (e as Error).message }));
    console.log(`[cf-test ext] ${url} -> ${JSON.stringify(res)} ${Date.now() - t0}ms`);
  }
  app.quit();
}

async function fetchToFile(url: string, dest: string) {
  if (url.startsWith('file:')) {
    await fsp.copyFile(fileURLToPath(url), dest);
    return;
  }
  const tmp = `${dest}.part`;
  // In memory first: two mirrors may answer at once. Extension files are a few MB at most.
  await fsp.writeFile(tmp, await readBytes(url));
  await retryFs(() => fsp.rename(tmp, dest));
}

const LOCK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'ENOTEMPTY']);
/** Windows keeps a file locked while antivirus scans it or another process still has it open: wait it out. */
async function retryFs<T>(op: () => Promise<T>, tries = 8): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await op();
    } catch (e: any) {
      if (!LOCK_CODES.has(e?.code) || i >= tries - 1) throw e;
      await sleep(Math.min(150 * 2 ** i, 1500));
    }
  }
}

/** Stops the extension bridge (it restarts on the next call), so it lets go of every APK and jar. */
async function stopBridge() {
  quickMaker?.kill(); // it holds the same files
  const p = bridge;
  if (!p) return;
  bridge = null;
  bridgeReady = null;
  await new Promise<void>((res) => {
    const t = setTimeout(res, 4000);
    p.once('exit', () => (clearTimeout(t), res()));
    p.kill();
  });
  await sleep(200);
}

/** A rename that gets past Windows file locks: retries, then restarts the bridge (which may hold the file). */
async function renameLocked(from: string, to: string) {
  try {
    await retryFs(() => fsp.rename(from, to), 5);
  } catch (e: any) {
    if (!LOCK_CODES.has(e?.code)) throw e;
    await stopBridge();
    await retryFs(() => fsp.rename(from, to), 8);
  }
}
const rmLocked = (p: string) => retryFs(() => fsp.rm(p, { force: true }), 6);

/** Deletes an APK extension's converted jars (all cache versions) and, with `apk`, the APK itself. */
async function removeApkFiles(id: string, apk: boolean, keep?: string) {
  const names = await fsp.readdir(apkDir()).catch(() => [] as string[]);
  for (const n of names) {
    if (keep && n === path.basename(keep)) continue;
    const ours = n.startsWith(`${id}.`) && (n.endsWith('.jar') || n.endsWith('.tmp') || n.endsWith('.download'));
    const old = n.startsWith(`${id}.`) && n.endsWith('.old');
    if (ours || (apk && (n === `${id}.apk` || old)) || n === `${id}.new.apk`) await rmLocked(path.join(apkDir(), n)).catch(() => {});
  }
}

/**
 * Downloads (or copies) an APK and installs it as `<id>.apk`. The bridge loads it once to check it's
 * an Aniyomi extension and to convert it; if that fails, the previous version (if any) is put back.
 * Returns the bridge's info ({ pkg, version, sources }).
 */
async function installApk(id: string, source: string, sha256?: string): Promise<any> {
  await fsp.mkdir(apkDir(), { recursive: true });
  const dest = apkFile(id);
  const dl = path.join(apkDir(), `${id}.download`); // not .apk, so the bridge never caches it
  // A fresh name each time: an earlier .old may still be locked.
  const old = path.join(apkDir(), `${id}.${Date.now()}.old`);
  await fetchToFile(source, dl);
  if (sha256) {
    const got = crypto.createHash('sha256').update(await fsp.readFile(dl)).digest('hex');
    if (got !== sha256.toLowerCase()) {
      await fsp.rm(dl, { force: true });
      throw new Error('the download does not match the checksum in the repository');
    }
  }
  // Release the old copy (the bridge keeps its jar open on Windows) before replacing files.
  await bridgeCall({ op: 'unload', apk: dest }).catch(() => {});
  let hadOld = false;
  try {
    if (fs.existsSync(dest)) {
      await renameLocked(dest, old);
      hadOld = true;
    }
    // Old converted jars go (the new APK is converted fresh); the download we're about to use stays.
    await removeApkFiles(id, false, dl).catch(() => {});
    await renameLocked(dl, dest);
    const info: any = await bridgeCall({ op: 'info', apk: dest }, 180_000);
    // Built for a newer extension API (missingApi in ApiCheck.kt): it would break the working version it replaces.
    if (hadOld && info?.missing?.length) throw new Error(`this version needs a newer Lumina, so the one you have was kept (${String(info.missing[0]).split('.').pop()})`);
    await rmLocked(old).catch(() => {}); // still locked: swept on the next start
    return info;
  } catch (e: any) {
    await bridgeCall({ op: 'unload', apk: dest }).catch(() => {});
    // If the old copy couldn't be moved aside, dest is still the working old copy: keep it.
    if (hadOld || !fs.existsSync(dl)) await rmLocked(dest).catch(() => {});
    await removeApkFiles(id, false).catch(() => {});
    await rmLocked(dl).catch(() => {});
    if (hadOld) await renameLocked(old, dest).catch(() => {});
    if (LOCK_CODES.has(e?.code)) {
      throw new Error(
        "Windows is keeping the extension's file open (often an antivirus scan). Lumina kept the version you had: try again in a few seconds.",
      );
    }
    throw e;
  }
}

async function callApkExtension(meta: ExtMeta, method: string, args: unknown[], audio = '', first = false): Promise<unknown> {
  const methods = meta.type === 'manga' ? MANGA_APK_METHODS : APK_METHODS;
  if (method === '__methods') return Promise.resolve(methods);
  if (method === '__settings') return Promise.resolve([]);
  if (method === '__connect') return bridgeCall({ op: 'connect', apk: apkFile(meta.id), lang: meta.lang }, 15_000);
  if (!methods.includes(method)) return Promise.reject(new Error(`${meta.apk} extensions don't implement ${method}()`));
  // The bridge waits for the servers of the audio you chose instead of stopping at the first ones to answer.
  // `first`: just the first good one of a getStreams that is running already.
  const full = method === 'getStreams' ? [args?.[0], audio, first ? 'first' : ''] : (args ?? []);
  const out = await bridgeCall({ op: 'call', apk: apkFile(meta.id), lang: meta.lang, method, args: full });
  if (method === 'getPages') imgPort = imgAddress.exec(String((out as any)?.[0]?.url ?? ''))?.[1] ?? imgPort;
  return out;
}

/**
 * One extension caught in an endless loop holds up all the others, for as long as the host lives. A host that doesn't
 * even answer this is ended. The call that had waited longest is given up; the rest are asked again on a new host.
 */
function restartIfStuck(oldest: number, giveUp: () => void) {
  const h = host;
  if (!h) return;
  const pingId = ++seq;
  const t = setTimeout(() => {
    pending.delete(pingId);
    if (host !== h) return; // another call saw it first
    console.error('[ext] the extension host is stuck: started again');
    if (pending.has(oldest)) giveUp();
    host = null;
    lastSeqOf.set(h, seq);
    h.kill();
  }, 10_000);
  const fine = () => clearTimeout(t);
  pending.set(pingId, { resolve: fine, reject: fine });
  h.postMessage({ reqId: pingId, ping: true });
}

function callExtension(id: string, method: string, args: unknown[], ctx: Record<string, unknown>) {
  const meta = store.installed?.[id];
  if (!meta) return Promise.reject(new Error(`Extension "${id}" is not installed`));
  if (meta.apk) return callApkExtension(meta, method, args, String(ctx?.audio ?? ''), !!ctx?.first);
  const file = path.join(extDir(), `${id}.js`);
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    // The deadline waits while a Cloudflare check window is open: the user may be solving it.
    let timer: NodeJS.Timeout;
    const giveUp = () => {
      done();
      if (pending.delete(reqId)) reject(new Error(`${meta.name} took too long to respond`));
    };
    const arm = (ms: number) =>
      (timer = setTimeout(() => {
        if (cfOpen > 0) return arm(5000);
        giveUp();
      }, ms));
    arm(45_000);
    const look = setInterval(() => restartIfStuck(reqId, giveUp), 8000);
    const done = () => (clearTimeout(timer), clearInterval(look));
    const send = () => getHost().postMessage({ reqId, file, method, args, ctx: { ...ctx, settings: store.extSettings?.[id] ?? {} } });
    let tries = 0;
    pending.set(reqId, {
      resolve: (v) => (done(), resolve(v)),
      reject: (e) => (done(), reject(e)),
      again: () => ++tries <= 2 && (send(), true),
    });
    send();
  });
}

// ───────────────────────── Stream proxy (adds headers, fixes CORS) ─────────────────────────
/**
 * net.fetch with extension headers. Referer only survives with an explicit unsafe-url policy. An Origin
 * header would turn the request into a CORS request that fails unless the server allows it (extensions'
 * own local playlist servers don't), so it travels as X-Lumina-Origin and is put back just before sending.
 */
/**
 * Connections apart from the usual ones. When one hangs while it is being made, Chromium gives the next request for that
 * site the same hanging one: asking again only helps from somewhere else. Nothing of these is kept on disk.
 */
const LANES = 4;
const lanes: Electron.Session[] = [];
function laneSession(n: number): Electron.Session {
  if (!n) return cfSession();
  if (!lanes[n]) {
    lanes[n] = session.fromPartition(`lumina-lane-${n}`);
    lanes[n].setUserAgent(BROWSER_UA);
    lanes[n].webRequest.onBeforeSendHeaders(sendOrigin);
  }
  return lanes[n];
}
/** Extension Origin headers, sent under another name by mediaFetch (see there). */
function sendOrigin(details: Electron.OnBeforeSendHeadersListenerDetails, cb: (r: Electron.BeforeSendResponse) => void) {
  const h = details.requestHeaders;
  const key = Object.keys(h).find((k) => k.toLowerCase() === ORIGIN_HEADER.toLowerCase());
  if (key) {
    h['Origin'] = h[key];
    delete h[key];
  }
  cb({ requestHeaders: h });
}
type FetchInit = RequestInit & { bypassCustomProtocolHandlers?: boolean; lateMs?: number; lane?: number };
function mediaFetch(url: string, headers: Record<string, string> = {}, { lateMs, lane = 0, ...init }: FetchInit = {}) {
  const h: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === 'cookie' || !browserSets(k)) h[k.toLowerCase() === 'origin' ? ORIGIN_HEADER : k] = v;
  if (!Object.keys(h).some((k) => k.toLowerCase() === 'user-agent')) h['User-Agent'] = BROWSER_UA;
  // A site with a Cloudflare pass gets the browser identity the pass was earned with (downloads too).
  try {
    if (cfOrigins.has(new URL(url).origin)) {
      for (const k of Object.keys(h)) if (k.toLowerCase() === 'user-agent') delete h[k];
      h['User-Agent'] = uaFor(url);
    }
  } catch {
    /* not a URL: fetch reports it */
  }
  // The Cloudflare session holds the clearance cookies from passed checks (and the sites' own cookies).
  if (!lateMs) return cfSession().fetch(url, { credentials: 'include', ...init, headers: h, referrerPolicy: 'unsafe-url' });
  // No answer after `lateMs`: that connection is dead, whoever asked tries again.
  const ctl = new AbortController();
  const late = setTimeout(() => ctl.abort(new Error('ERR_TIMED_OUT')), lateMs);
  return laneSession(lane)
    .fetch(url, { credentials: 'include', ...init, signal: init.signal ? AbortSignal.any([init.signal, ctl.signal]) : ctl.signal, headers: h, referrerPolicy: 'unsafe-url' })
    .catch((e) => {
      throw ctl.signal.aborted ? new Error('ERR_TIMED_OUT') : e;
    })
    .finally(() => clearTimeout(late));
}
const ORIGIN_HEADER = 'X-Lumina-Origin';

const headerSets = new Map<string, Record<string, string>>([['0', {}]]);

function proxyUrl(target: string, key: string) {
  return `lumina-media://proxy/?k=${key}&u=${encodeURIComponent(target)}`;
}

function passHeaders(from: Headers): Headers {
  const h = new Headers();
  for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified']) {
    const v = from.get(k);
    if (v) h.set(k, v);
  }
  h.set('access-control-allow-origin', '*');
  h.set('access-control-expose-headers', '*');
  return h;
}

// Covers and manga pages (see pictures.ts).
/** MB for covers, unless Settings → Storage says otherwise. */
const COVER_SPACE = 150;
let picStore: ReturnType<typeof pictures> | null = null;
const pics = () =>
  (picStore ??= pictures(
    path.join(userDir(), 'covers'),
    () => Math.max(20, Number(store.settings?.coverSpace) || COVER_SPACE) * 1024 * 1024,
    (url, headers, signal) => (imgAddress.test(url) ? nowImage(url, signal) : Promise.resolve(url)).then((now) => fetchRetry(now, headers, signal, 2)),
    async (url, headers, signal, second) => {
      // The second request for a picture that keeps you waiting: over connections of its own, the first one's may be dead.
      if (second && !Object.keys(headers).length && !/mangadex/.test(url)) {
        const r = await laneSession(1).fetch(url, { signal, credentials: 'omit', headers: { 'User-Agent': BROWSER_UA }, bypassCustomProtocolHandlers: true }).catch(() => null);
        if (r?.ok) return r;
        void r?.body?.cancel().catch(() => {});
      }
      // MangaDex turns browsers away from its covers; an app that says who it is gets them.
      const own = /^https:\/\/uploads\.mangadex\.org\/covers\//.test(url) ? { 'User-Agent': `Lumina/${app.getVersion()}` } : headers;
      const get = (h: Record<string, string>) => mediaFetch(url, h, { signal, bypassCustomProtocolHandlers: true });
      const r = await get(own);
      // Refused without the site's own page as referrer (hot-link protection): asked again with it.
      const fine = r.ok && !/text\/html/i.test(r.headers.get('content-type') ?? '');
      if (fine || Object.keys(own).some((k) => k.toLowerCase() === 'referer')) return r;
      void r.body?.cancel().catch(() => {});
      return get({ ...own, Referer: new URL(url).origin + '/' });
    },
  ));
function imageHeaders(type: string, length: number) {
  const h = new Headers({ 'content-type': type, 'content-length': String(length), 'cache-control': 'max-age=3600' });
  h.set('access-control-allow-origin', '*');
  h.set('access-control-expose-headers', '*');
  return h;
}

// ── HLS read-ahead ──
// hls.js downloads one piece at a time. While one is on its way or being watched, the proxy gets the next few ready.
// The piece the player waits for has the connection to itself: fetching the next three beside it (as it was until
// 1.0.6) left it a quarter of the line, so an episode took 16 s to start that needed 3. The next ones queue behind
// it, one at a time. More at once only for a host that is slower per connection than the line (see `lanesFor`).
const READ_AHEAD = 3;
const SEG_CACHE_MAX = 192 * 1024 * 1024;
const SEG_TTL = 3 * 60_000;
/** Nothing at all arriving for this long: the connection hangs. One that still sends is never cut off. */
const SEG_SILENT_MS = 12_000;
type SegHead = { status: number; type: string; length: number };
interface SegEntry {
  ck: string;
  ctl: AbortController;
  at: number;
  /** How long it took, once it's here. */
  took: number;
  size: number;
  chunks: Uint8Array[];
  state: 'loading' | 'done' | 'failed';
  /** The host's answer when it refused this piece for good (403, 404…). */
  refused: number;
  /** Null when the host refused it, or couldn't be reached. */
  head: Promise<SegHead | null>;
  wake: Set<() => void>;
  /** Requests of the player reading it right now. */
  readers: number;
  /** All video bytes received when this one began, to tell how much the whole line carried meanwhile. */
  bytesBefore: number;
  /** The most pieces that were on their way at the same time as this one. */
  company: number;
}
/** `secs`: how long a piece of this playlist plays. */
type SegPlace = { list: string[]; i: number; audio: boolean; secs: number };
/** Cache key → its position in the media playlist it came from. */
const segOrder = new Map<string, SegPlace>();
const segCache = new Map<string, SegEntry>();
let segBytes = 0;
/** Where the player is in each playlist. */
const segAt = new WeakMap<string[], { i: number; run: number; asked: number }>();
/** Playlists that only hold sound: played next to the video, not instead of it. */
const audioLists = new Set<string>();

/**
 * Segments fetched ahead of a jump the player expects (the end of the intro, a spot you hover on the seek bar):
 * kept out of the read-ahead's clean-up until used or old, so the jump starts on video that's already here.
 */
const pinned = new Set<string>();
const PIN_MAX = 4;
function warmSeg(ck: string) {
  if (!segOrder.has(ck)) return;
  pinned.delete(ck);
  pinned.add(ck);
  while (pinned.size > PIN_MAX) {
    const old = pinned.values().next().value!;
    pinned.delete(old);
    dropSeg(old);
  }
  if (!segCache.has(ck)) startSeg(ck);
}
function dropSeg(ck: string) {
  pinned.delete(ck);
  const e = segCache.get(ck);
  if (!e) return;
  segCache.delete(ck);
  segBytes -= e.size;
  if (e.state === 'loading') e.ctl.abort();
}
/** The player was closed or went to another video: nothing more is needed, and it would slow down the next one. */
function dropAllSegs() {
  for (const ck of [...segCache.keys()]) dropSeg(ck);
}

function trimSegCache() {
  const now = Date.now();
  for (const [k, e] of segCache) {
    if (segBytes <= SEG_CACHE_MAX && now - e.at < SEG_TTL) break;
    if (!e.readers) dropSeg(k);
  }
}

/** Remembers the segment order of a media playlist (not byte-range playlists, where segments share a file). */
function noteSegments(text: string, base: string, key: string, asked = base) {
  if (/#EXT-X-STREAM-INF/.test(text)) {
    for (const m of text.matchAll(/#EXT-X-MEDIA:[^\n]*TYPE=AUDIO[^\n]*/g)) {
      const uri = /URI="([^"]+)"/.exec(m[0])?.[1];
      if (uri && URL.canParse(uri, base)) audioLists.add(new URL(uri, base).href);
    }
    while (audioLists.size > 400) audioLists.delete(audioLists.values().next().value!);
    return;
  }
  if (/#EXT-X-BYTERANGE/.test(text)) return;
  const list: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    if (URL.canParse(t, base)) list.push(`${key} ${new URL(t, base).href}`);
  }
  if (list.length < 2 || list.length > 20000) return;
  const audio = audioLists.has(base) || audioLists.has(asked);
  const times = [...text.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]) || 0);
  const secs = times.reduce((a, b) => a + b, 0) / Math.max(1, times.length) || 6;
  list.forEach((ck, i) => segOrder.set(ck, { list, i, audio, secs }));
  // Bound the index across many episodes.
  if (segOrder.size > 60000) for (const k of [...segOrder.keys()].slice(0, segOrder.size - 60000)) segOrder.delete(k);
}

// How many pieces at once help, per host: `solo` is what one connection carries, `multi` what several do together.
interface HostSpeed {
  solo: number;
  /** Seconds the last piece took on its own. */
  took: number;
  multi: number;
  samples: number;
  lanes: number;
  /** Not tried again before this: several at once didn't help. */
  wait: number;
}
const hostSpeeds = new Map<string, HostSpeed>();
const speedOf = (ck: string) => {
  const host = new URL(ck.slice(ck.indexOf(' ') + 1)).host;
  let h = hostSpeeds.get(host);
  if (!h) hostSpeeds.set(host, (h = { solo: 0, took: 0, multi: 0, samples: 0, lanes: 1, wait: 0 }));
  return h;
};
const loadingSegs = new Set<SegEntry>();
let videoBytes = 0;
/** The most this connection carried lately, whatever the host (bytes per second). */
let lineRate = 0;
function noteSpeed(e: SegEntry) {
  const secs = e.took / 1000;
  if (secs < 0.05 || e.size < 100_000) return;
  const rate = (videoBytes - e.bytesBefore) / secs;
  lineRate = Math.max(lineRate * 0.97, rate);
  const h = speedOf(e.ck);
  const mix = (old: number) => (old ? old * 0.6 + rate * 0.4 : rate);
  if (e.company < 2) (h.solo = mix(h.solo)), (h.took = secs);
  else (h.multi = mix(h.multi)), h.samples++;
}
/** Pieces at the same time for this host. `run`: how many the player has had in a row since it started or jumped. */
function lanesFor(ck: string, run: number): number {
  const h = speedOf(ck);
  const now = Date.now();
  const pace = h.took / (segOrder.get(ck)?.secs ?? 6);
  // The first pieces after a start or a jump are waited for: alone.
  if (run < 1 || (run < 2 && pace <= 1)) return 1;
  if (h.lanes > 1) {
    if (h.samples < 3) return h.lanes;
    h.lanes = h.multi > h.solo * 1.3 ? 3 : 1;
    if (h.lanes === 1) h.wait = now + 180_000;
    h.samples = 0;
    return h.lanes;
  }
  // Trying two at once makes the next piece later. So only with enough in hand for that, when it can't get worse
  // (pieces take longer than they play), or for a host known to be far slower than the line.
  if (h.solo && now > h.wait && (h.solo < lineRate * 0.45 || pace > 1 || run >= (pace < 0.6 ? 4 : 10))) {
    h.lanes = h.solo < lineRate * 0.45 ? 3 : 2;
    h.multi = h.samples = 0;
  }
  return h.lanes;
}

/** The player asks for this piece: the window moves here, and what it left behind is dropped. */
function segAsked(ck: string) {
  const pos = segOrder.get(ck);
  if (!pos) return;
  const was = segAt.get(pos.list);
  segAt.set(pos.list, { i: pos.i, run: !was ? 0 : pos.i === was.i ? was.run : pos.i === was.i + 1 ? was.run + 1 : 0, asked: Date.now() });
  const want = new Set(pos.list.slice(pos.i, pos.i + 1 + READ_AHEAD));
  // A jump: read-ahead of this playlist outside the new window is wasted bandwidth. So is read-ahead of another
  // quality of the same video once the player switched away from it (on a slow connection it would compete
  // with the quality actually playing, and stall it).
  const hk = ck.slice(0, ck.indexOf(' ') + 1);
  for (const [k, e] of segCache) {
    const o = segOrder.get(k);
    if (!o || e.readers || pinned.has(k)) continue;
    if (o.list === pos.list ? !want.has(k) : o.audio === pos.audio && k.startsWith(hk)) dropSeg(k);
  }
}
/** Starts the next pieces of a playlist, as many at once as help. */
function pumpSegs(list: string[]) {
  const at = segAt.get(list);
  if (!at || Date.now() - at.asked > 90_000) return;
  const lanes = lanesFor(list[at.i], at.run);
  let busy = 0;
  for (const e of loadingSegs) if (segOrder.get(e.ck)?.list === list) busy++;
  for (const next of list.slice(at.i + 1, at.i + 1 + READ_AHEAD)) {
    if (busy >= lanes) return;
    if (segCache.has(next)) continue;
    startSeg(next);
    busy++;
  }
}
/** Starts fetching one piece. It can be read while it comes in (`segBody`). */
function startSeg(ck: string): SegEntry {
  const sp = ck.indexOf(' ');
  const ctl = new AbortController();
  const e: SegEntry = { ck, ctl, at: Date.now(), took: 0, size: 0, chunks: [], state: 'loading', refused: 0, head: Promise.resolve(null), wake: new Set(), readers: 0, bytesBefore: videoBytes, company: 1 };
  let silent = setTimeout(() => ctl.abort(), SEG_SILENT_MS);
  loadingSegs.add(e);
  for (const x of loadingSegs) x.company = Math.max(x.company, loadingSegs.size);
  const end = (state: 'done' | 'failed') => {
    if (e.state !== 'loading') return;
    clearTimeout(silent);
    e.state = state;
    e.took = Date.now() - e.at;
    loadingSegs.delete(e);
    if (state === 'done') noteSpeed(e);
    else if (segCache.get(ck) === e) dropSeg(ck);
    for (const w of e.wake) w();
    const list = segOrder.get(ck)?.list;
    if (state === 'done' && list) pumpSegs(list);
  };
  e.head = fetchSoon(ck.slice(sp + 1), { ...(headerSets.get(ck.slice(0, sp)) ?? {}) }, ctl.signal)
    .then((r) => {
      if (!r.ok || !r.body) {
        void r.body?.cancel().catch(() => {});
        if ([401, 403, 404, 410].includes(r.status) && !isCfChallenge(r)) e.refused = r.status;
        end('failed');
        return null;
      }
      const reader = r.body.getReader();
      void (async () => {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) return end('done');
          clearTimeout(silent);
          silent = setTimeout(() => ctl.abort(), SEG_SILENT_MS);
          e.chunks.push(value);
          e.size += value.length;
          videoBytes += value.length;
          if (segCache.get(ck) === e) {
            segBytes += value.length;
            trimSegCache();
          }
          for (const w of e.wake) w();
        }
      })().catch(() => end('failed'));
      // Packed on the way: the length is the packed one, and what arrives here is not.
      const length = r.headers.get('content-encoding') ? 0 : Number(r.headers.get('content-length') || 0);
      return { status: r.status, type: r.headers.get('content-type') || 'video/mp2t', length };
    })
    .catch(() => (end('failed'), null));
  segCache.set(ck, e);
  return e;
}
/** What has arrived of a piece, then the rest as it comes. */
function segBody(e: SegEntry): { body: ReadableStream<Uint8Array>; stop: () => void } {
  let i = 0;
  e.readers++;
  let open = true;
  const close = (whole: boolean) => {
    if (!open) return;
    open = false;
    e.readers--;
    if (e.readers || segCache.get(e.ck) !== e) return;
    // Handed over: the player has it now. One it stopped reading may be asked for again in a moment.
    if (whole) dropSeg(e.ck);
    else setTimeout(() => !e.readers && segCache.get(e.ck) === e && dropSeg(e.ck), 1500);
  };
  const stop = () => {
    close(false);
    for (const w of e.wake) w();
  };
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        while (i >= e.chunks.length && e.state === 'loading' && open) await new Promise<void>((r) => {
          const w = () => (e.wake.delete(w), r());
          e.wake.add(w);
        });
        if (!open) return;
        if (i < e.chunks.length) return c.enqueue(e.chunks[i++]);
        close(e.state === 'done');
        if (e.state === 'done') c.close();
        else c.error(new Error('the connection was lost'));
      },
      cancel: stop,
    },
    { highWaterMark: 4 },
  );
  return { body, stop };
}

/**
 * mediaFetch that retries network errors and temporary host errors (408/425/429/5xx) a few times with a
 * short backoff, so one hiccup on a segment host doesn't stall playback. Gives up at once when aborted.
 */
async function fetchRetry(url: string, headers: Record<string, string>, signal?: AbortSignal, tries = 3, lane = 0): Promise<Response> {
  let last: unknown;
  for (let a = 0; a < tries; a++) {
    if (signal?.aborted) throw new Error('aborted');
    try {
      const r = await cfFetch(url, headers, { signal, bypassCustomProtocolHandlers: true, lateMs: [4000, 8000, 20_000][a], lane });
      // Refused there: perhaps for want of the site's cookies, which the usual connections have.
      if (lane && !r.ok && r.status !== 416) {
        void r.body?.cancel().catch(() => {});
        lane = 0;
        tries = Math.max(tries, a + 2);
        continue;
      }
      if (![408, 425, 429, 500, 502, 503, 504].includes(r.status) || isCfChallenge(r) || a === tries - 1) return r;
      last = new Error(`HTTP ${r.status}`);
      void r.body?.cancel().catch(() => {});
    } catch (e) {
      if (signal?.aborted) throw e;
      last = e;
      if (/ERR_TIMED_OUT/.test(String(e))) lane = (lane + 1) % LANES;
      // The line broke for a moment, the site didn't say no: a few more tries.
      if (/ERR_(CONNECTION_(RESET|CLOSED|ABORTED|TIMED_OUT|FAILED)|TIMED_OUT|EMPTY_RESPONSE|NETWORK|INTERNET|TUNNEL|HTTP2|QUIC|SOCKET)/.test(String(e))) tries = Math.max(tries, 7);
    }
    await sleep([300, 700, 1200][a] ?? 1500);
  }
  throw last;
}

/** No answer after this long: the same thing is asked over another connection next to it, and the first answer counts. */
const BESIDE_MS = [1500, 3500, 6000, 9000];
function fetchSoon(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  return new Promise((res, rej) => {
    const ctls: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    let open = 0;
    let over = false;
    const go = () => {
      const ctl = new AbortController();
      ctls.push(ctl);
      open++;
      fetchRetry(url, headers, AbortSignal.any([signal, ctl.signal]), 3, (ctls.length - 1) % LANES).then(
        (r) => {
          if (over) return void r.body?.cancel().catch(() => {});
          over = true;
          timers.forEach(clearTimeout);
          for (const c of ctls) if (c !== ctl) c.abort();
          res(r);
        },
        (e) => {
          if (--open || over) return;
          over = true;
          timers.forEach(clearTimeout);
          rej(e);
        },
      );
    };
    go();
    for (const ms of BESIDE_MS) timers.push(setTimeout(() => !over && !signal.aborted && go(), ms));
  });
}

/**
 * Passes an upstream body through, pulling only as fast as the reader does. When the reader cancels, or
 * stops reading for a while (a video element that moved on without cancelling), the upstream fetch is
 * aborted so its connection is freed.
 */
const IDLE_ABORT_MS = 20_000;
/**
 * A video that is one plain file: when the line breaks (or nothing arrives for a while) the rest is asked for from where
 * it stopped, and the player never notices. Only where the server can say it is the same file.
 */
const FILE_SILENT_MS = 5000;
/** Where a video's link led to, for its next pieces: the player jumps around in a file, and each jump asked both sites. */
const movedTo = new Map<string, { url: string; at: number }>();
async function fetchVideo(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<Response> {
  const known = movedTo.get(url);
  if (headers.Range && known && Date.now() - known.at < 5 * 60_000) {
    const r = await fetchSoon(known.url, headers, signal).catch(() => null);
    if (r?.status === 206) return r;
    void r?.body?.cancel().catch(() => {});
    movedTo.delete(url);
    if (signal.aborted) throw new Error('aborted');
  }
  const r = await fetchSoon(url, headers, signal);
  if (r.status === 206 && r.url && r.url !== url) {
    movedTo.set(url, { url: r.url, at: Date.now() });
    if (movedTo.size > 50) movedTo.delete(movedTo.keys().next().value!);
  }
  return r;
}
function carryOn(r: Response, url: string, headers: Record<string, string>, signal: AbortSignal): ReadableStream<Uint8Array> {
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range') ?? '');
  const length = Number(r.headers.get('content-length')) || 0;
  const total = range ? Number(range[3]) : length;
  let at = range ? Number(range[1]) : 0;
  const end = range ? Number(range[2]) : length - 1;
  if (!total || end < at || r.headers.get('content-encoding') || (r.status !== 206 && !(r.status === 200 && /bytes/i.test(r.headers.get('accept-ranges') ?? '')))) return r.body!;
  const tag = r.headers.get('etag');
  let reader = r.body!.getReader();
  let broke = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        for (;;) {
          let t: ReturnType<typeof setTimeout> | undefined;
          const got = await Promise.race([reader.read(), new Promise<null>((res) => (t = setTimeout(res, FILE_SILENT_MS, null)))]).catch(() => null);
          clearTimeout(t);
          if (got?.value?.length) {
            broke = 0;
            at += got.value.length;
            return c.enqueue(got.value);
          }
          if (at > end) return c.close();
          if (got && !got.done) continue;
          void reader.cancel().catch(() => {});
          if (signal.aborted || ++broke > 6) return c.error(new Error('The video stopped halfway'));
          await sleep(Math.min(2500, 250 * broke ** 2));
          if (signal.aborted) return c.error(new Error('aborted'));
          const more = await fetchVideo(url, { ...headers, Range: `bytes=${at}-${end}` }, signal).catch(() => null);
          if (!more) continue;
          const same = more.status === 206 && more.body && (more.headers.get('content-range') ?? '') === `bytes ${at}-${end}/${total}` && (!tag || !more.headers.get('etag') || more.headers.get('etag') === tag);
          if (!same) {
            void more.body?.cancel().catch(() => {});
            if (more.status >= 500 || more.status === 429) continue;
            return c.error(new Error('The video stopped halfway'));
          }
          reader = more.body!.getReader();
        }
      },
      cancel: () => reader.cancel().catch(() => {}),
    },
    { highWaterMark: 0 },
  );
}
function cancellable(body: ReadableStream<Uint8Array>, ctl: AbortController): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let idle: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(idle);
    ctl.abort();
    reader.cancel().catch(() => {});
  };
  return new ReadableStream<Uint8Array>(
    {
      async pull(c) {
        clearTimeout(idle);
        try {
          const { done, value } = await reader.read();
          if (done) return c.close();
          c.enqueue(value);
          idle = setTimeout(() => {
            stop();
            try {
              c.close();
            } catch {
              /* already closed */
            }
          }, IDLE_ABORT_MS);
        } catch (e) {
          clearTimeout(idle);
          c.error(e);
        }
      },
      cancel: stop,
    },
    { highWaterMark: 4 },
  );
}

/** Playlists fetched before play was pressed (`keep=1`, src/lib/warmVideo.ts), for the player that opens a moment later. */
const keptLists = new Map<string, { at: number; text: string }>();
const LIST_KEEP_MS = 3 * 60_000;
function keepList(ck: string, text: string) {
  // Only what doesn't change: a whole episode, or the list of its qualities.
  if (!/#EXT-X-ENDLIST|#EXT-X-STREAM-INF/.test(text)) return;
  keptLists.delete(ck);
  keptLists.set(ck, { at: Date.now(), text });
  if (keptLists.size > 16) keptLists.delete(keptLists.keys().next().value!);
}

async function handleMediaProtocol(req: Request): Promise<Response> {
  const u = new URL(req.url);
  if (u.host === 'proxy') {
    if (u.searchParams.get('stop') === '1') {
      dropAllSegs();
      return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
    }
    const target = u.searchParams.get('u') || '';
    const key = u.searchParams.get('k') || '0';
    if (!/^https?:\/\//.test(target)) return new Response('Bad target', { status: 400 });
    const headers: Record<string, string> = { ...(headerSets.get(key) ?? {}) };
    const range = req.headers.get('range');
    if (range) headers['Range'] = range;
    const ck = `${key} ${target}`;
    // A manga page or a cover: shared, kept, and shown while it arrives.
    const pic = u.searchParams.get('pic');
    // An APK extension's page: the port is another one after every start, the page is the same.
    if (pic === 'page' && imgAddress.test(target)) return pics().page(target.replace(imgAddress, 'img '), target, headers, req.signal);
    if (pic === 'page') return pics().page(ck, target, headers, req.signal);
    if (pic === 'cover') return pics().cover(ck, target, headers, req.signal);
    // The player expects a jump here soon: fetch this segment now, answer at once.
    if (u.searchParams.get('warm') === '1') {
      warmSeg(ck);
      return new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*' } });
    }
    const early = u.searchParams.get('keep') === '1';
    const list = early || range ? undefined : keptLists.get(ck);
    if (list && Date.now() - list.at < LIST_KEEP_MS) return new Response(list.text, { status: 200, headers: { 'content-type': 'application/vnd.apple.mpegurl', 'access-control-allow-origin': '*' } });
    // A piece of a known playlist: the read-ahead has it, is fetching it, or starts now.
    if (!range && segOrder.has(ck)) {
      segAsked(ck);
      const e = segCache.get(ck) ?? startSeg(ck);
      const { body, stop } = segBody(e);
      req.signal?.addEventListener('abort', stop, { once: true });
      const list = segOrder.get(ck)!.list;
      if (e.state === 'done') pumpSegs(list);
      const head = await e.head;
      if (head) {
        pumpSegs(list);
        const h = new Headers({ 'content-type': head.type });
        if (head.length) h.set('content-length', String(head.length));
        h.set('access-control-allow-origin', '*');
        h.set('access-control-expose-headers', '*');
        // How long this piece has been (or was) on its way: the player judges the connection by it.
        h.set('x-lumina-ms', String(e.state === 'done' ? e.took : Date.now() - e.at));
        return new Response(body, { status: head.status, headers: h });
      }
      stop();
      if (e.refused) return new Response(null, { status: e.refused, headers: { 'access-control-allow-origin': '*' } });
      // Anything else is asked once more below, so the player gets the host's own answer.
    }
    // The player's abort (seek, quality change, closing) must cancel the upstream download too, or each
    // abandoned request keeps a connection busy and the host soon has none left for new ones.
    const ctl = new AbortController();
    req.signal?.addEventListener('abort', () => ctl.abort(), { once: true });
    const r = await fetchVideo(target, headers, ctl.signal);
    const out = passHeaders(r.headers);
    const ct = r.headers.get('content-type') || '';
    let playlist = /mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(target);
    let body = r.body;
    // Some servers call a playlist plain text or a download ("720p.txt"): its first bytes say what it is.
    if (!playlist && !range && r.ok && body && (!ct || /^text\/(?!html)|octet-stream/i.test(ct))) {
      const [look, rest] = body.tee();
      const reader = look.getReader();
      const first = await reader.read().catch(() => null);
      void reader.cancel().catch(() => {});
      body = rest;
      playlist = Buffer.from(first?.value?.subarray(0, 16) ?? []).toString('utf8').trimStart().startsWith('#EXTM3U');
    }
    if (playlist) {
      const text = await new Response(body).text();
      noteSegments(text, r.url || target, key, target);
      out.set('content-type', 'application/vnd.apple.mpegurl');
      out.delete('content-length');
      const ours = rewritePlaylist(text, r.url || target, (abs) => proxyUrl(abs, key));
      if (early && r.ok) keepList(ck, ours);
      return new Response(ours, { status: r.status, headers: out });
    }
    // `body` is still the untouched one unless its first bytes were looked at.
    if (body && body === r.body && r.ok) body = carryOn(r, target, headers, ctl.signal) as typeof body;
    return new Response(body ? cancellable(body, ctl) : null, { status: r.status, headers: out });
  }
  if (u.host === 'dl') {
    const root = path.resolve(dlDir());
    const p = path.resolve(root, decodeURIComponent(u.pathname).replace(/^\/+/, ''));
    if (!p.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
    // A page inside a chapter book: <id>/chapter.cbz/p0001.jpg
    const inBook = /^(.*\.cbz)[\\/](.+)$/i.exec(p);
    if (inBook) {
      const body = await readZipEntry(inBook[1], inBook[2].replace(/\\/g, '/'));
      if (!body) return new Response('Not found', { status: 404 });
      return new Response(new Uint8Array(body), { status: 200, headers: imageHeaders(pageType(inBook[2]), body.length) });
    }
    // Video files are served with byte ranges: without them the player can't seek a downloaded episode (and
    // resuming one silently started again from 0:00).
    if (/\.(mp4|m4v|mkv|webm|mov|ts|m4s|aac|mp3)$/i.test(p)) return serveFileRange(p, req.headers.get('range'));
    const r = await net.fetch(pathToFileURL(p).href, { headers: req.headers });
    return new Response(r.body, { status: r.status, headers: passHeaders(r.headers) });
  }
  return new Response('Not found', { status: 404 });
}

const VIDEO_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
};
/** A local file, honouring a "Range: bytes=a-b" request (206 Partial Content), so media can seek. */
async function serveFileRange(file: string, range: string | null): Promise<Response> {
  let size: number;
  try {
    const st = await fsp.stat(file);
    if (!st.isFile()) return new Response('Not found', { status: 404 });
    size = st.size;
  } catch {
    return new Response('Not found', { status: 404 });
  }
  const type = VIDEO_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const base = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
  let start = 0;
  let end = size - 1;
  if (m && (m[1] || m[2])) {
    if (m[1]) {
      start = Number(m[1]);
      if (m[2]) end = Math.min(size - 1, Number(m[2]));
    } else {
      start = Math.max(0, size - Number(m[2])); // "bytes=-500": the last 500 bytes
    }
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, 'content-range': `bytes */${size}` } });
  }
  const stream = Readable.toWeb(fs.createReadStream(file, { start, end })) as unknown as ReadableStream;
  const headers: Record<string, string> = { ...base, 'content-length': String(end - start + 1) };
  if (m) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(stream, { status: m ? 206 : 200, headers });
}

// ───────────────────────── Downloads ─────────────────────────
const active = new Map<string, AbortController>();
const MAX_PARALLEL_DOWNLOADS = 2;
let running = 0;
const waiters: (() => void)[] = [];
/** Waits for one of the places. Paused while waiting: it leaves the line at once (rejects), taking no place. */
async function acquireSlot(signal?: AbortSignal) {
  while (running >= MAX_PARALLEL_DOWNLOADS) {
    await new Promise<void>((resolve, reject) => {
      const wake = () => {
        signal?.removeEventListener('abort', leave);
        resolve();
      };
      const leave = () => {
        const i = waiters.indexOf(wake);
        if (i >= 0) waiters.splice(i, 1);
        reject(new Error('canceled'));
      };
      if (signal?.aborted) return leave();
      waiters.push(wake);
      signal?.addEventListener('abort', leave, { once: true });
    });
  }
  running++;
}
function releaseSlot() {
  running--;
  waiters.shift()?.();
}
const lastSent = new Map<string, number>();

function downloads(): DownloadTask[] {
  if (!Array.isArray(store.downloads)) store.downloads = [];
  return store.downloads;
}

function pushTask(task: DownloadTask, force = false) {
  const now = Date.now();
  if (!force && now - (lastSent.get(task.id) ?? 0) < 250) return;
  lastSent.set(task.id, now);
  saveStore();
  win?.webContents.send('dl:update', task);
}

/** What a download's folder takes up, without unfinished files. */
async function sizeOnDisk(dir: string): Promise<number> {
  const files = (await fsp.readdir(dir).catch(() => [] as string[])).filter((f) => !f.endsWith('.part'));
  const sizes = await Promise.all(files.map((f) => fsp.stat(path.join(dir, f)).then((s) => s.size, () => 0)));
  return sizes.reduce((a, b) => a + b, 0);
}
/** Up to 0.9.10 the size of most episodes was recorded far too small: count them once more. */
async function fixOldSizes() {
  if (store.dlSizesFixed) return;
  for (const t of downloads().filter((x) => x.status === 'done')) {
    const real = await sizeOnDisk(path.join(dlDir(), t.id));
    if (real) t.bytes = real;
  }
  store.dlSizesFixed = true;
  saveStore();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A finished file from an earlier try (downloads write to .part first, so a file that exists is complete). */
function haveFile(p: string) {
  try {
    return fs.statSync(p).size > 0;
  } catch {
    return false;
  }
}

// ── A server that says "too many requests" (429) or "busy" (503) is asked less at once, and after a pause ──
interface HostGate {
  limit: number;
  running: number;
  until: number;
  hits: number;
  /** Refused in a row, without one success. */
  refused: number;
}
const gates = new Map<string, HostGate>();
/** Video servers that just failed a download: tried last for a while. */
const badHosts = new Map<string, number>();
/** Downloads whose links already ran out halfway once. */
const ranOut = new Set<string>();
const BAD_HOST_MS = 15 * 60_000;
const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};
function gateOf(url: string): HostGate {
  const h = hostOf(url);
  let g = gates.get(h);
  if (!g) gates.set(h, (g = { limit: 6, running: 0, until: 0, hits: 0, refused: 0 }));
  return g;
}
class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter = 0,
  ) {
    super(`HTTP ${status}`);
  }
}
const isBusy = (e: unknown) => e instanceof HttpError && (e.status === 429 || e.status === 503);
/** Asking again gives the same answer: the link is wrong, refused or expired. */
const isFinal = (e: unknown) =>
  e instanceof HttpError ? [401, 403, 404, 410, 451].includes(e.status) : /cloudflare|quick check|refuses connections/i.test(String((e as Error)?.message));
async function gated<T>(url: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  const g = gateOf(url);
  while (g.running >= g.limit || Date.now() < g.until) {
    if (signal.aborted) throw new Error('canceled');
    await sleep(Math.min(500, Math.max(60, g.until - Date.now())));
  }
  g.running++;
  try {
    const out = await run();
    g.refused = 0;
    if (++g.hits % 25 === 0 && g.limit < 6) g.limit++;
    return out;
  } catch (e) {
    if (isBusy(e)) {
      g.hits = 0;
      g.refused++;
      // Several requests refused in the same moment count once.
      if (Date.now() >= g.until) g.limit = Math.max(1, Math.floor(g.limit / 2));
      g.until = Math.max(g.until, Date.now() + Math.min(30_000, (e as HttpError).retryAfter * 1000 || 2000));
    }
    throw e;
  } finally {
    g.running--;
  }
}
/**
 * One file, with patience that fits the problem: a busy server is waited for (longer once this download is well
 * on its way), a dropped connection is tried again, a refused link is not.
 */
async function downloadRetry(url: string, dest: string, headers: Record<string, string>, signal: AbortSignal, underWay: () => boolean, onProgress?: (received: number, total: number) => void, expect?: 'video' | 'image') {
  let busy = 0;
  let lost = 0;
  let refused = 0;
  for (;;) {
    try {
      return await gated(url, signal, () => downloadFile(url, dest, headers, signal, onProgress, expect));
    } catch (e) {
      if (signal.aborted) throw e;
      if (isBusy(e)) {
        if (++busy > (underWay() ? 10 : 3) || (!underWay() && gateOf(url).refused >= 7)) throw e;
        await sleep(400 * busy);
      } else if (isFinal(e)) {
        if (++refused > 1) throw e;
        await sleep(700);
      } else {
        if (++lost > 4) throw e;
        await sleep(800 * lost);
      }
    }
  }
}

/** Nothing arriving for this long means the connection is dead. */
const STALL_MS = 30_000;
/**
 * Downloads to `dest` through `dest.part`, which is renamed only once the file is complete. A .part left by an
 * interrupted try is continued with a Range request when the server supports it (resume, not restart).
 * Returns the bytes received now (0 when the file was already there).
 */
async function downloadFile(
  url: string,
  dest: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  onProgress?: (received: number, total: number) => void,
  expect?: 'video' | 'image',
): Promise<number> {
  if (haveFile(dest)) return 0;
  const part = dest + '.part';
  let have = 0;
  try {
    have = fs.statSync(part).size;
  } catch {
    /* nothing yet */
  }
  const ctl = new AbortController();
  const stop = () => ctl.abort();
  signal.addEventListener('abort', stop, { once: true });
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ((stalled = true), ctl.abort()), STALL_MS);
  };
  try {
    alive();
    const r = await cfFetch(url, have ? { ...headers, Range: `bytes=${have}-` } : headers, { signal: ctl.signal });
    if (r.status === 416 && have) {
      void r.body?.cancel().catch(() => {});
      // The .part holds the whole file only if the server says it is exactly that long.
      const size = Number(/\*\/(\d+)/.exec(r.headers.get('content-range') ?? '')?.[1] ?? have);
      if (size !== have) {
        await fsp.rm(part, { force: true });
        throw new Error('The file changed on the server');
      }
      await retryFs(() => fsp.rename(part, dest));
      return 0;
    }
    if (!r.ok || !r.body) {
      void r.body?.cancel().catch(() => {});
      throw new HttpError(r.status, Number(r.headers.get('retry-after')) || 0);
    }
    // A web page instead of the file: the link expired, or the server wants something else first. Some servers
    // call their video pieces text/html, so the first bytes decide.
    let page = !!expect && /text\/html|application\/json/i.test(r.headers.get('content-type') ?? '');
    const resumed = have > 0 && r.status === 206;
    if (!resumed) have = 0;
    const total = (Number(r.headers.get('content-length')) || 0) + have;
    const out = fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' });
    let failed: Error | null = null;
    out.on('error', (e) => ((failed = e), ctl.abort()));
    let received = 0;
    const reader = r.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        alive();
        if (page && /^\s*[<{]/.test(Buffer.from(value.subarray(0, 64)).toString('latin1'))) {
          void reader.cancel().catch(() => {});
          throw new HttpError(403);
        }
        page = false;
        received += value.length;
        if (!out.write(value) && !failed) await new Promise<void>((res) => (out.once('drain', res), out.once('error', () => res())));
        onProgress?.(have + received, total);
      }
    } finally {
      await new Promise<void>((res) => (failed ? res() : out.end(() => res())));
    }
    if (failed) throw failed;
    if (!have && !received) throw new Error('The server sent an empty file');
    await retryFs(() => fsp.rename(part, dest));
    return received;
  } catch (e) {
    if (stalled && !signal.aborted) throw new Error('The server stopped sending');
    throw e;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

/** A playlist and the address it really came from: after a redirect its parts are relative to that one. */
async function readPlaylist(url: string, headers: Record<string, string>, signal: AbortSignal): Promise<{ text: string; base: string }> {
  if (url.startsWith('file:')) return { text: await readText(url), base: url };
  for (let a = 0; ; a++) {
    const ctl = AbortSignal.any([signal, AbortSignal.timeout(STALL_MS)]);
    try {
      const r = await cfFetch(url, headers, { signal: ctl });
      if (!r.ok) throw new HttpError(r.status, Number(r.headers.get('retry-after')) || 0);
      const text = await r.text();
      if (!text.includes('#EXT')) throw new HttpError(403);
      return { text, base: r.url || url };
    } catch (e) {
      if (signal.aborted || a >= 3 || (isFinal(e) && a >= 1)) throw e;
      await sleep(Math.min(8000, (e as HttpError).retryAfter * 1000 || 1000 * (a + 1)));
    }
  }
}

/** Empties a download's folder when what is in it belongs to another video or chapter. */
async function resetIfChanged(task: DownloadTask, dir: string, sig: string) {
  if (task.resumeSig && task.resumeSig !== sig) {
    for (const f of await fsp.readdir(dir).catch(() => [] as string[])) if (!/^sub\d+\.vtt$/.test(f)) await rmLocked(path.join(dir, f));
    task.bytes = 0;
    task.progress = 0;
  }
  task.resumeSig = sig;
}

async function downloadHls(task: DownloadTask, stream: ExtStream, dir: string, signal: AbortSignal) {
  const headers = stream.headers ?? {};
  let top = await readPlaylist(stream.url, headers, signal);
  // The sound apart from the picture: both under one main playlist, as below.
  const joined = /#EXT-X-STREAM-INF/.test(top.text) ? null : withSoundTracks(stream, (u) => u);
  if (joined) top = { text: joined, base: stream.url };
  const variant = bestVariant(top.text, top.base, task.maxHeight);
  const video = variant ? await readPlaylist(variant, headers, signal) : top;
  // Sound in its own playlist (next to the picture) has to come along, or the episode would be silent.
  const soundUrl = variant ? soundOf(top.text, top.base, variant, task.audio) : null;
  const sound = soundUrl ? await readPlaylist(soundUrl, headers, signal) : null;
  const jobs: { url: string; file: string }[] = [];
  const seen = new Map<string, string>();
  let n = 0;
  const local = (p: { text: string; base: string }) =>
    rewritePlaylist(p.text, p.base, (abs, kind) => {
      const known = seen.get(abs);
      if (known) return known;
      const ext = /\.(\w{1,5})$/.exec(new URL(abs).pathname)?.[1] ?? 'bin';
      const file = `${kind}${n++}.${ext}`;
      seen.set(abs, file);
      jobs.push({ url: abs, file });
      return file;
    });
  const playlist = local(video);
  const soundList = sound && local(sound);
  if (!jobs.length) throw new Error('Playlist has no segments');
  // Fresh links of the same video carry on with what is saved (their addresses differ every time); another
  // server or quality cuts the video differently, so it starts clean.
  const secs = [...video.text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((a, m) => a + Number(m[1]), 0);
  await resetIfChanged(task, dir, `${jobs.length}:${Math.round(secs)}:${stream.quality ?? ''}:${variantSize(top.text, top.base, variant)}`);
  // New links can come with new keys; pieces saved with the old ones would be unreadable.
  for (const k of jobs.filter((j) => j.file.startsWith('key'))) {
    const dest = path.join(dir, k.file);
    const old = await fsp.readFile(dest).catch(() => null);
    if (!old) continue;
    await fsp.rm(dest, { force: true });
    await downloadRetry(k.url, dest, headers, signal, () => false);
    if (!old.equals(await fsp.readFile(dest))) {
      for (const f of await fsp.readdir(dir)) if (/^(seg|init|media|key)/.test(f)) await rmLocked(path.join(dir, f));
      task.bytes = 0;
      break;
    }
  }

  let next = 0;
  let done = 0;
  let failed: unknown = null;
  // Stops the other workers too, so the next server starts with nothing left running from this one.
  const all = new AbortController();
  const any = AbortSignal.any([signal, all.signal]);
  const worker = async () => {
    while (next < jobs.length && !failed) {
      const job = jobs[next++];
      try {
        // Not `bytes += await …`: the workers would overwrite each other's count.
        const got = await downloadRetry(job.url, path.join(dir, job.file), headers, any, () => task.progress > 0.05, undefined, job.file.startsWith('key') ? undefined : 'video');
        task.bytes += got;
      } catch (e) {
        failed ??= e;
        all.abort();
        return;
      }
      done++;
      task.progress = done / jobs.length;
      pushTask(task);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (failed) throw failed;
  if (soundList) {
    await fsp.writeFile(path.join(dir, 'video.m3u8'), playlist);
    await fsp.writeFile(path.join(dir, 'sound.m3u8'), soundList);
    await fsp.writeFile(path.join(dir, 'index.m3u8'), withSound(top.text, top.base, variant!));
  } else await fsp.writeFile(path.join(dir, 'index.m3u8'), playlist);
}

async function downloadPages(task: DownloadTask, pages: ExtPageImage[], dir: string, signal: AbortSignal, original: boolean) {
  if (!pages.length) throw new Error('This chapter has no pages');
  // A retry with a different page count is a different chapter version: start it clean.
  await resetIfChanged(task, dir, String(pages.length));
  const files: string[] = new Array(pages.length);
  let next = 0;
  let done = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (next < pages.length && !signal.aborted) {
      const i = next++;
      const pg = pages[i];
      const ext = (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.exec(pg.url)?.[1] ?? 'jpg').toLowerCase();
      const file = `p${String(i + 1).padStart(4, '0')}.${ext}`;
      try {
        const got = await downloadRetry(pg.url, path.join(dir, file), pg.headers ?? {}, signal, () => true, undefined, 'image');
        task.bytes += got;
      } catch (e) {
        // The other pages still come in, so a retry only needs this one.
        failed ??= e;
        continue;
      }
      files[i] = file;
      done++;
      task.progress = done / pages.length;
      pushTask(task);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (failed) throw failed;
  if (signal.aborted) throw new Error('canceled');
  task.pages = files;
  try {
    await packChapter(task, dir, files, original);
  } catch (e) {
    console.warn('Could not pack chapter, keeping loose pages', e);
  }
}

const pageType = (name: string) => {
  const ext = (/\.(\w+)$/.exec(name)?.[1] ?? 'jpg').toLowerCase();
  return ext === 'jpg' ? 'image/jpeg' : `image/${ext}`;
};

/**
 * Packs a downloaded chapter into one book file (chapter.cbz, readable by any comic reader too). With `original`
 * the pages stay exactly as the source sent them; otherwise big PNG and WebP pages are re-encoded as good-quality JPEG when that's clearly smaller; the loose pages are then removed.
 */
async function packChapter(task: DownloadTask, dir: string, files: string[], original: boolean) {
  const out: { name: string; data: Buffer }[] = [];
  for (const f of files) {
    let data: Buffer = await fsp.readFile(path.join(dir, f));
    let name = f;
    if (!original && /\.(png|webp|bmp)$/i.test(f) && data.length > 150_000) {
      try {
        const img = nativeImage.createFromBuffer(data);
        if (!img.isEmpty()) {
          const jpg = img.toJPEG(86);
          if (jpg.length < data.length * 0.8) {
            data = jpg;
            name = f.replace(/\.\w+$/, '.jpg');
          }
        }
      } catch {
        /* keep the original */
      }
    }
    out.push({ name, data });
  }
  const book = path.join(dir, 'chapter.cbz');
  await writeZip(book + '.part', out);
  await fsp.rename(book + '.part', book);
  for (const f of files) await fsp.rm(path.join(dir, f), { force: true }).catch(() => {});
  task.pages = out.map((o) => `chapter.cbz/${o.name}`);
  task.bytes = (await fsp.stat(book)).size;
}

async function downloadVideo(task: DownloadTask, stream: ExtStream, dir: string, signal: AbortSignal) {
  task.kind = stream.type ?? 'mp4';
  task.quality = stream.quality ?? task.quality;
  if (stream.type !== 'mp4') {
    await downloadHls(task, stream, dir, signal);
    task.entry = 'index.m3u8';
    return;
  }
  const ext = (/\.(mkv|webm|mp4|m4v)(\?|$)/i.exec(stream.url)?.[1] ?? 'mp4').toLowerCase();
  const file = `video.${ext}`;
  await resetIfChanged(task, dir, `file:${stream.quality ?? ''}:${hostOf(stream.url)}`);
  await downloadRetry(
    stream.url,
    path.join(dir, file),
    stream.headers ?? {},
    signal,
    () => task.progress > 0.05,
    (rec, total) => {
      task.bytes = rec;
      task.progress = total ? rec / total : 0;
      pushTask(task);
    },
    'video',
  );
  task.entry = file;
}

async function runDownload(task: DownloadTask, req: DownloadRequest) {
  if (active.has(task.id)) return;
  const ac = new AbortController();
  active.set(task.id, ac);
  const dir = path.join(dlDir(), task.id);
  const stream = req.stream ?? ({ url: '', type: 'mp4' } as ExtStream);
  try {
    await acquireSlot(ac.signal);
  } catch {
    // Paused before its turn came.
    task.status = 'canceled';
    task.error = undefined;
    active.delete(task.id);
    pushTask(task, true);
    return;
  }
  try {
    if (ac.signal.aborted) throw new Error('canceled');
    await fsp.mkdir(dir, { recursive: true });
    task.status = 'downloading';
    task.error = undefined;
    task.subtitles = [];
    // Bytes already on disk from an earlier try count, so the size shown stays right.
    task.bytes = await sizeOnDisk(dir);
    pushTask(task, true);
    if (req.pages) {
      await downloadPages(task, req.pages, dir, ac.signal, !!req.original);
    } else {
      // Every server the episode has, best first; one that just failed another download goes last.
      const now = Date.now();
      const carryOn = task.progress > 0.1 && !ranOut.has(task.id);
      const bad = (x: ExtStream) => !carryOn && (badHosts.get(hostOf(x.url)) ?? 0) > now;
      const list = [stream, ...(req.others ?? [])].sort((x, y) => Number(bad(x)) - Number(bad(y)));
      let used = list[0];
      for (let i = 0; ; i++) {
        used = list[i];
        try {
          await downloadVideo(task, used, dir, ac.signal);
          break;
        } catch (e) {
          if (ac.signal.aborted) throw e;
          console.warn(`Download of ${task.title} ${task.episode} from ${hostOf(used.url)} failed:`, (e as Error).message);
          // Well on its way and then refused: the links ran out. Fresh ones carry on from here.
          // Once: if it happens again, another server takes over.
          if (task.progress > 0.1 && isFinal(e) && !ranOut.has(task.id)) {
            ranOut.add(task.id);
            throw e;
          }
          badHosts.set(hostOf(used.url), Date.now() + BAD_HOST_MS);
          // A full disk is the same for every server.
          if (i + 1 >= list.length || /ENOSPC|EACCES|EPERM/.test(String((e as any)?.code))) throw e;
        }
      }
      for (const [i, sub] of (used.subtitles ?? stream.subtitles ?? []).entries()) {
        try {
          // Some subtitle hosts refuse the video server's headers (its Referer): then once without them.
          const get = async (h: Record<string, string>) => {
            if (sub.url.startsWith('file:')) return decodeText(await fsp.readFile(fileURLToPath(sub.url)));
            const r = await cfFetch(sub.url, h, { signal: AbortSignal.any([ac.signal, AbortSignal.timeout(STALL_MS)]) });
            if (!r.ok) throw new Error(`HTTP ${r.status} for ${sub.url}`);
            return decodeText(await r.arrayBuffer(), r.headers.get('content-type'));
          };
          let text = await get(used.headers ?? {}).catch((e) => (ac.signal.aborted || !Object.keys(used.headers ?? {}).length ? Promise.reject(e) : get({})));
          if (isPlaylist(text)) text = await readSubPlaylist(text, sub.url, (u) => readText(u, used.headers ?? {}, AbortSignal.any([ac.signal, AbortSignal.timeout(STALL_MS)])));
          text = subToVtt(text);
          if (!/-->/.test(text)) throw new Error('not a subtitle file');
          const file = `sub${i}.vtt`;
          await fsp.writeFile(path.join(dir, file), text);
          task.subtitles.push({ file, label: sub.label, lang: sub.lang });
        } catch {
          /* a missing subtitle should not fail the download */
        }
      }
    }
    task.bytes = (await sizeOnDisk(dir)) || task.bytes;
    task.status = 'done';
    task.progress = 1;
  } catch (e: any) {
    task.status = ac.signal.aborted ? 'canceled' : 'error';
    task.error = ac.signal.aborted ? undefined : String(e?.message ?? e);
  } finally {
    releaseSlot();
    active.delete(task.id);
    pushTask(task, true);
  }
}

// ───────────────────────── AniList login ─────────────────────────
function anilistWindowLogin(clientId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let finished = false;
    const loginWin = new BrowserWindow({
      width: 520,
      height: 760,
      parent: win ?? undefined,
      modal: true,
      autoHideMenuBar: true,
      title: 'Log in with AniList',
      backgroundColor: '#0b1622',
      webPreferences: { partition: 'persist:anilist' },
    });
    const check = (url: string) => {
      const m = /[#&?]access_token=([^&]+)/.exec(url);
      if (m && !finished) {
        finished = true;
        resolve(decodeURIComponent(m[1]));
        loginWin.close();
      }
    };
    for (const ev of ['will-redirect', 'will-navigate', 'did-navigate', 'did-navigate-in-page'] as const) {
      loginWin.webContents.on(ev as any, (_e: unknown, url: string) => check(url));
    }
    loginWin.on('closed', () => {
      if (!finished) reject(new Error('Login window was closed'));
    });
    loginWin.loadURL(`https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=token`);
  });
}

/** Fixed loopback port: register http://127.0.0.1:47561/callback as the AniList client's redirect URL. */
const AUTH_PORT = 47561;
const AUTH_REDIRECT = `http://127.0.0.1:${AUTH_PORT}/callback`;
const authPage = (title: string, body: string, script = '') =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><style>body{background:#09080f;color:#f3effa;font:16px system-ui;display:grid;place-items:center;height:100vh;margin:0}div{text-align:center;max-width:420px}h1{color:#bb86fc;font-size:22px}</style><div><h1>${title}</h1><p>${body}</p></div><script>${script}</script>`;

/** Logs in through the system browser; the token comes back to a temporary server on 127.0.0.1. */
function anilistBrowserLogin(clientId: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let done = false;
    const server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', AUTH_REDIRECT);
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.setHeader('cache-control', 'no-store');
      if (u.pathname === '/callback') {
        // The token is in the URL fragment, which browsers never send to servers: hand it over from the page.
        res.end(
          authPage(
            'Finishing login…',
            'One moment.',
            "var p=new URLSearchParams(location.hash.slice(1));new URLSearchParams(location.search).forEach(function(v,k){p.set(k,v)});history.replaceState(null,'','/callback');location.replace('/token?'+p.toString());",
          ),
        );
        return;
      }
      if (u.pathname === '/token') {
        const token = u.searchParams.get('access_token');
        if (token) {
          res.end(authPage('Logged in to Lumina', 'You can close this tab and go back to the app.'));
          finish(null, token);
        } else {
          const err = u.searchParams.get('error_description') || u.searchParams.get('error') || 'AniList did not return a token';
          res.end(authPage('Login failed', err.replace(/[<>&]/g, '')));
          finish(err);
        }
        return;
      }
      res.statusCode = 404;
      res.end('Not found');
    });
    const timer = setTimeout(() => finish('Login timed out. Try again.'), 5 * 60_000);
    function finish(err: string | null, token?: string) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      setTimeout(() => server.close(), 1000);
      if (win) {
        if (win.isMinimized()) win.restore();
        win.focus();
      }
      if (err) reject(new Error(err));
      else resolve(token!);
    }
    server.on('error', (e: any) =>
      finish(e?.code === 'EADDRINUSE' ? `Port ${AUTH_PORT} is busy. Close other Lumina windows and try again.` : String(e?.message ?? e)),
    );
    server.listen(AUTH_PORT, '127.0.0.1', () => {
      void shell.openExternal(
        `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(clientId)}&response_type=token`,
      );
    });
  });
}

// ───────────────────────── Token encryption at rest ─────────────────────────
// The AniList token is stored encrypted with the OS keystore (DPAPI on Windows, Keychain on macOS,
// Secret Service / kwallet on Linux) when available.
function sealAuth(value: any) {
  if (!value?.token || !safeStorage.isEncryptionAvailable()) return value;
  const { token, ...rest } = value;
  return { ...rest, tokenEnc: safeStorage.encryptString(token).toString('base64') };
}
function openAuth(value: any) {
  if (!value?.tokenEnc) return value;
  try {
    const { tokenEnc, ...rest } = value;
    return { ...rest, token: safeStorage.decryptString(Buffer.from(tokenEnc, 'base64')) };
  } catch {
    return null;
  }
}

// ───────────────────────── IPC ─────────────────────────
function registerIpc() {
  const spotFile = path.join(userDir(), 'spot.json');
  ipcMain.handle('store:getAll', () => ({ ...store, auth: openAuth(store.auth), spot: readJson(spotFile) }));
  // Every second while playing: small and complete at every moment (written next to it, then swapped).
  ipcMain.on('store:spot', (_e, value: unknown) => {
    try {
      if (value == null) return fs.rmSync(spotFile, { force: true });
      fs.writeFileSync(`${spotFile}.tmp`, JSON.stringify(value));
      fs.renameSync(`${spotFile}.tmp`, spotFile);
    } catch {
      /* the next second */
    }
  });
  ipcMain.handle('store:set', (_e, key: string, value: unknown) => {
    if (key === 'settings') {
      const on = !!(value as any)?.startWithPc;
      if (on !== !!store.settings?.startWithPc) startWithPc(on);
    }
    store[key] = key === 'auth' ? sealAuth(value) : value;
    if (key === 'auth') saveAuth();
    saveStore();
  });
  // Last saves (window closing, app hidden): on disk before the renderer goes on.
  ipcMain.on('store:setNow', (e, key: string, value: unknown) => {
    if (key !== 'auth') store[key] = value;
    flushStore();
    e.returnValue = true;
  });

  ipcMain.handle('anilist:login', (_e, clientId: string, mode?: string) =>
    mode === 'window' ? anilistWindowLogin(String(clientId).trim()) : anilistBrowserLogin(String(clientId).trim()),
  );
  ipcMain.handle('file:save', async (_e, name: string, text: string) => {
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(app.getPath('documents'), String(name).replace(/[\\/:*?"<>|]/g, '_')),
      filters: [{ name: 'Lumina backup', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return '';
    await fsp.writeFile(r.filePath, String(text));
    return r.filePath;
  });
  // A picture Lumina drew (a recap), to a place of your choice.
  ipcMain.handle('picture:keep', async (_e, name: string, png: Uint8Array) => {
    const data = Buffer.from(png);
    if (data.length > 30e6 || data.readUInt32BE(0) !== 0x89504e47) throw new Error('That is not a picture.');
    const r = await dialog.showSaveDialog(win!, {
      defaultPath: path.join(app.getPath('pictures'), String(name).replace(/[\\/:*?"<>|]/g, '_')),
      filters: [{ name: 'Picture', extensions: ['png'] }],
    });
    if (r.canceled || !r.filePath) return '';
    await fsp.writeFile(r.filePath, data);
    return r.filePath;
  });
  ipcMain.handle('anilist:logout', async () => {
    await session.fromPartition('persist:anilist').clearStorageData();
  });

  ipcMain.handle('repos:fetch', (_e, urls: string[]) => Promise.all(urls.map(fetchRepo)));

  ipcMain.handle('ext:setNsfw', (_e, flags: Record<string, boolean>) => {
    const installed = { ...(store.installed ?? {}) };
    let changed = false;
    for (const [id, nsfw] of Object.entries(flags ?? {})) {
      if (installed[id] && typeof nsfw === 'boolean' && installed[id].nsfw !== nsfw) {
        installed[id] = { ...installed[id], nsfw };
        changed = true;
      }
    }
    if (changed) {
      store.installed = installed;
      saveStore();
    }
    return store.installed ?? {};
  });
  ipcMain.handle('ext:install', async (_e, meta: ExtMeta) => {
    if (!/^[\w.-]+$/.test(meta.id)) throw new Error('Invalid extension id');
    if (meta.apk) {
      if (!/^https?:|^file:/.test(meta.script)) throw new Error('Invalid APK link');
      const info = await installApk(meta.id, meta.script, meta.sha256);
      // Repositories built from bare .apk links only guess the name and type; the APK knows them.
      if (info?.type === 'manga' || info?.type === 'anime') {
        meta = { ...meta, type: info.type, apk: info.type === 'manga' ? 'Mihon/Tachiyomi' : 'Aniyomi' };
      }
      if (meta.id.startsWith('apk.') && Array.isArray(info?.sources) && info.sources[0]?.name) {
        const first = info.sources.find((s: any) => s.lang === 'en') ?? info.sources[0];
        meta = { ...meta, name: String(first.name), lang: info.sources.length > 1 ? 'all' : String(first.lang ?? meta.lang) };
      }
      store.installed = { ...(store.installed ?? {}), [meta.id]: { ...meta, installedAt: Date.now() } };
      saveStore();
      return store.installed;
    }
    const check = async (code: string) => {
      if (!meta.sha256) return;
      const hash = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
      const want = meta.sha256.toLowerCase();
      // A checkout or host that converted line endings changes only \r\n ↔ \n: accept that, nothing else.
      if (hash(code) !== want && hash(code.replace(/\r\n/g, '\n')) !== want) {
        throw new Error('the download does not match the checksum in the repository (the file may have been tampered with)');
      }
    };
    let code: string;
    if (meta.format) ({ meta, code } = await foreignInstall(meta, readText, check));
    else {
      await check((code = await readText(meta.script)));
      ({ meta, code } = await ownOrForeign(meta, code));
    }
    await fsp.mkdir(extDir(), { recursive: true });
    await fsp.writeFile(path.join(extDir(), `${meta.id}.js`), code);
    store.installed = { ...(store.installed ?? {}), [meta.id]: { ...meta, installedAt: Date.now() } };
    saveStore();
    return store.installed;
  });
  ipcMain.handle('repos:pickFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose a repository file',
      properties: ['openFile'],
      filters: [
        { name: 'Repository files (.pb, .json, Mihon/Aniyomi backups)', extensions: ['pb', 'binpb', 'proto', 'gz', 'tachibk', 'json'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return r.canceled || !r.filePaths[0] ? '' : r.filePaths[0];
  });
  ipcMain.handle('ext:pickFile', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose an extension file',
      properties: ['openFile'],
      filters: [{ name: 'Extensions (.apk, .js, .ts)', extensions: ['apk', 'js', 'ts'] }],
    });
    return r.canceled || !r.filePaths[0] ? '' : r.filePaths[0];
  });
  // One extension from a link or a local file, without a repository.
  ipcMain.handle('ext:addFrom', async (_e, raw: string) => {
    let src = String(raw ?? '').trim().replace(/^"(.*)"$/, '$1');
    // A link copied from a code host's file page (GitHub blob, Gitea src…) → the file itself.
    if (!path.isAbsolute(src)) src = rawFileUrl(src);
    const isUrl = /^https?:\/\//i.test(src);
    if (!isUrl && !path.isAbsolute(src)) throw new Error('Enter a full https:// link or choose a file');
    if (!isUrl && !fs.existsSync(src)) throw new Error('That file doesn’t exist');
    let where = isUrl ? src : pathToFileURL(src).href;
    const base = decodeURIComponent((isUrl ? new URL(src).pathname : src).split(/[\\/]/).pop() ?? '');
    let kind = /\.apk$/i.test(base) ? 'apk' : /\.(js|ts)$/i.test(base) ? 'js' : '';
    if (!kind && isUrl) {
      // No telling name (download?id=…, short links): look at what the link returns.
      let bytes: Uint8Array;
      try {
        bytes = await readBytes(src);
      } catch (e) {
        throw new Error(friendlyNetError(e, src));
      }
      const head = Buffer.from(bytes.subarray(0, 2048)).toString('utf8');
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
        // A zip: an APK. Install it from a local copy so it isn't downloaded twice.
        kind = 'apk';
        const tmp = path.join(app.getPath('temp'), `lumina-add-${crypto.randomUUID().slice(0, 8)}.apk`);
        await fsp.writeFile(tmp, bytes);
        where = pathToFileURL(tmp).href;
        setTimeout(() => void fsp.rm(tmp, { force: true }).catch(() => {}), 10 * 60_000);
      } else if (/^\s*[[{]/.test(head)) {
        // JSON: someone pasted a repository here. The page adds it as one.
        throw new Error('REPO_LINK: That link is a repository, not a single extension.');
      } else if (/module\.exports/.test(Buffer.from(bytes).toString('utf8')) || scriptFormat(Buffer.from(bytes).toString('utf8'))) {
        kind = 'js';
      } else if (/<html|<!doctype/i.test(head)) {
        throw new Error('That link opens a web page, not an extension file. Use the page’s direct download link (it usually ends in .apk).');
      }
    }
    if (!kind) throw new Error('Lumina can add an Aniyomi or Mihon .apk, or a .js extension made for Lumina, Mangayomi, Sora, Miru or Seanime');
    let meta: ExtMeta;
    if (kind === 'apk') {
      // The package name is only known after loading, so install under a temporary id first.
      const tmpId = `custom-${crypto.randomUUID().slice(0, 8)}`;
      const info = await installApk(tmpId, where);
      const id = String(info.pkg);
      if (!/^[\w.-]+$/.test(id)) throw new Error('Unexpected package name in the APK');
      await bridgeCall({ op: 'unload', apk: apkFile(tmpId) }).catch(() => {});
      await bridgeCall({ op: 'unload', apk: apkFile(id) }).catch(() => {}); // replacing an installed copy
      await removeApkFiles(id, true);
      await renameLocked(apkFile(tmpId), apkFile(id));
      await removeApkFiles(tmpId, true);
      const sources: any[] = info.sources ?? [];
      const first = sources.find((s) => s.lang === 'en') ?? sources[0] ?? {};
      meta = {
        id,
        name: String(first.name ?? id),
        version: String(info.version ?? '1.0'),
        lang: sources.length > 1 ? 'all' : String(first.lang ?? 'all'),
        type: info.type === 'manga' ? 'manga' : 'anime',
        nsfw: false,
        description: `Added from ${isUrl ? new URL(src).hostname : 'a file'}.` + (first.baseUrl ? ` Site: ${String(first.baseUrl).replace(/^https?:\/\//, '')}` : ''),
        script: isUrl ? src : where,
        repo: 'custom',
        repoName: 'Added by you',
        apk: info.type === 'manga' ? 'Mihon/Tachiyomi' : 'Aniyomi',
      };
    } else {
      const one = await loneScript(base.replace(/\.(js|ts)$/i, ''), where, await readText(where));
      meta = one.meta;
      await fsp.mkdir(extDir(), { recursive: true });
      await fsp.writeFile(path.join(extDir(), `${meta.id}.js`), one.code);
    }
    store.installed = { ...(store.installed ?? {}), [meta.id]: { ...meta, installedAt: Date.now() } };
    saveStore();
    return { installed: store.installed, meta };
  });
  ipcMain.handle('ext:uninstall', async (_e, id: string) => {
    if (!/^[\w.-]+$/.test(id)) throw new Error('Invalid extension id');
    await fsp.rm(path.join(extDir(), `${id}.js`), { force: true });
    if (store.installed?.[id]?.apk) {
      await bridgeCall({ op: 'unload', apk: apkFile(id) }).catch(() => {});
      await removeApkFiles(id, true);
    }
    const next = { ...(store.installed ?? {}) };
    delete next[id];
    store.installed = next;
    saveStore();
    return store.installed;
  });
  setupSiteBrowser({
    win: () => win,
    session: cfSession,
    visited: (url) => {
      const { origin } = new URL(url);
      for (const m of [cfFailedAt, cfBlockedAt, cfRefusedAt, cfWantsClick]) m.delete(origin);
      forgetPassUa(url);
    },
    closed: async (urls, extId) => {
      // JS extensions already share these cookies; the Java bridge keeps its own.
      if (!store.installed?.[extId]?.apk) return;
      for (const url of urls) {
        const cookies = await sharedCookies(url);
        if (!cookies.length) continue;
        const list = cookies.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, expires: c.expirationDate, secure: c.secure, httpOnly: c.httpOnly }));
        await bridgeCall({ op: 'cookies', apk: apkFile(extId), url, cookies: list }, 10_000);
      }
    },
  });
  /** The address of an extension's own site, as the extension gives it ('' when it doesn't). */
  ipcMain.handle('browser:siteOf', async (_e, id: string) => {
    if (!store.installed?.[id]?.apk) return '';
    const info: any = await bridgeCall({ op: 'info', apk: apkFile(id) });
    const sources: any[] = (info?.sources ?? []).filter((s: any) => /^https?:\/\//i.test(s?.baseUrl ?? ''));
    return String((sources.find((s) => s.lang === 'en') ?? sources[0])?.baseUrl ?? '');
  });
  // Where Lumina's check panel is (window coordinates): the check page goes right over it.
  ipcMain.on('cf:area', (_e, r: { x: number; y: number; width: number; height: number } | null) => {
    if (!inApp || !win || win.isDestroyed()) return;
    if (!r || win.isMinimized() || !win.isVisible()) return inApp.control.place(null);
    const z = win.webContents.getZoomFactor() || 1; // Lumina's UI scale
    inApp.control.place({ x: r.x * z, y: r.y * z, width: r.width * z, height: r.height * z });
  });
  ipcMain.on('cf:cancel', () => inApp?.control.cancel());
  // Older UIs still say when something is open; the panel no longer depends on it (see cfMayShow).
  ipcMain.on('cf:watching', () => {});
  // Retry on a source: its check may be shown, also if it failed or was closed a moment ago.
  ipcMain.on('cf:allow', (_e, host?: string) => {
    cfAllowUntil = Date.now() + 60_000;
    cfAllowHost = typeof host === 'string' ? host : '';
    cfFailedAt.clear();
    cfRefusedAt.clear();
  });
  ipcMain.handle('ext:call', (_e, id: string, method: string, args: unknown[], ctx: Record<string, unknown>) =>
    callExtension(id, method, args, ctx),
  );

  ipcMain.handle('net:register', (_e, headers: Record<string, string>) => {
    // Extensions pass on what a browser would send: some of it (Host, Connection…) only the browser itself may set, and
    // Chromium refuses the whole request. Range belongs to the player.
    const clean = Object.fromEntries(Object.entries(headers ?? {}).filter(([k]) => k.toLowerCase() === 'cookie' || (!browserSets(k) && k.toLowerCase() !== 'range')).map(([k, v]) => [String(k), String(v)]));
    if (!Object.keys(clean).length) return '0';
    const key = crypto.createHash('sha1').update(JSON.stringify(clean)).digest('hex').slice(0, 12);
    headerSets.set(key, clean);
    return key;
  });

  ipcMain.handle('dl:list', async () => {
    await fixOldSizes().catch((e) => console.warn('Could not count download sizes', e));
    return downloads();
  });
  ipcMain.handle('dl:space', async () => {
    await fsp.mkdir(dlDir(), { recursive: true });
    const d = await fsp.statfs(dlDir());
    return { free: d.bavail * d.bsize, total: d.blocks * d.bsize };
  });
  ipcMain.handle('dl:start', (_e, req: DownloadRequest) => {
    // The same episode/chapter never downloads twice: a finished or running one is returned as it is, and a
    // failed or canceled one is retried in place (keeping the files it already has).
    const type = req.mediaType ?? (req.pages ? 'manga' : 'anime');
    const same = (t: DownloadTask) => t.mediaId === req.mediaId && (t.mediaType ?? 'anime') === type && t.episode === req.episode;
    const prev = (req.retryId && downloads().find((t) => t.id === req.retryId)) || downloads().find(same);
    if (prev) {
      if (prev.status === 'done' || prev.status === 'queued' || prev.status === 'downloading' || active.has(prev.id)) return prev;
      // Sub and Dub can have the same length, quality and server: what is saved of one must never be continued with the other.
      if (req.audio && prev.audio && req.audio !== prev.audio && prev.resumeSig) prev.resumeSig = 'other audio';
      Object.assign(prev, { status: 'queued', error: undefined, source: req.source ?? prev.source, audio: req.audio ?? prev.audio, quality: req.stream?.quality ?? prev.quality, maxHeight: req.maxHeight ?? prev.maxHeight });
      if (!req.pages && req.stream) prev.kind = req.stream.type ?? 'mp4';
      pushTask(prev, true);
      void runDownload(prev, req);
      return prev;
    }
    const task: DownloadTask = {
      id: crypto.randomUUID(),
      mediaId: req.mediaId,
      mediaType: req.mediaType ?? (req.pages ? 'manga' : 'anime'),
      title: req.title,
      episode: req.episode,
      episodeTitle: req.episodeTitle,
      cover: req.cover,
      audio: req.audio,
      totalEpisodes: req.totalEpisodes,
      kind: req.pages ? 'images' : (req.stream?.type ?? 'mp4'),
      status: 'queued',
      progress: 0,
      bytes: 0,
      subtitles: [],
      createdAt: Date.now(),
      quality: req.stream?.quality,
      maxHeight: req.maxHeight,
      source: req.source,
    };
    store.downloads = [task, ...downloads()];
    saveStore();
    void runDownload(task, req);
    return task;
  });
  ipcMain.handle('dl:cancel', (_e, id: string) => {
    active.get(id)?.abort();
    // One still waiting for its turn is paused at once. It used to stay "queued" until a place came free, and if
    // Lumina closed before then, the next start took it for an interrupted download and carried it on by itself.
    const t = downloads().find((x) => x.id === id);
    if (t && t.status === 'queued') {
      t.status = 'canceled';
      t.error = undefined;
      pushTask(t, true);
    }
  });
  ipcMain.handle('dl:remove', async (_e, id: string) => {
    active.get(id)?.abort();
    store.downloads = downloads().filter((t) => t.id !== id);
    saveStore();
    if (!/^[\w-]+$/.test(id)) return;
    // Windows doesn't delete a file that is still being written: wait until the download has let go.
    for (let i = 0; active.has(id) && i < 100; i++) await sleep(100);
    await fsp.rm(path.join(dlDir(), id), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  // Every downloaded chapter of one title as a single .cbz book, saved where the user picks.
  ipcMain.handle('dl:exportBook', async (e, ids: string[], title: string) => {
    if (!Array.isArray(ids) || !ids.length) return '';
    const safe = String(title || 'Manga').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'Manga';
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const r = await dialog.showSaveDialog(win!, { defaultPath: path.join(app.getPath('downloads'), `${safe}.cbz`), filters: [{ name: 'Comic book', extensions: ['cbz'] }] });
    if (r.canceled || !r.filePath) return '';
    const tasks = downloads()
      .filter((t) => ids.includes(t.id) && t.status === 'done' && t.pages?.length)
      .sort((a, b) => a.episode - b.episode);
    const out: ZipFile[] = [];
    for (const t of tasks) {
      const folder = `Chapter ${String(t.episode).padStart(4, '0')}${t.episodeTitle ? ' - ' + t.episodeTitle.replace(/[\\/:*?"<>|]+/g, ' ').slice(0, 60) : ''}`;
      for (const pg of t.pages!) {
        const m = /^(.*\.cbz)\/(.+)$/.exec(pg);
        out.push({
          name: `${folder}/${m ? m[2] : pg}`,
          data: () => (m ? readZipEntry(path.join(dlDir(), t.id, m[1]), m[2]) : fsp.readFile(path.join(dlDir(), t.id, pg))).catch(() => null),
        });
      }
    }
    if (!out.length) throw new Error('No finished chapters to save.');
    const part = `${r.filePath}.part`;
    try {
      if (!(await writeZip(part, out))) throw new Error('No finished chapters to save.');
      await retryFs(() => fsp.rename(part, r.filePath));
    } catch (err) {
      await fsp.rm(part, { force: true }).catch(() => {});
      throw err;
    }
    return r.filePath;
  });
  // What Lumina keeps to be fast (Settings → Storage), and throwing it away.
  ipcMain.handle('storage:usage', async () => {
    const [covers, a, b] = await Promise.all([pics().usage(), session.defaultSession.getCacheSize(), cfSession().getCacheSize()]);
    return { covers, web: a + b };
  });
  ipcMain.handle('storage:clear', async () => {
    await Promise.all([pics().clear(), session.defaultSession.clearCache(), cfSession().clearCache()]);
  });
  ipcMain.handle('dl:openFolder', async () => {
    await fsp.mkdir(dlDir(), { recursive: true });
    await shell.openPath(dlDir());
  });

  // ───────────── App updates ─────────────
  // LUMINA_UPDATE_TEST=1 (tests only): pretend to be the Windows installer build and record the install instead of running it.
  const updateTest = process.env.LUMINA_UPDATE_TEST === '1';
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const updateTarget = updateTest
    ? 'windows'
    : process.platform === 'win32'
      ? portableDir
        ? 'windows-portable'
        : 'windows'
      : process.platform === 'darwin'
        ? 'mac'
        : 'linux';
  ipcMain.on('update:info', (e) => {
    let lastLog = '';
    try {
      lastLog = fs.readFileSync(path.join(app.getPath('temp'), 'lumina-update', 'install.log'), 'utf8').slice(-2000);
    } catch {
      /* no update has run */
    }
    e.returnValue = { target: updateTarget, canInstall: updateTest || (process.platform === 'win32' && app.isPackaged), lastLog };
  });
  // English manga covers: MangaDex refuses the renderer's file:// origin, so the main process asks for it.
  ipcMain.handle('covers:get', async (_e, url: string) => {
    if (typeof url !== 'string' || !/^https:\/\/(api\.mangadex\.org\/(manga|cover|manga\/[0-9a-f-]{36}\/aggregate)\?|openlibrary\.org\/search\.json\?)/.test(url)) throw new Error('Bad cover API link.');
    const r = await net.fetch(url, { headers: { Accept: 'application/json', 'User-Agent': `Lumina/${app.getVersion()}` } });
    if (!r.ok) throw new Error(`Cover API answered ${r.status}`);
    return r.json();
  });
  // The two public news feeds (lib/news.ts), by name: the page can't ask for any other address here.
  ipcMain.handle('news:get', async (_e, from: string) => {
    const feeds: Record<string, string> = { crunchyroll: 'https://cr-news-api-service.prd.crunchyrollsvc.com/v1/en-US/rss', mal: 'https://myanimelist.net/rss/news.xml' };
    if (!Object.hasOwn(feeds, from)) throw new Error('Unknown news feed.');
    const r = await net.fetch(feeds[from], { headers: { Accept: 'application/rss+xml, application/xml', 'User-Agent': `Lumina/${app.getVersion()}` }, signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`The news feed answered ${r.status}.`);
    return r.text();
  });
  // The page of a video someone shared (lib/videoTitles.ts), for its caption. These sites only. (Electron can leave r.url empty.)
  ipcMain.handle('video:page', async (_e, url: string) => {
    const ok = (u: unknown) => typeof u === 'string' && /^https:\/\/(?:(?:www|m|vm|vt)\.)?(?:tiktok\.com|youtube\.com|youtu\.be|instagram\.com)\//i.test(u);
    if (!ok(url)) throw new Error('Bad video link.');
    const r = await net.fetch(url, { headers: { Accept: 'text/html', 'Accept-Language': 'en', 'User-Agent': `Lumina/${app.getVersion()}` }, credentials: 'omit', signal: AbortSignal.timeout(20_000) });
    if (r.status === 429) throw new Error('The video site answered 429.');
    if (!r.ok || !ok(r.url || url) || /\/accounts\/login/.test(r.url)) throw new Error("The video's page can't be read.");
    // TikTok plays a video only with the pass (a cookie without a name behind it) that came with its page.
    const pass = r.headers.getSetCookie?.().map((c) => c.match(/^tt_chain_token=[^;\s]+/)?.[0]).find(Boolean);
    return (await r.text()).slice(0, 4_000_000) + (pass ? `<!--pass ${pass}-->` : '');
  });
  // What that video shows anyone besides its page (lib/videoClues.ts): comments, its transcript, small pictures. Those addresses only.
  ipcMain.handle('video:get', async (_e, url: string, o?: { json?: string; bytes?: boolean }) => {
    if (typeof url !== 'string' || !/^https:\/\/(?:www\.youtube\.com\/youtubei\/v1\/next\?|www\.tiktok\.com\/api\/comment\/list\/|[\w-]+-webapp[\w-]*\.tiktok\.com\/|[\w.-]+\.tiktokcdn(?:-[a-z]+)?\.com\/|i\d?\.ytimg\.com\/|www\.(?:tiktok|youtube)\.com\/oembed\?|[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net)\/)/.test(url)) throw new Error('Bad video link.');
    const r = await net.fetch(url, { method: o?.json ? 'POST' : 'GET', body: o?.json, headers: { 'Accept-Language': 'en', 'User-Agent': `Lumina/${app.getVersion()}`, ...(o?.json ? { 'Content-Type': 'application/json' } : {}) }, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`The video site answered ${r.status}.`);
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > 12_000_000) throw new Error('Too big.');
    return b.toString(o?.bytes ? 'base64' : 'utf8');
  });
  // YouTube's own player for other apps, out of sight and silent (lib/playerScript.ts): one at a time, never for long.
  let player: BrowserWindow | null = null;
  let playerEnd: ReturnType<typeof setTimeout> | undefined;
  const closePlayer = () => {
    clearTimeout(playerEnd);
    win?.removeListener('closed', closePlayer);
    if (player && !player.isDestroyed()) player.destroy();
    player = null;
  };
  ipcMain.handle('player:open', async (_e, id: string, most: number) => {
    const url = typeof id === 'string' ? playerUrl(id) : '';
    if (!PLAYER_URL.test(url)) throw new Error('Bad video link.');
    closePlayer();
    const own = session.fromPartition('lumina-player');
    own.setPermissionRequestHandler((_w, _p, ok) => ok(false));
    const w = new BrowserWindow({ show: false, width: 960, height: 960, skipTaskbar: true, focusable: false, webPreferences: { session: own, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
    player = w;
    // Left open it would keep Lumina running after its own window is closed.
    win?.once('closed', closePlayer);
    playerEnd = setTimeout(closePlayer, 150_000);
    w.webContents.setAudioMuted(true);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    const script = playerStart(Math.min(160, Math.max(6, Number(most) || 80)));
    w.webContents.on('dom-ready', () => void w.webContents.executeJavaScript(script).catch(() => {}));
    void w.loadURL(url, { httpReferrer: PLAYER_FROM }).catch(() => {});
  });
  ipcMain.handle('player:take', async () => (player && !player.isDestroyed() ? player.webContents.executeJavaScript(PLAYER_TAKE).catch(() => '') : null));
  ipcMain.handle('player:close', closePlayer);
  ipcMain.handle('app:stream', streamOnDiscord);
  ipcMain.handle('update:fetchJson', async (_e, url: string) => {
    if (!/^https?:\/\//.test(url)) throw new Error('Update links must start with http(s)://');
    const r = await net.fetch(url, { headers: { Accept: 'application/vnd.github+json, application/json', 'User-Agent': `Lumina/${app.getVersion()}` } });
    const text = await r.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(r.ok ? 'The update source did not return JSON.' : `Update source answered ${r.status}.`);
    }
    if (!r.ok && !json?.message) throw new Error(`Update source answered ${r.status}.`);
    return json;
  });
  // One download at a time: a second request (a retry, or the automatic check) joins the running one instead
  // of writing into the same file at once, which garbled it and locked the folder ("EBUSY").
  let updateDl: { key: string; p: Promise<string> } | null = null;
  ipcMain.handle('update:download', async (e, url: string, sha256?: string) => {
    if (!/^https?:\/\//.test(url)) throw new Error('Bad download link.');
    const key = `${url}#${sha256 ?? ''}`;
    if (updateDl?.key === key) return updateDl.p;
    const p = downloadUpdate((ch, data) => e.sender.send(ch, data), url, sha256, path.join(app.getPath('temp'), 'lumina-update'), app.getVersion());
    updateDl = { key, p };
    try {
      return await p;
    } finally {
      if (updateDl?.p === p) updateDl = null;
    }
  });
  ipcMain.handle('update:install', async (_e, file: string) => {
    const dir = path.join(app.getPath('temp'), 'lumina-update');
    if (path.dirname(path.resolve(file)) !== dir || !fs.existsSync(file)) throw new Error('Update file not found.');
    if (updateTest) {
      await fsp.writeFile(path.join(dir, 'installed.txt'), path.basename(file));
      return;
    }
    // Save everything first, so the new version starts with your login and settings, and stop the Aniyomi
    // bridge: its Java runtime lives in Lumina's folder and, left running, locked the files so the install failed.
    flushStore();
    await stopBridge().catch(() => {});
    if (updateTarget === 'windows-portable' && portableDir) {
      // Replace this very file, so the shortcut you use opens the new version: Windows lets a running .exe be
      // renamed (not overwritten), so the old one moves aside (deleted on the next start) and the new one takes its name.
      const self = process.env.PORTABLE_EXECUTABLE_FILE;
      let dest = path.join(portableDir, path.basename(file));
      if (self && fs.existsSync(self)) {
        const old = `${self}.old`;
        await fsp.rm(old, { force: true }).catch(() => {});
        try {
          await fsp.rename(self, old);
          dest = self;
        } catch {
          /* couldn't move it: the new version goes next to it instead */
        }
      }
      await fsp.copyFile(file, dest);
      spawn(dest, [], { detached: true, stdio: 'ignore', cwd: portableDir }).unref();
    } else if (updateTarget === 'windows') {
      // Install over the current copy; the installer shows its progress, starts Lumina again when it's done (or
      // the old copy, if it fails). Lumina only closes once the installer has said it's running (it writes
      // installing.lock first thing): before, a launch that failed closed Lumina and left nothing behind.
      const lock = path.join(dir, 'installing.lock');
      await fsp.rm(lock, { force: true }).catch(() => {});
      const started = async (ms: number) => {
        for (const end = Date.now() + ms; Date.now() < end; ) {
          if (fs.existsSync(lock)) return true;
          await new Promise((r) => setTimeout(r, 250));
        }
        return false;
      };
      const launch = (how: () => void) => {
        try {
          how();
        } catch {
          /* try the next way */
        }
      };
      // Install over the copy that is running, wherever it is: the installer's default folder is only right for
      // copies it installed itself, so an update of a copy elsewhere (an older installer's folder, a folder picked
      // at setup) went to the default folder and you kept opening the old version. /D= must come last, unquoted.
      const here = path.dirname(process.execPath);
      let target = '';
      try {
        const probe = path.join(here, `.lumina-write-test-${process.pid}`);
        fs.writeFileSync(probe, '');
        fs.rmSync(probe, { force: true });
        if (fs.existsSync(path.join(here, 'resources', 'app.asar'))) target = here;
      } catch {
        /* a folder we can't write to (Program Files): the installer's own folder is used */
      }
      const args = `/S /UPDATE${target ? ` /D=${target}` : ''}`;
      // First through Windows' own "start": the installer then runs apart from Lumina (not as its child), so
      // nothing that closes Lumina's process tree can take the installer down with it.
      launch(() => {
        const c = spawn('cmd.exe', ['/d', '/c', `start "" "${file}" ${args}`], { detached: true, stdio: 'ignore', cwd: dir, windowsHide: true, windowsVerbatimArguments: true });
        c.on('error', () => {});
        c.unref();
      });
      let ok = await started(12_000);
      if (!ok) {
        // Directly. Written out as-is (Node would quote "/D=C:\…" and the installer would ignore it), so the path is quoted by hand.
        launch(() => {
          const c = spawn(file, [args], { argv0: `"${file}"`, detached: true, stdio: 'ignore', cwd: dir, windowsVerbatimArguments: true });
          c.on('error', () => {});
          c.unref();
        });
        ok = await started(12_000);
      }
      if (!ok) {
        // Last resort: open the installer as if double-clicked; you finish it yourself.
        const err = await shell.openPath(file);
        ok = !err && (await started(15_000));
      }
      if (!ok) throw new Error(`The installer didn't start, so Lumina stayed open. You can run it yourself: ${file}`);
    } else {
      throw new Error('Automatic install is not supported on this system.');
    }
    setTimeout(() => app.quit(), 300);
  });

  ipcMain.handle('shell:open', (_e, url: string) => {
    if (/^https?:\/\//.test(url)) return shell.openExternal(url);
  });
}

// ───────────────────────── Window ─────────────────────────
function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#09080f',
    title: 'Lumina',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#f4f2ff', height: 44 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Minimised, Chromium slows the window's timers to about once a minute: device sync then looked
      // "last seen 1 min" on your other devices and changes waited. Keep them on time.
      backgroundThrottling: false,
    },
  });
  if (quietStart) showTray();
  else win.once('ready-to-show', () => win?.show());
  quietStart = false;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:') && !(DEV_URL && url.startsWith(DEV_URL))) e.preventDefault();
  });
  const w = win;
  for (const e of ['hide', 'show', 'minimize', 'restore'] as const) w.on(e as 'show', tellAway);
  // Started with the computer it goes straight to the tray, and was never "hidden".
  w.webContents.on('did-finish-load', () => void setTimeout(tellAway, 5000));
  let flushed = false;
  let waiting = false;
  w.on('close', (e) => {
    if (flushed || w.webContents.isDestroyed() || w.webContents.isCrashed()) return;
    e.preventDefault();
    // "Keep syncing after closing" (Settings): the window goes to the tray and Lumina stays on.
    if (!quitting && store.settings?.closeToTray) {
      showTray();
      w.hide();
      return;
    }
    // Let device sync leave the last changes on a relay first (a slow one can take a while); the window is already gone.
    if (waiting) return;
    waiting = true;
    w.hide();
    const go = () => {
      if (flushed) return;
      flushed = true;
      clearTimeout(timer);
      ipcMain.off('app:closing-done', go);
      w.off('show', stay);
      if (!w.isDestroyed()) w.close();
      if (quitting) app.quit();
    };
    // Lumina was opened again meanwhile: it stays.
    const stay = () => {
      if (quitting) return;
      waiting = false;
      clearTimeout(timer);
      ipcMain.off('app:closing-done', go);
    };
    w.once('show', stay);
    const timer = setTimeout(go, quitting ? 4000 : 10_000);
    ipcMain.on('app:closing-done', go);
    w.webContents.send('app:closing');
  });
  // Windows is shutting down or signing out: don't hold it up.
  w.on('session-end', () => ((flushed = true), flushStore()));
  win.on('closed', () => (win = null));
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(path.join(__dirname, '../dist/index.html'));
}

/** Started by Windows at sign-in: in the tray, without a window in your face. */
let quietStart = process.argv.includes('--hidden');
/** "Start with Windows" (Settings → Your devices). Only on a change: switched off in the Task Manager, it stays off. */
function startWithPc(on: boolean) {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  // The portable .exe unpacks itself somewhere else on every start: the file you keep is the one to open.
  const exe = process.env.PORTABLE_EXECUTABLE_FILE ?? process.execPath;
  app.setLoginItemSettings({ openAtLogin: on, path: exe, args: ['--hidden'], name: 'Lumina' });
}
/** Lumina is really quitting (from the tray, an update, the system), not just closing its window. */
let quitting = false;
let tray: Tray | null = null;
let locked = false;
/** Tells the window that nobody can see it: device sync and everything that moves then rest. */
function tellAway() {
  if (!win || win.isDestroyed()) return;
  win.webContents.send('app:away', { away: locked || win.isMinimized() || !win.isVisible(), battery: powerMonitor.isOnBatteryPower() });
}
void app.whenReady().then(() => {
  powerMonitor.on('lock-screen', () => ((locked = true), tellAway()));
  powerMonitor.on('unlock-screen', () => ((locked = false), tellAway()));
  powerMonitor.on('on-battery', tellAway);
  powerMonitor.on('on-ac', tellAway);
});
function openFromTray() {
  if (!win || win.isDestroyed()) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  tray?.destroy();
  tray = null;
}
/**
 * "Stream on Discord": Discord (like other screen sharing) lists open windows only. One in the tray or minimised isn't
 * offered, so Lumina's is put back on screen first, and Discord opened over it. False: Discord isn't installed.
 */
async function streamOnDiscord(): Promise<boolean> {
  openFromTray();
  const url = 'discord://-/';
  if (!app.getApplicationNameForProtocol(url)) return false;
  return shell.openExternal(url).then(() => true, () => false);
}
/**
 * A reminder while the window can't be seen. In the tray it's the tray's own balloon; minimised or behind other windows,
 * the taskbar button blinks and the message waits in the window.
 */
ipcMain.handle('app:tell', (_e, title: unknown, text: unknown, id: unknown) => {
  if (tray && process.platform === 'win32') {
    tray.removeAllListeners('balloon-click');
    tray.once('balloon-click', () => {
      openFromTray();
      if (Number(id) > 0) win?.webContents.send('app:title', Number(id));
    });
    tray.displayBalloon({ title: String(title).slice(0, 60), content: String(text).slice(0, 240), iconType: 'info', respectQuietTime: true });
  } else win?.flashFrame(true);
});
function showTray() {
  if (tray) return;
  const file = [path.join(process.resourcesPath ?? '', 'tray.png'), path.join(app.getAppPath(), 'build', 'icon.png')].find((p) => fs.existsSync(p));
  let icon = file ? nativeImage.createFromPath(file) : nativeImage.createEmpty();
  if (!icon.isEmpty()) icon = icon.resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('Lumina: syncing in the background');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open Lumina', click: openFromTray },
      { label: 'Stream on Discord', click: () => void streamOnDiscord() },
      { type: 'separator' },
      { label: 'Quit', click: () => app.quit() },
    ]),
  );
  tray.on('click', openFromTray);
}

/** An update installer is running right now (it writes this file while it works, see installer.nsi). */
function updateInstalling(): boolean {
  try {
    const st = fs.statSync(path.join(app.getPath('temp'), 'lumina-update', 'installing.lock'));
    return Date.now() - st.mtimeMs < 5 * 60_000; // older: an installer that crashed; ignore it
  } catch {
    return false;
  }
}

// One Lumina at a time: opening it again (it may be in the tray) brings back the one that's running. Two would
// write over each other's library.
const firstCopy = (!app.isPackaged && !!process.env.LUMINA_USER_DATA) || app.requestSingleInstanceLock();
if (!firstCopy) app.quit();
app.on('second-instance', (_e, argv) => void (argv.includes('--hidden') || openFromTray()));

app.whenReady().then(() => {
  if (!firstCopy) return;
  // Some routers and internet providers filter plain DNS for the public sync relays (broker.emqx.io and
  // broker.hivemq.com came back as "no such host" on a user's network while they worked everywhere else).
  // Names are looked up over encrypted DNS first (falling back to normal lookups), which gets past that.
  try {
    app.configureHostResolver({
      secureDnsMode: 'automatic',
      secureDnsServers: ['https://cloudflare-dns.com/dns-query', 'https://dns.google/dns-query'],
    });
  } catch {
    /* older Electron: plain lookups only */
  }
  // Opened while an update installs: don't start the old copy (it would offer the same update again and
  // keep its files locked, so the install fails). The installer opens Lumina itself when it's done.
  if (app.isPackaged && updateInstalling()) {
    if (!quietStart)
      dialog.showMessageBoxSync({
        type: 'info',
        title: 'Lumina',
        message: 'Lumina is updating',
        detail: 'Lumina opens again by itself as soon as the update has finished installing.',
      });
    app.quit();
    return;
  }
  loadStore();
  if (!Array.isArray(store.repos)) store.repos = [BUILTIN_REPO];
  // Downloads cut off by closing the app can't be resumed: mark them.
  for (const t of downloads()) {
    if (t.status === 'downloading' || t.status === 'queued') {
      t.status = 'error';
      t.error = 'Interrupted when the app closed';
    }
  }
  saveStore();

  protocol.handle('lumina-media', (req) =>
    handleMediaProtocol(req).catch((e) => new Response(String(e?.message ?? e), { status: 502 })),
  );

  // The way to AniList's lists and covers is open before the first of them is asked for: finding and greeting a server
  // took from half a second to three.
  session.defaultSession.preconnect({ url: 'https://graphql.anilist.co', numSockets: 1 });
  cfSession().preconnect({ url: 'https://s4.anilist.co', numSockets: 1 });

  // Leftovers of updates whose old copy was still locked at the time.
  void fsp
    .readdir(apkDir())
    .then((names) => Promise.all(names.filter((n) => n.endsWith('.old')).map((n) => fsp.rm(path.join(apkDir(), n), { force: true }).catch(() => {}))))
    .catch(() => {});
  cfSession().setUserAgent(BROWSER_UA);
  cfSession().webRequest.onBeforeSendHeaders(sendOrigin);
  session.defaultSession.webRequest.onBeforeSendHeaders((details, cb) => {
    const h = details.requestHeaders;
    // YouTube embeds (trailer previews) refuse to play without a Referer.
    if (/^https:\/\/www\.youtube(-nocookie)?\.com\//.test(details.url)) h['Referer'] = 'https://lumina.app/';
    // MangaDex covers: browser user agents get a bot challenge; an app identifying itself gets the image.
    if (/^https:\/\/uploads\.mangadex\.org\/covers\//.test(details.url)) {
      h['User-Agent'] = `Lumina/${app.getVersion()}`;
      for (const k of Object.keys(h)) if (/^(referer|origin)$/i.test(k)) delete h[k];
    }
    // Extension Origin headers, sent under another name by mediaFetch (see there).
    const key = Object.keys(h).find((k) => k.toLowerCase() === ORIGIN_HEADER.toLowerCase());
    if (key) {
      h['Origin'] = h[key];
      delete h[key];
    }
    cb({ requestHeaders: h });
  });

  registerIpc();
  // Dev only: LUMINA_CF_TEST=url1,url2 fetches each URL through the Cloudflare path, prints the outcome, quits.
  if (!app.isPackaged && process.env.LUMINA_CF_TEST) return void runCfSelfTest(process.env.LUMINA_CF_TEST.split(','));
  createWindow();
  // Dev only: LUMINA_CF_EXT=url1,url2 makes the requests an extension would (through the bridge's fetch), then quits.
  if (!app.isPackaged && process.env.LUMINA_CF_EXT) {
    win?.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        for (const u of process.env.LUMINA_CF_EXT!.split(',')) {
          const t0 = Date.now();
          try {
            const r = (await browserFetchForExtension({ url: u, method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36', Referer: 'https://nhentai.com/' }, cookies: [{ name: 'cf_clearance', value: 'stale-from-java', domain: '.nhentai.com', path: '/' }] })) as any;
            const body = Buffer.from(String(r.body ?? ''), 'base64');
            const text = body.toString('utf8');
            const imgs = [...text.matchAll(/https?:\/\/[a-z0-9.-]*nhentai[^"' ]+\.(?:jpg|jpeg|png|webp)/gi)].map((m) => m[0]);
            if (process.env.LUMINA_CF_EXT_DUMP) fs.writeFileSync(process.env.LUMINA_CF_EXT_DUMP, text);
            console.log('[cf-ext]', u, '->', r.status, body.length + ' bytes', 'title=' + JSON.stringify((text.match(/<title>([^<]*)/) || [])[1] || ''), imgs.length ? 'img=' + imgs[0] : '', Date.now() - t0 + 'ms');
          } catch (e) {
            console.log('[cf-ext]', u, 'FAILED', (e as Error).message);
          }
        }
        app.quit();
      }, 3000),
    );
  }
  // Dev only: LUMINA_CF_TRY=url opens Lumina, runs that site's check (in-app if it wants a click), then reports.
  if (!app.isPackaged && process.env.LUMINA_CF_TRY) {
    const u = process.env.LUMINA_CF_TRY;
    win?.webContents.once('did-finish-load', () =>
      setTimeout(async () => {
        const t0 = Date.now();
        try {
          await solveCloudflare(u, BROWSER_UA);
          const r = await cfFetch(u, {});
          console.log(`[cf-try] passed in ${Math.round((Date.now() - t0) / 1000)}s; then Lumina's own request: ${r.status} ua=${uaFor(u).slice(-40)}`);
        } catch (e) {
          console.log('[cf-try] failed:', (e as Error).message);
        }
      }, 3000),
    );
  }
  // Warm up the extension bridge (Java start-up takes a few seconds) once the window is up, so the
  // first search or episode from an APK extension doesn't wait for it.
  if (Object.values((store.installed ?? {}) as Record<string, ExtMeta>).some((m) => m.apk)) {
    const begin = () => void startBridge().then(() => setTimeout(() => void makeQuickStart().catch(() => {}), 60_000), () => {});
    if (win) win.webContents.once('did-finish-load', begin);
    else begin();
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
  flushStore();
});
// Closing the window, or Windows shutting down / logging off, saves right away (not 300 ms later).
app.on('browser-window-created', (_e, w) => w.on('close', flushStore));
void app.whenReady().then(() => powerMonitor.on('shutdown', flushStore));
app.on('will-quit', () => {
  bridge?.kill();
  quickMaker?.kill();
});
// A portable update leaves the previous .exe renamed to *.old: tidy it up once the new one runs.
if (process.env.PORTABLE_EXECUTABLE_FILE) {
  setTimeout(() => fs.rm(`${process.env.PORTABLE_EXECUTABLE_FILE}.old`, { force: true }, () => {}), 15_000);
}
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
