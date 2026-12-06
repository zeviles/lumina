// Android implementation of window.lumina, backed by Capacitor and the LuminaNative plugin
// (android/app/src/main/java/app/lumina/player/). Mirrors what electron/preload.ts + main.ts provide.
import { CapacitorHttp, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import { App } from '@capacitor/app';
import type { DownloadRequest, DownloadTask, ExtMeta, RepoResult } from '../types';
import { handleBack } from '../nav';
import { getState } from '../state';

interface NativePlugin {
  startServer(): Promise<{ port: number }>;
  registerHeaders(o: { headers: Record<string, string> }): Promise<{ key: string }>;
  anilistLogin(o: { clientId: string }): Promise<{ token: string }>;
  clearCookies(): Promise<void>;
  openExternal(o: { url: string }): Promise<void>;
  setPlayerMode(o: { on: boolean }): Promise<void>;
  dlStart(o: { request: string }): Promise<{ task: string }>;
  dlCancel(o: { id: string }): Promise<void>;
  dlRemove(o: { id: string }): Promise<void>;
  dlList(): Promise<{ tasks: string }>;
  addListener(event: 'dlUpdate', cb: (e: { task: string }) => void): Promise<PluginListenerHandle>;
}

const Native = registerPlugin<NativePlugin>('LuminaNative');
const STORE_KEYS = ['settings', 'auth', 'repos', 'installed', 'extSettings', 'mappings', 'preferredSource', 'watch'];
const BUILTIN_REPO = 'builtin:sample-repo';

// ───────────── Store ─────────────
async function getAll() {
  const out: Record<string, unknown> = {};
  for (const k of STORE_KEYS) {
    const { value } = await Preferences.get({ key: k });
    if (value != null) {
      try {
        out[k] = JSON.parse(value);
      } catch {
        /* ignore corrupt value */
      }
    }
  }
  if (!Array.isArray(out.repos)) {
    out.repos = [BUILTIN_REPO];
    await Preferences.set({ key: 'repos', value: JSON.stringify(out.repos) });
  }
  return out;
}

// ───────────── HTTP without CORS (native) ─────────────
async function httpText(url: string, headers?: Record<string, string>): Promise<string> {
  if (!/^https?:\/\//.test(url)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return r.text();
  }
  const r = await CapacitorHttp.get({ url, headers, responseType: 'text' });
  if (r.status >= 400) throw new Error(`HTTP ${r.status} for ${url}`);
  return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
}

// ───────────── Repositories ─────────────
function resolveRepoUrl(u: string): string {
  u = u.trim();
  if (u === BUILTIN_REPO) return new URL('sample-repo/index.json', location.href).href;
  const gh = /^https?:\/\/github\.com\/([^/]+)\/([^/#?]+)(?:\/tree\/([^/]+)(\/.*)?)?\/?$/.exec(u);
  if (gh) {
    const [, owner, repo, branch = 'HEAD', sub = ''] = gh;
    return `https://raw.githubusercontent.com/${owner}/${repo.replace(/\.git$/, '')}/${branch}${sub.replace(/\/$/, '')}/index.json`;
  }
  if (u.endsWith('/')) return u + 'index.json';
  return u;
}

async function fetchRepo(url: string): Promise<RepoResult> {
  try {
    const idx = resolveRepoUrl(url);
    const data = JSON.parse(await httpText(idx));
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

// ───────────── Extension sandbox (iframe without same-origin access) ─────────────
const RUNNER = `<!doctype html><script>
const mods = {}; const pend = {}; let fid = 0;
function sfetch(input, init) {
  init = init || {};
  const url = typeof input === 'string' ? input : String((input && input.url) || input);
  const headers = {};
  if (init.headers) { if (typeof init.headers.forEach === 'function') init.headers.forEach((v, k) => (headers[k] = v)); else Object.assign(headers, init.headers); }
  return new Promise((res, rej) => {
    const id = ++fid; pend[id] = { res, rej };
    parent.postMessage({ t: 'fetch', id, url, method: init.method || 'GET', headers, body: init.body == null ? undefined : String(init.body) }, '*');
  });
}
addEventListener('message', async (e) => {
  const m = e.data;
  if (m.t === 'fetchRes') {
    const p = pend[m.id]; delete pend[m.id]; if (!p) return;
    if (m.error) return p.rej(new Error(m.error));
    const noBody = [101, 204, 205, 304].includes(m.status);
    p.res(new Response(noBody ? null : m.body, { status: m.status < 200 || m.status > 599 ? 200 : m.status, headers: m.headers || {} }));
    return;
  }
  if (m.t !== 'call') return;
  try {
    let mod = mods[m.key];
    if (!mod) {
      const module = { exports: {} };
      new Function('module', 'exports', 'fetch', m.code)(module, module.exports, sfetch);
      mod = mods[m.key] = module.exports;
    }
    let result;
    if (m.method === '__settings') result = mod.settings || [];
    else {
      if (typeof mod[m.method] !== 'function') throw new Error('Extension does not implement ' + m.method + '()');
      result = await mod[m.method](...m.args, m.ctx);
    }
    parent.postMessage({ t: 'result', reqId: m.reqId, ok: true, result: JSON.parse(JSON.stringify(result ?? null)) }, '*');
  } catch (err) {
    parent.postMessage({ t: 'result', reqId: m.reqId, ok: false, error: String((err && err.message) || err) }, '*');
  }
});
</script>`;

let frame: HTMLIFrameElement | null = null;
let frameReady: Promise<void> | null = null;
let reqSeq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function post(msg: unknown) {
  frame?.contentWindow?.postMessage(msg, '*');
}

async function onFrameMessage(e: MessageEvent) {
  if (!frame || e.source !== frame.contentWindow) return;
  const m = e.data;
  if (m.t === 'fetch') {
    try {
      const r = await CapacitorHttp.request({ url: m.url, method: m.method, headers: m.headers, data: m.body, responseType: 'text' });
      post({ t: 'fetchRes', id: m.id, status: r.status, headers: r.headers, body: typeof r.data === 'string' ? r.data : JSON.stringify(r.data) });
    } catch (err: any) {
      post({ t: 'fetchRes', id: m.id, error: String(err?.message ?? err) });
    }
  } else if (m.t === 'result') {
    const p = pending.get(m.reqId);
    if (!p) return;
    pending.delete(m.reqId);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
  }
}

function ensureFrame() {
  if (!frameReady) {
    frameReady = new Promise((resolve) => {
      frame = document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.style.display = 'none';
      frame.onload = () => resolve();
      frame.srcdoc = RUNNER;
      document.body.appendChild(frame);
      window.addEventListener('message', onFrameMessage);
    });
  }
  return frameReady;
}

async function callExtension(id: string, method: string, args: unknown[], ctx: Record<string, unknown>) {
  const meta = getState().installed[id];
  if (!meta) throw new Error(`Extension "${id}" is not installed`);
  const { value: code } = await Preferences.get({ key: `extcode:${id}` });
  if (!code) throw new Error(`${meta.name} is missing its code. Reinstall it.`);
  await ensureFrame();
  const reqId = ++reqSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending.delete(reqId)) reject(new Error(`${meta.name} took too long to respond`));
    }, 45_000);
    pending.set(reqId, {
      resolve: (v) => (clearTimeout(timer), resolve(v)),
      reject: (e) => (clearTimeout(timer), reject(e)),
    });
    post({
      t: 'call',
      reqId,
      key: `${id}@${meta.version}@${meta.installedAt}`,
      code,
      method,
      args,
      ctx: { ...ctx, settings: getState().extSettings[id] ?? {} },
    });
  });
}

async function setInstalled(next: Record<string, ExtMeta>) {
  await Preferences.set({ key: 'installed', value: JSON.stringify(next) });
  return next;
}

// ───────────── Install ─────────────
export async function installAndroidBridge() {
  const { port } = await Native.startServer();
  const base = `http://127.0.0.1:${port}`;
  document.documentElement.classList.add('touch-device');

  window.lumina = {
    platform: 'android',
    proxyBase: `${base}/proxy/`,
    dlBase: `${base}/dl/`,
    canOpenFolder: false,
    playerMode: (on) => void Native.setPlayerMode({ on }).catch(() => {}),
    store: {
      getAll,
      set: async (key, value) => {
        await Preferences.set({ key, value: JSON.stringify(value) });
      },
    },
    anilistLogin: async (clientId) => (await Native.anilistLogin({ clientId: clientId.trim() })).token,
    anilistLogout: () => Native.clearCookies(),
    repos: { fetch: (urls) => Promise.all(urls.map(fetchRepo)) },
    ext: {
      install: async (meta) => {
        if (!/^[\w.-]+$/.test(meta.id)) throw new Error('Invalid extension id');
        const code = await httpText(meta.script);
        await Preferences.set({ key: `extcode:${meta.id}`, value: code });
        return setInstalled({ ...getState().installed, [meta.id]: { ...meta, installedAt: Date.now() } });
      },
      uninstall: async (id) => {
        await Preferences.remove({ key: `extcode:${id}` });
        const next = { ...getState().installed };
        delete next[id];
        return setInstalled(next);
      },
      call: (id, method, args, ctx) => callExtension(id, method, args, (ctx ?? {}) as Record<string, unknown>),
    },
    net: { register: async (headers) => (await Native.registerHeaders({ headers: headers ?? {} })).key },
    dl: {
      start: async (req: DownloadRequest) => JSON.parse((await Native.dlStart({ request: JSON.stringify(req) })).task) as DownloadTask,
      cancel: (id) => Native.dlCancel({ id }),
      remove: (id) => Native.dlRemove({ id }),
      list: async () => JSON.parse((await Native.dlList()).tasks) as DownloadTask[],
      openFolder: async () => {},
      onUpdate: (cb) => {
        const h = Native.addListener('dlUpdate', (e) => cb(JSON.parse(e.task)));
        return () => void h.then((x) => x.remove());
      },
    },
    openExternal: (url) => Native.openExternal({ url }),
  };

  void App.addListener('backButton', () => {
    if (!handleBack()) void App.minimizeApp();
  });
}
