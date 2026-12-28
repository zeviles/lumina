// Android WebViews for APK extensions, as hidden windows of Lumina's own browser engine.
//
// An extension running in the Java bridge creates an android.webkit.WebView; the bridge's HostWebView asks
// Lumina (wv.open, wv.load, wv.loadData, wv.iface, wv.eval, wv.stop, wv.destroy) and Lumina reports back
// page events and, when the extension's WebViewClient wants them, each request (to block, replace or watch
// it) and calls to its JavaScript interfaces. See aniyomi-bridge/anitester/.../bridge/HostWebView.kt.
import { app, BrowserWindow, ipcMain, session } from 'electron';
import fs from 'node:fs';
import path from 'node:path';

type Hooks = { intercept: boolean; noImages: boolean; ua: string };
type View = {
  id: number;
  win: BrowserWindow;
  ses: Electron.Session;
  ifaces: Record<string, string[]>;
  hooks: Hooks;
  timer: NodeJS.Timeout;
  /** What the one before it left in the shared session is gone. */
  clean: Promise<unknown>;
};

/** Longest a WebView may live: extensions that forget destroy() don't leave windows behind. */
const MAX_LIFE_MS = 5 * 60_000;
/** Statuses whose responses may not carry a body. */
const NULL_BODY = new Set([101, 103, 204, 205, 304]);
const IMAGE_URL = /\.(png|jpe?g|gif|webp|avif|svg|ico|bmp)(\?|#|$)/i;

const views = new Map<number, View>();
const byContents = new Map<number, View>();
const byPartition = new Map<string, View>();
const handled = new Set<string>();
const pending = new Map<number, (v: any) => void>();
let seq = 0;

let write: ((o: object) => void) | null = null;
let defaultUa = '';
let clearanceCookies: (url: string) => Promise<Electron.Cookie[]> = async () => [];

export function initWebViews(opts: {
  write: (o: object) => void;
  userAgent: string;
  clearanceCookies: (url: string) => Promise<Electron.Cookie[]>;
}) {
  write = opts.write;
  defaultUa = opts.userAgent;
  clearanceCookies = opts.clearanceCookies;
}

/** The bridge answered a "request" or "js" event. */
export function webViewReply(n: number, result: unknown) {
  const done = pending.get(n);
  pending.delete(n);
  done?.(result);
}

export function closeAllWebViews() {
  for (const v of [...views.values()]) destroy(v);
  for (const done of pending.values()) done(null);
  pending.clear();
}

function ask(v: View, ev: string, data: object, timeoutMs: number): Promise<any> {
  if (!write) return Promise.resolve(null);
  const n = ++seq;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(n);
      resolve(null);
    }, timeoutMs);
    pending.set(n, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    write!({ wv: v.id, ev, n, ...data });
  });
}

const debug = (...a: unknown[]) => {
  if (process.env.LUMINA_BRIDGE_DEBUG === '1') console.log('[webview]', ...a);
};

function tell(v: View, ev: string, data: object) {
  debug(v.id, ev, JSON.stringify(data).slice(0, 200));
  if (views.get(v.id) === v) write?.({ wv: v.id, ev, ...data });
}

// ── JavaScript interfaces: exposed to pages by a preload, calls answered synchronously as on Android ──
const PRELOAD = `
const { contextBridge, ipcRenderer } = require('electron');
let ifaces = {};
try { ifaces = ipcRenderer.sendSync('lumina-wv:ifaces') || {}; } catch {}
for (const [name, methods] of Object.entries(ifaces)) {
  const api = {};
  for (const m of methods) api[m] = (...args) => ipcRenderer.sendSync('lumina-wv:js', name, m, args.map((a) => (a === undefined ? null : a)));
  try { contextBridge.exposeInMainWorld(name, api); } catch {}
}
`;
let preloadFile = '';
function preloadPath(): string {
  if (preloadFile) return preloadFile;
  preloadFile = path.join(app.getPath('userData'), 'webview-preload.js');
  fs.writeFileSync(preloadFile, PRELOAD);
  return preloadFile;
}

let ipcReady = false;
function ensureIpc() {
  if (ipcReady) return;
  ipcReady = true;
  ipcMain.on('lumina-wv:ifaces', (e) => {
    e.returnValue = byContents.get(e.sender.id)?.ifaces ?? {};
  });
  ipcMain.on('lumina-wv:js', async (e, name: string, method: string, args: unknown[]) => {
    const v = byContents.get(e.sender.id);
    if (!v) {
      e.returnValue = null;
      return;
    }
    debug(v.id, 'js', name, method, JSON.stringify(args).slice(0, 300));
    const r = await ask(v, 'js', { name, method, args }, 30_000);
    e.returnValue = r?.value ?? null;
  });
}

// ── Requests: watched through Chromium's request hooks, so the page's own requests go out untouched ──
// (answering them from the main process instead changes them enough for some sites to refuse them).
// The extension's WebViewClient sees each one; it can let it through, block it, or answer it itself:
// an answer with content is served as a data: URL, an empty one blocks the request.
function installHandler(partition: string, ses: Electron.Session) {
  if (handled.has(partition)) return;
  handled.add(partition);
  ses.webRequest.onBeforeRequest(async (details, callback) => {
    const v = byPartition.get(partition);
    if (!v || !/^https?:/i.test(details.url)) return callback({});
    if (v.hooks.noImages && (details.resourceType === 'image' || IMAGE_URL.test(details.url))) return callback({ cancel: true });
    if (!v.hooks.intercept) return callback({});
    const main = details.resourceType === 'mainFrame';
    const headers: Record<string, string> = {};
    if (details.referrer) headers.Referer = details.referrer;
    const r = await ask(v, 'request', { url: details.url, method: details.method, headers, main, nav: main }, 20_000);
    debug(v.id, 'request', details.url.slice(0, 120), r?.action);
    if (r?.action === 'abort') return callback({ cancel: true });
    if (r?.action === 'fulfill') {
      const status = Number(r.status) || 200;
      const body = String(r.body ?? '');
      if (!body || NULL_BODY.has(status) || status >= 400) return callback({ cancel: true });
      const mime = String(r.mime || 'application/octet-stream').split(';')[0];
      return callback({ redirectURL: `data:${mime};base64,${body}` });
    }
    callback({});
  });
}

async function setCookies(v: View, url: string, cookieHeader: string) {
  if (!/^https?:/i.test(url)) return;
  // The Cloudflare clearance Lumina already holds for the site, then the extension's own cookies.
  for (const c of await clearanceCookies(url).catch(() => [])) {
    await v.ses.cookies
      .set({ url, name: c.name, value: c.value, path: c.path, secure: c.secure, httpOnly: c.httpOnly, expirationDate: c.expirationDate })
      .catch(() => {});
  }
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    await v.ses.cookies.set({ url, name: part.slice(0, eq).trim(), value: part.slice(eq + 1).trim() }).catch(() => {});
  }
}

function destroy(v: View) {
  clearTimeout(v.timer);
  if (views.get(v.id) === v) views.delete(v.id);
  for (const [k, x] of byContents) if (x === v) byContents.delete(k);
  for (const [k, x] of byPartition) if (x === v) byPartition.delete(k);
  if (!v.win.isDestroyed()) v.win.destroy();
}

function open(args: any): View {
  ensureIpc();
  const id = Number(args.id);
  const old = views.get(id);
  if (old) destroy(old);
  // The first free one: Electron never lets go of a session, and there is a new WebView for every other request.
  let n = 0;
  while (byPartition.has(`lumina-wv-${n}`)) n++;
  const partition = `lumina-wv-${n}`;
  const ses = session.fromPartition(partition);
  const clean = ses.clearStorageData().catch(() => {});
  installHandler(partition, ses);
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      session: ses,
      preload: preloadPath(),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      javascript: args.js !== false,
    },
  });
  const wc = win.webContents;
  wc.setAudioMuted(true);
  wc.setUserAgent(String(args.ua || defaultUa));
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const v: View = {
    id,
    win,
    ses,
    ifaces: {},
    hooks: { intercept: false, noImages: false, ua: '' },
    timer: setTimeout(() => destroy(v), MAX_LIFE_MS),
    clean,
  };
  views.set(id, v);
  byContents.set(wc.id, v);
  byPartition.set(partition, v);
  wc.on('did-start-navigation', (d) => {
    if (d.isMainFrame && !d.isSameDocument) tell(v, 'started', { url: d.url });
  });
  wc.on('did-finish-load', async () => {
    const url = wc.getURL();
    const cookies = /^https?:/i.test(url) ? await ses.cookies.get({ url }).catch(() => []) : [];
    tell(v, 'finished', { url, title: wc.getTitle(), cookies });
  });
  wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: aborted, e.g. by a new navigation
    tell(v, 'error', { url, code, description, main: true });
    tell(v, 'finished', { url, title: wc.getTitle(), cookies: [] });
  });
  wc.on('render-process-gone', () => destroy(v));
  return v;
}

function applyHooks(v: View, hooks: any) {
  if (!hooks) return;
  v.hooks = { intercept: !!hooks.intercept, noImages: !!hooks.noImages, ua: String(hooks.ua || '') };
  if (v.hooks.ua) v.win.webContents.setUserAgent(v.hooks.ua);
}

/** Runs one wv.* request from the bridge; the result goes back as the answer. */
export async function webViewOp(op: string, args: any): Promise<unknown> {
  debug(op, JSON.stringify(args).slice(0, 200));
  if (op === 'wv.open') {
    open(args);
    return true;
  }
  const v = views.get(Number(args.id));
  if (op === 'wv.destroy') {
    if (v) destroy(v);
    return true;
  }
  if (!v || v.win.isDestroyed()) throw new Error('This WebView is closed');
  const wc = v.win.webContents;
  switch (op) {
    case 'wv.load': {
      applyHooks(v, args.hooks);
      await v.clean;
      const url = String(args.url);
      await setCookies(v, url, String(args.cookies ?? ''));
      const extraHeaders = Object.entries((args.headers ?? {}) as Record<string, string>)
        .map(([k, val]) => `${k}: ${val}`)
        .join('\n');
      wc.loadURL(url, extraHeaders ? { extraHeaders } : {}).catch(() => {});
      return true;
    }
    case 'wv.loadData': {
      applyHooks(v, args.hooks);
      await v.clean;
      const base = String(args.baseUrl || '');
      if (base) await setCookies(v, base, String(args.cookies ?? ''));
      const mime = String(args.mime || 'text/html').split(';')[0];
      const data = `data:${mime};charset=utf-8;base64,${Buffer.from(String(args.html ?? ''), 'utf8').toString('base64')}`;
      wc.loadURL(data, /^https?:/i.test(base) ? { baseURLForDataURL: base } : {}).catch(() => {});
      return true;
    }
    case 'wv.iface':
      v.ifaces[String(args.name)] = (args.methods ?? []).map(String);
      return true;
    case 'wv.eval': {
      // Android hands back the script's value as JSON ("null" when there is none).
      try {
        const r = await wc.executeJavaScript(String(args.script ?? ''), true);
        return JSON.stringify(r === undefined ? null : r) ?? 'null';
      } catch {
        return 'null';
      }
    }
    case 'wv.stop':
      wc.stop();
      return true;
    default:
      throw new Error(`Unknown request ${op}`);
  }
}
