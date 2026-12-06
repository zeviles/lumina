import { app, BrowserWindow, dialog, ipcMain, protocol, net, safeStorage, session, shell, utilityProcess, type UtilityProcess } from 'electron';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { DownloadRequest, DownloadTask, ExtMeta, ExtPageImage, ExtStream, RepoResult } from '../src/types';
import { indexCandidates, loadRepo, resolveRemoteRepoUrl } from '../src/lib/repoParse';
import { bestVariant, rewritePlaylist, srtToVtt } from './hls';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lumina-media',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, bypassCSP: true },
  },
]);

const DEV_URL = process.env.LUMINA_DEV_URL;
let win: BrowserWindow | null = null;

const userDir = () => app.getPath('userData');
const extDir = () => path.join(userDir(), 'extensions');
const dlDir = () => path.join(userDir(), 'downloads');
const storeFile = () => path.join(userDir(), 'lumina.json');

// ───────────────────────── Persistent store ─────────────────────────
let store: Record<string, any> = {};
let saveTimer: NodeJS.Timeout | undefined;

function loadStore() {
  try {
    store = JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
  } catch {
    store = {};
  }
}
function saveStore() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fsp.writeFile(storeFile(), JSON.stringify(store)).catch((e) => console.error('store save failed', e));
  }, 300);
}
function flushStore() {
  clearTimeout(saveTimer);
  try {
    fs.writeFileSync(storeFile(), JSON.stringify(store));
  } catch (e) {
    console.error(e);
  }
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
    const p = u.endsWith('.json') ? u : path.join(u, 'index.json');
    return pathToFileURL(p).href;
  }
  return resolveRemoteRepoUrl(u);
}

async function readText(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  if (url.startsWith('file:')) return fsp.readFile(fileURLToPath(url), 'utf8');
  const r = await mediaFetch(url, headers, { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.text();
}

async function fetchRepo(url: string): Promise<RepoResult> {
  try {
    return await loadRepo(indexCandidates(resolveRepoUrl(url)), (u) => readText(u), url);
  } catch (e: any) {
    return { url, name: url, error: String(e?.message ?? e), extensions: [] };
  }
}

// ───────────────────────── Extension host ─────────────────────────
let host: UtilityProcess | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function getHost(): UtilityProcess {
  if (host) return host;
  const h = utilityProcess.fork(path.join(__dirname, 'extHost.js'), [], { serviceName: 'Lumina Extensions' });
  h.on('message', (m: { reqId: number; ok: boolean; result?: unknown; error?: string }) => {
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
  });
  h.on('exit', () => {
    if (host === h) host = null;
    for (const p of pending.values()) p.reject(new Error('The extension host stopped unexpectedly'));
    pending.clear();
  });
  host = h;
  return h;
}

// ───────────────────────── Aniyomi APK bridge ─────────────────────────
// Aniyomi extensions are Android APKs. On PC they run in a Java process (aniyomi-bridge/): it converts
// each APK's dex code to a jar and answers Lumina-shaped JSON, one request/reply per line on stdin/stdout.
const apkDir = () => path.join(extDir(), 'apk');
const apkFile = (id: string) => path.join(apkDir(), `${id}.apk`);
const APK_METHODS = ['getPopular', 'getLatest', 'search', 'getFilters', 'getDetails', 'getEpisodes', 'getStreams'];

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

function startBridge(): Promise<void> {
  if (bridge && bridgeReady) return bridgeReady;
  const cwd = path.join(userDir(), 'aniyomi');
  fs.mkdirSync(cwd, { recursive: true });
  // dex2jar output has no stack-map frames, so the JVM's verifier rejects it: skip verification for
  // app classes (the JDK's own classes are still verified). Never let Playwright download a browser.
  const args = ['-XX:+UnlockDiagnosticVMOptions', '-XX:-BytecodeVerificationRemote', '-Xmx512m', '-Dfile.encoding=UTF-8', '-jar', bridgeJar()];
  const env = { ...process.env, PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' };
  const p = spawn(javaExe(), args, { cwd, env, windowsHide: true });
  bridge = p;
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
        let m: { id: number; ok: boolean; result?: unknown; error?: string };
        try {
          m = JSON.parse(line);
        } catch {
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
    });
    p.on('exit', (code) => {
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
    const timer = setTimeout(() => {
      if (bridgePending.delete(id)) reject(new Error('The extension took too long to respond'));
    }, timeoutMs);
    bridgePending.set(id, {
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    bridge!.stdin.write(JSON.stringify({ ...req, id }) + '\n');
  });
}

async function fetchToFile(url: string, dest: string) {
  if (url.startsWith('file:')) {
    await fsp.copyFile(fileURLToPath(url), dest);
    return;
  }
  const r = await mediaFetch(url, {}, {});
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status} for ${url}`);
  const tmp = `${dest}.part`;
  await pipeline(Readable.fromWeb(r.body as any), fs.createWriteStream(tmp));
  await fsp.rename(tmp, dest);
}

function callApkExtension(meta: ExtMeta, method: string, args: unknown[]) {
  if (method === '__methods') return Promise.resolve(APK_METHODS);
  if (method === '__settings') return Promise.resolve([]);
  if (!APK_METHODS.includes(method)) return Promise.reject(new Error(`Aniyomi extensions don't implement ${method}()`));
  return bridgeCall({ op: 'call', apk: apkFile(meta.id), lang: meta.lang, method, args: args ?? [] });
}

function callExtension(id: string, method: string, args: unknown[], ctx: Record<string, unknown>) {
  const meta = store.installed?.[id];
  if (!meta) return Promise.reject(new Error(`Extension "${id}" is not installed`));
  if (meta.apk === 'Aniyomi') return callApkExtension(meta, method, args);
  const file = path.join(extDir(), `${id}.js`);
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.delete(reqId)) reject(new Error(`${meta.name} took too long to respond`));
    }, 45_000);
    pending.set(reqId, {
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    getHost().postMessage({ reqId, file, method, args, ctx: { ...ctx, settings: store.extSettings?.[id] ?? {} } });
  });
}

// ───────────────────────── Stream proxy (adds headers, fixes CORS) ─────────────────────────
/** net.fetch with extension headers. Referer only survives with an explicit unsafe-url policy. */
function mediaFetch(url: string, headers: Record<string, string> = {}, init: RequestInit & { bypassCustomProtocolHandlers?: boolean } = {}) {
  return net.fetch(url, { ...init, headers, referrerPolicy: 'unsafe-url' });
}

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

async function handleMediaProtocol(req: Request): Promise<Response> {
  const u = new URL(req.url);
  if (u.host === 'proxy') {
    const target = u.searchParams.get('u') || '';
    const key = u.searchParams.get('k') || '0';
    if (!/^https?:\/\//.test(target)) return new Response('Bad target', { status: 400 });
    const headers: Record<string, string> = { ...(headerSets.get(key) ?? {}) };
    const range = req.headers.get('range');
    if (range) headers['Range'] = range;
    const r = await mediaFetch(target, headers, { bypassCustomProtocolHandlers: true });
    const out = passHeaders(r.headers);
    const ct = r.headers.get('content-type') || '';
    if (/mpegurl/i.test(ct) || /\.m3u8(\?|$)/i.test(target)) {
      const text = await r.text();
      const body = rewritePlaylist(text, r.url || target, (abs) => proxyUrl(abs, key));
      out.set('content-type', 'application/vnd.apple.mpegurl');
      out.delete('content-length');
      return new Response(body, { status: r.status, headers: out });
    }
    return new Response(r.body, { status: r.status, headers: out });
  }
  if (u.host === 'dl') {
    const root = path.resolve(dlDir());
    const p = path.resolve(root, decodeURIComponent(u.pathname).replace(/^\/+/, ''));
    if (!p.startsWith(root + path.sep)) return new Response('Forbidden', { status: 403 });
    const r = await net.fetch(pathToFileURL(p).href, { headers: req.headers });
    return new Response(r.body, { status: r.status, headers: passHeaders(r.headers) });
  }
  return new Response('Not found', { status: 404 });
}

// ───────────────────────── Downloads ─────────────────────────
const active = new Map<string, AbortController>();
const MAX_PARALLEL_DOWNLOADS = 2;
let running = 0;
const waiters: (() => void)[] = [];
async function acquireSlot() {
  while (running >= MAX_PARALLEL_DOWNLOADS) await new Promise<void>((r) => waiters.push(r));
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

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function downloadFile(
  url: string,
  dest: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  onProgress?: (received: number, total: number) => void,
): Promise<number> {
  const r = await mediaFetch(url, headers, { signal });
  if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
  const total = Number(r.headers.get('content-length')) || 0;
  const out = fs.createWriteStream(dest);
  let received = 0;
  const reader = r.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.length;
      if (!out.write(value)) await new Promise((res) => out.once('drain', res));
      onProgress?.(received, total);
    }
  } finally {
    await new Promise((res) => out.end(res));
  }
  return received;
}

async function downloadHls(task: DownloadTask, url: string, headers: Record<string, string>, dir: string, signal: AbortSignal) {
  let base = url;
  let text = await readText(url, headers, signal);
  const variant = bestVariant(text, url);
  if (variant) {
    base = variant;
    text = await readText(base, headers, signal);
  }
  const jobs: { url: string; file: string }[] = [];
  const seen = new Map<string, string>();
  let n = 0;
  const playlist = rewritePlaylist(text, base, (abs, kind) => {
    const known = seen.get(abs);
    if (known) return known;
    const ext = /\.(\w{1,5})$/.exec(new URL(abs).pathname)?.[1] ?? 'bin';
    const file = `${kind}${n++}.${ext}`;
    seen.set(abs, file);
    jobs.push({ url: abs, file });
    return file;
  });
  if (!jobs.length) throw new Error('Playlist has no segments');

  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      for (let attempt = 0; ; attempt++) {
        try {
          task.bytes += await downloadFile(job.url, path.join(dir, job.file), headers, signal);
          break;
        } catch (e) {
          if (signal.aborted || attempt >= 3) throw e;
          await sleep(800 * (attempt + 1));
        }
      }
      done++;
      task.progress = done / jobs.length;
      pushTask(task);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  await fsp.writeFile(path.join(dir, 'index.m3u8'), playlist);
}

async function downloadPages(task: DownloadTask, pages: ExtPageImage[], dir: string, signal: AbortSignal) {
  if (!pages.length) throw new Error('This chapter has no pages');
  const files: string[] = new Array(pages.length);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < pages.length) {
      const i = next++;
      const pg = pages[i];
      const ext = (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.exec(pg.url)?.[1] ?? 'jpg').toLowerCase();
      const file = `p${String(i + 1).padStart(4, '0')}.${ext}`;
      for (let attempt = 0; ; attempt++) {
        try {
          task.bytes += await downloadFile(pg.url, path.join(dir, file), pg.headers ?? {}, signal);
          break;
        } catch (e) {
          if (signal.aborted || attempt >= 3) throw e;
          await sleep(800 * (attempt + 1));
        }
      }
      files[i] = file;
      done++;
      task.progress = done / pages.length;
      pushTask(task);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  task.pages = files;
}

async function runDownload(task: DownloadTask, req: DownloadRequest) {
  const ac = new AbortController();
  active.set(task.id, ac);
  const dir = path.join(dlDir(), task.id);
  const stream = req.stream ?? ({ url: '', type: 'mp4' } as ExtStream);
  const headers = stream.headers ?? {};
  await acquireSlot();
  try {
    if (ac.signal.aborted) throw new Error('canceled');
    await fsp.mkdir(dir, { recursive: true });
    task.status = 'downloading';
    pushTask(task, true);
    if (req.pages) {
      await downloadPages(task, req.pages, dir, ac.signal);
    } else if (stream.type === 'mp4') {
      const ext = (/\.(mkv|webm|mp4|m4v)(\?|$)/i.exec(stream.url)?.[1] ?? 'mp4').toLowerCase();
      const file = `video.${ext}`;
      await downloadFile(stream.url, path.join(dir, file), headers, ac.signal, (rec, total) => {
        task.bytes = rec;
        task.progress = total ? rec / total : 0;
        pushTask(task);
      });
      task.entry = file;
    } else {
      await downloadHls(task, stream.url, headers, dir, ac.signal);
      task.entry = 'index.m3u8';
    }
    if (!req.pages) {
    for (const [i, sub] of (stream.subtitles ?? []).entries()) {
      try {
        let text = await readText(sub.url, headers, ac.signal);
        if (!text.trimStart().startsWith('WEBVTT')) text = srtToVtt(text);
        const file = `sub${i}.vtt`;
        await fsp.writeFile(path.join(dir, file), text);
        task.subtitles.push({ file, label: sub.label, lang: sub.lang });
      } catch {
        /* a missing subtitle should not fail the download */
      }
    }
    }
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
  ipcMain.handle('store:getAll', () => ({ ...store, auth: openAuth(store.auth) }));
  ipcMain.handle('store:set', (_e, key: string, value: unknown) => {
    store[key] = key === 'auth' ? sealAuth(value) : value;
    saveStore();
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
  ipcMain.handle('anilist:logout', async () => {
    await session.fromPartition('persist:anilist').clearStorageData();
  });

  ipcMain.handle('repos:fetch', (_e, urls: string[]) => Promise.all(urls.map(fetchRepo)));

  ipcMain.handle('ext:install', async (_e, meta: ExtMeta) => {
    if (!/^[\w.-]+$/.test(meta.id)) throw new Error('Invalid extension id');
    if (meta.apk === 'Aniyomi') {
      if (!/^https?:|^file:/.test(meta.script)) throw new Error('Invalid APK link');
      await fsp.mkdir(apkDir(), { recursive: true });
      const dest = apkFile(meta.id);
      const tmp = path.join(apkDir(), `${meta.id}.new.apk`);
      await fetchToFile(meta.script, tmp);
      if (meta.sha256) {
        const got = crypto.createHash('sha256').update(await fsp.readFile(tmp)).digest('hex');
        if (got !== meta.sha256.toLowerCase()) {
          await fsp.rm(tmp, { force: true });
          throw new Error('the download does not match the checksum in the repository');
        }
      }
      // Load it once in the bridge to check it really is an Aniyomi extension (and convert it now).
      try {
        await bridgeCall({ op: 'info', apk: tmp }, 180_000);
      } catch (e) {
        await fsp.rm(tmp, { force: true });
        await fsp.rm(tmp.replace(/\.apk$/, '.jar'), { force: true });
        throw e;
      }
      await bridgeCall({ op: 'unload', apk: tmp }).catch(() => {});
      await bridgeCall({ op: 'unload', apk: dest }).catch(() => {});
      await fsp.rename(tmp, dest);
      await fsp.rm(path.join(apkDir(), `${meta.id}.jar`), { force: true });
      // The jar was converted after the APK was saved, so it stays newer and the bridge reuses it.
      await fsp.rename(tmp.replace(/\.apk$/, '.jar'), path.join(apkDir(), `${meta.id}.jar`)).catch(() => {});
      store.installed = { ...(store.installed ?? {}), [meta.id]: { ...meta, installedAt: Date.now() } };
      saveStore();
      return store.installed;
    }
    if (meta.apk) throw new Error(`it's an Android APK plugin that only runs inside ${meta.apk}`);
    const code = await readText(meta.script);
    if (meta.sha256) {
      const got = crypto.createHash('sha256').update(code, 'utf8').digest('hex');
      if (got !== meta.sha256.toLowerCase()) {
        throw new Error('the download does not match the checksum in the repository (the file may have been tampered with)');
      }
    }
    await fsp.mkdir(extDir(), { recursive: true });
    await fsp.writeFile(path.join(extDir(), `${meta.id}.js`), code);
    store.installed = { ...(store.installed ?? {}), [meta.id]: { ...meta, installedAt: Date.now() } };
    saveStore();
    return store.installed;
  });
  ipcMain.handle('ext:uninstall', async (_e, id: string) => {
    if (!/^[\w.-]+$/.test(id)) throw new Error('Invalid extension id');
    await fsp.rm(path.join(extDir(), `${id}.js`), { force: true });
    if (store.installed?.[id]?.apk) {
      await bridgeCall({ op: 'unload', apk: apkFile(id) }).catch(() => {});
      await fsp.rm(apkFile(id), { force: true });
      await fsp.rm(path.join(apkDir(), `${id}.jar`), { force: true });
    }
    const next = { ...(store.installed ?? {}) };
    delete next[id];
    store.installed = next;
    saveStore();
    return store.installed;
  });
  ipcMain.handle('ext:call', (_e, id: string, method: string, args: unknown[], ctx: Record<string, unknown>) =>
    callExtension(id, method, args, ctx),
  );

  ipcMain.handle('net:register', (_e, headers: Record<string, string>) => {
    const clean = Object.fromEntries(Object.entries(headers ?? {}).map(([k, v]) => [String(k), String(v)]));
    if (!Object.keys(clean).length) return '0';
    const key = crypto.createHash('sha1').update(JSON.stringify(clean)).digest('hex').slice(0, 12);
    headerSets.set(key, clean);
    return key;
  });

  ipcMain.handle('dl:list', () => downloads());
  ipcMain.handle('dl:start', (_e, req: DownloadRequest) => {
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
    };
    store.downloads = [task, ...downloads()];
    saveStore();
    void runDownload(task, req);
    return task;
  });
  ipcMain.handle('dl:cancel', (_e, id: string) => {
    active.get(id)?.abort();
  });
  ipcMain.handle('dl:remove', async (_e, id: string) => {
    active.get(id)?.abort();
    store.downloads = downloads().filter((t) => t.id !== id);
    saveStore();
    if (/^[\w-]+$/.test(id)) await fsp.rm(path.join(dlDir(), id), { recursive: true, force: true });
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
    e.returnValue = { target: updateTarget, canInstall: updateTest || (process.platform === 'win32' && app.isPackaged) };
  });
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
  ipcMain.handle('update:download', async (e, url: string, sha256?: string) => {
    if (!/^https?:\/\//.test(url)) throw new Error('Bad download link.');
    const dir = path.join(app.getPath('temp'), 'lumina-update');
    await fsp.rm(dir, { recursive: true, force: true });
    await fsp.mkdir(dir, { recursive: true });
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'Lumina-update.exe').replace(/[^\w.-]/g, '_');
    const file = path.join(dir, name);
    const r = await net.fetch(url, { headers: { 'User-Agent': `Lumina/${app.getVersion()}` } });
    if (!r.ok || !r.body) throw new Error(`Download failed (${r.status}).`);
    const total = Number(r.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha256');
    let received = 0;
    let last = 0;
    const body = Readable.fromWeb(r.body as any);
    body.on('data', (chunk: Buffer) => {
      hash.update(chunk);
      received += chunk.length;
      if (Date.now() - last > 150) {
        last = Date.now();
        e.sender.send('update:progress', { received, total });
      }
    });
    await pipeline(body, fs.createWriteStream(file));
    e.sender.send('update:progress', { received, total: total || received });
    const digest = hash.digest('hex');
    if (sha256 && digest !== sha256.toLowerCase()) {
      await fsp.rm(file, { force: true });
      throw new Error('The downloaded update is damaged or was changed (checksum mismatch). Nothing was installed.');
    }
    return file;
  });
  ipcMain.handle('update:install', async (_e, file: string) => {
    const dir = path.join(app.getPath('temp'), 'lumina-update');
    if (path.dirname(path.resolve(file)) !== dir || !fs.existsSync(file)) throw new Error('Update file not found.');
    if (updateTest) {
      await fsp.writeFile(path.join(dir, 'installed.txt'), path.basename(file));
      return;
    }
    if (updateTarget === 'windows-portable' && portableDir) {
      // Put the new portable build next to the old one and start it.
      const dest = path.join(portableDir, path.basename(file));
      await fsp.copyFile(file, dest);
      spawn(dest, [], { detached: true, stdio: 'ignore' }).unref();
    } else if (updateTarget === 'windows') {
      // Silent install over the current copy; the installer starts Lumina again when it's done.
      spawn(file, ['/S', '/UPDATE'], { detached: true, stdio: 'ignore' }).unref();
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
type WindowEffect = 'none' | 'acrylic' | 'mica';
function windowEffectOptions(effect: WindowEffect): Electron.BrowserWindowConstructorOptions {
  if (effect === 'none') return {};
  if (process.platform === 'win32') return { backgroundMaterial: effect, backgroundColor: '#00000000' };
  if (process.platform === 'darwin') return { vibrancy: 'under-window', visualEffectState: 'active', backgroundColor: '#00000000' };
  return { transparent: true, backgroundColor: '#00000000' };
}

function createWindow() {
  const effect: WindowEffect = ['acrylic', 'mica'].includes(store.settings?.windowEffect) ? store.settings.windowEffect : 'none';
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
      additionalArguments: [`--lumina-effect=${effect}`],
    },
    ...windowEffectOptions(effect),
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file:') && !(DEV_URL && url.startsWith(DEV_URL))) e.preventDefault();
  });
  win.on('closed', () => (win = null));
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(path.join(__dirname, '../dist/index.html'));
}

app.whenReady().then(() => {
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

  // YouTube embeds (trailer previews) refuse to play without a Referer.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['https://www.youtube-nocookie.com/*', 'https://www.youtube.com/*'] },
    (details, cb) => {
      details.requestHeaders['Referer'] = 'https://lumina.app/';
      cb({ requestHeaders: details.requestHeaders });
    },
  );

  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', flushStore);
app.on('will-quit', () => bridge?.kill());
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
