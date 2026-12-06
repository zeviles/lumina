import { app, BrowserWindow, ipcMain, protocol, net, session, shell, utilityProcess, type UtilityProcess } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import crypto from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import type { DownloadRequest, DownloadTask, ExtMeta, ExtStream, RepoResult } from '../src/types';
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
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/tree\/([^/]+)(\/.*)?)?\/?$/.exec(u);
  if (gh) {
    const [, owner, repo, branch = 'HEAD', sub = ''] = gh;
    return `https://raw.githubusercontent.com/${owner}/${repo.replace(/\.git$/, '')}/${branch}${sub.replace(/\/$/, '')}/index.json`;
  }
  if (u.endsWith('/')) return u + 'index.json';
  return u;
}

async function readText(url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<string> {
  if (url.startsWith('file:')) return fsp.readFile(fileURLToPath(url), 'utf8');
  const r = await mediaFetch(url, headers, { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.text();
}

async function fetchRepo(url: string): Promise<RepoResult> {
  try {
    const idx = resolveRepoUrl(url);
    const data = JSON.parse(await readText(idx));
    const name = String(data.name || url);
    const extensions: ExtMeta[] = (Array.isArray(data.extensions) ? data.extensions : [])
      .filter((x: any) => x && x.id && x.script)
      .map((x: any) => ({
        id: String(x.id),
        name: String(x.name || x.id),
        version: String(x.version || '1.0.0'),
        lang: String(x.lang || 'all'),
        nsfw: Boolean(x.nsfw),
        icon: x.icon ? new URL(x.icon, idx).href : undefined,
        description: x.description ? String(x.description) : undefined,
        script: new URL(x.script, idx).href,
        repo: url,
        repoName: name,
      }));
    return { url, name, extensions };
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

function callExtension(id: string, method: string, args: unknown[], ctx: Record<string, unknown>) {
  const meta = store.installed?.[id];
  if (!meta) return Promise.reject(new Error(`Extension "${id}" is not installed`));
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

async function runDownload(task: DownloadTask, stream: ExtStream) {
  const ac = new AbortController();
  active.set(task.id, ac);
  const dir = path.join(dlDir(), task.id);
  const headers = stream.headers ?? {};
  await acquireSlot();
  try {
    if (ac.signal.aborted) throw new Error('canceled');
    await fsp.mkdir(dir, { recursive: true });
    task.status = 'downloading';
    pushTask(task, true);
    if (stream.type === 'mp4') {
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
function anilistLogin(clientId: string): Promise<string> {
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

// ───────────────────────── IPC ─────────────────────────
function registerIpc() {
  ipcMain.handle('store:getAll', () => store);
  ipcMain.handle('store:set', (_e, key: string, value: unknown) => {
    store[key] = value;
    saveStore();
  });

  ipcMain.handle('anilist:login', (_e, clientId: string) => anilistLogin(String(clientId).trim()));
  ipcMain.handle('anilist:logout', async () => {
    await session.fromPartition('persist:anilist').clearStorageData();
  });

  ipcMain.handle('repos:fetch', (_e, urls: string[]) => Promise.all(urls.map(fetchRepo)));

  ipcMain.handle('ext:install', async (_e, meta: ExtMeta) => {
    if (!/^[\w.-]+$/.test(meta.id)) throw new Error('Invalid extension id');
    const code = await readText(meta.script);
    await fsp.mkdir(extDir(), { recursive: true });
    await fsp.writeFile(path.join(extDir(), `${meta.id}.js`), code);
    store.installed = { ...(store.installed ?? {}), [meta.id]: { ...meta, installedAt: Date.now() } };
    saveStore();
    return store.installed;
  });
  ipcMain.handle('ext:uninstall', async (_e, id: string) => {
    if (!/^[\w.-]+$/.test(id)) throw new Error('Invalid extension id');
    await fsp.rm(path.join(extDir(), `${id}.js`), { force: true });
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
      title: req.title,
      episode: req.episode,
      episodeTitle: req.episodeTitle,
      cover: req.cover,
      audio: req.audio,
      totalEpisodes: req.totalEpisodes,
      kind: req.stream.type,
      status: 'queued',
      progress: 0,
      bytes: 0,
      subtitles: [],
      createdAt: Date.now(),
    };
    store.downloads = [task, ...downloads()];
    saveStore();
    void runDownload(task, req.stream);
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
    backgroundColor: '#07060f',
    title: 'Lumina',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#f4f2ff', height: 44 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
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
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
