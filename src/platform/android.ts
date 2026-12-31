// Android implementation of window.lumina, backed by Capacitor and the LuminaNative plugin
// (android/app/src/main/java/app/lumina/player/). Mirrors what electron/preload.ts + main.ts provide.
import { PLAYER_FROM, PLAYER_TAKE, PLAYER_URL, playerStart, playerUrl } from '../lib/playerScript';
import { Capacitor, CapacitorHttp, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';
import type { DownloadRequest, DownloadTask, ExtMeta, RepoResult } from '../types';
import { foreignInstall, ownOrForeign, loneScript, readMark } from '../lib/foreign';
import { EXT_METHODS, indexCandidates, loadRepo, rawFileUrl, resolveRemoteRepoUrl } from '../lib/repoParse';
import { base64Bytes } from '../lib/pbRepo';
import { checkNotBlockPage, getWithFallback, githubMirrors, isReachError } from '../lib/netFallback';
import { handleBack } from '../nav';
import { getState } from '../state';

interface NativePlugin {
  cfSolve(o: { url: string; userAgent?: string; old?: string }): Promise<{ ok: boolean; later?: boolean; refused?: boolean; userAgent: string; cookie: string }>;
  cfMayShow(o: { watching?: boolean; host?: string }): Promise<void>;
  startServer(): Promise<{ port: number; coverPorts: number[] }>;
  pictures(o: { act: 'usage' | 'clear' | 'limit'; mb?: number }): Promise<{ used: number }>;
  setVolumeKeys(o: { on: boolean }): Promise<void>;
  registerHeaders(o: { headers: Record<string, string> }): Promise<{ key: string }>;
  playerOpen(o: { url: string; from: string; script: string }): Promise<void>;
  playerRun(o: { script: string }): Promise<{ value: string | null }>;
  playerClose(): Promise<void>;
  anilistLogin(o: { clientId: string }): Promise<{ token: string }>;
  anilistBrowserLogin(o: { clientId: string }): Promise<{ token: string }>;
  saveFile(o: { name: string; text: string }): Promise<{ path: string }>;
  keepPicture(o: { how: string; name: string; data: string }): Promise<{ path: string }>;
  setWatchList(o: { list: string; enabled: boolean; ask: boolean }): Promise<void>;
  takeOpen(): Promise<{ open: string }>;
  setReminders(o: { list: string; ask: boolean }): Promise<{ allowed: boolean }>;
  takeReminded(): Promise<{ said: string }>;
  takeShare(): Promise<{ text?: string; image?: string; video?: string; error?: boolean }>;
  setSyncJob(o: { job: string }): Promise<void>;
  takeSynced(): Promise<{ list: string }>;
  syncPower(o: { ask: boolean }): Promise<{ free: boolean }>;
  openVideo(o: { url: string; headers: Record<string, string>; title: string; hls: boolean }): Promise<void>;
  secureGet(o: { key: string }): Promise<{ value?: string }>;
  secureSet(o: { key: string; value: string }): Promise<void>;
  setImmersive(o: { on: boolean }): Promise<void>;
  clearCookies(): Promise<void>;
  browse(o: { url: string }): Promise<{ userAgent: string; cookie: string }>;
  openExternal(o: { url: string }): Promise<void>;
  setPlayerMode(o: { on: boolean }): Promise<void>;
  setBrightness(o: { value: number }): Promise<void>;
  getBrightness(): Promise<{ value: number }>;
  dlStart(o: { request: string }): Promise<{ task: string }>;
  dlCancel(o: { id: string }): Promise<void>;
  dlRemove(o: { id: string }): Promise<void>;
  dlList(): Promise<{ tasks: string }>;
  dlSpace(): Promise<{ free: number; total: number }>;
  addListener(event: 'dlUpdate', cb: (e: { task: string }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'shared', cb: () => void): Promise<PluginListenerHandle>;
  addListener(event: 'volumeKey', cb: (e: { dir: 1 | -1 }) => void): Promise<PluginListenerHandle>;
  addListener(event: 'updateProgress', cb: (e: { received: number; total: number }) => void): Promise<PluginListenerHandle>;
  updateDownload(o: { url: string; sha256?: string }): Promise<{ path: string }>;
  updateInstall(o: { path: string }): Promise<void>;
  oldApp(o: { act: 'version' | 'open' | 'uninstall' }): Promise<{ version?: string }>;
  apk(o: { request: string }): Promise<{ response: string }>;
  storeAll(): Promise<{ all: string }>;
  storeGet(o: { key: string }): Promise<{ value?: string }>;
  storeSet(o: { key: string; value?: string }): Promise<void>;
}

const Native = registerPlugin<NativePlugin>('LuminaNative');
const BUILTIN_REPO = 'builtin:sample-repo';

// ───────────── Store ─────────────
async function getAll() {
  const out: Record<string, unknown> = {};
  // Everything in one go (StoreFiles.java), each value as the text it was saved as.
  const saved = JSON.parse((await Native.storeAll()).all) as Record<string, string>;
  for (const [k, value] of Object.entries(saved)) {
    if (k === 'auth') continue;
    try {
      out[k] = JSON.parse(value);
    } catch {
      /* ignore corrupt value */
    }
  }
  // The AniList login is kept encrypted with the Android Keystore.
  try {
    const { value } = await Native.secureGet({ key: 'auth' });
    if (value) out.auth = JSON.parse(value);
  } catch {
    /* no saved login */
  }
  if (!out.auth) {
    // Older versions kept the login in plain preferences: move it into the keystore.
    const value = saved.auth;
    if (value && value !== 'null') {
      try {
        out.auth = JSON.parse(value);
        await Native.secureSet({ key: 'auth', value });
        await Native.storeSet({ key: 'auth' });
      } catch {
        /* ignore */
      }
    }
  }
  if (!Array.isArray(out.repos)) {
    out.repos = [BUILTIN_REPO];
    await Native.storeSet({ key: 'repos', value: JSON.stringify(out.repos) });
  }
  return out;
}

async function sha256Hex(text: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// ───────────── HTTP without CORS (native) ─────────────
/** The app's own files (https://localhost/…, like the built-in sample repository) are served by the WebView, not the network. */
const isLocal = (url: string) => !/^https?:\/\//.test(url) || url.startsWith(location.origin + '/');

// Time limits on every request: without them a phone on a bad connection waited minutes on one repository.
const NET_LIMITS = { connectTimeout: 15_000, readTimeout: 30_000 };

/** A page that is only read is asked for again when the line breaks for a moment (not when the site can't be found or says no). */
async function again<T>(job: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try {
      return await job();
    } catch (e) {
      if (n >= 3 || !/reset|abort|unexpected end|broken pipe|timed? ?out|unreachable|closed/i.test(String((e as Error)?.message ?? e))) throw e;
      await new Promise((r) => setTimeout(r, 300 + 900 * n));
    }
  }
}

async function httpText(url: string, headers?: Record<string, string>): Promise<string> {
  if (isLocal(url)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return r.text();
  }
  // GitHub files fall back to jsDelivr's mirror when raw.githubusercontent.com can't be found ("No address
  // associated with hostname" on some providers' DNS): see netFallback.ts.
  return getWithFallback(url, async (u) => {
    const r = await again(() => CapacitorHttp.get({ url: u, headers, responseType: 'text', ...NET_LIMITS }));
    if (r.status >= 400) throw new Error(`HTTP ${r.status} for ${u}`);
    checkNotBlockPage(u, r.headers?.['Content-Type'] ?? r.headers?.['content-type']);
    return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
  });
}

async function httpBytes(url: string): Promise<Uint8Array> {
  if (isLocal(url)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
    return new Uint8Array(await r.arrayBuffer());
  }
  return getWithFallback(url, async (u) => {
    const r = await again(() => CapacitorHttp.get({ url: u, responseType: 'arraybuffer', ...NET_LIMITS }));
    if (r.status >= 400) throw new Error(`HTTP ${r.status} for ${u}`);
    checkNotBlockPage(u, r.headers?.['Content-Type'] ?? r.headers?.['content-type']);
    if (typeof r.data === 'string') return base64Bytes(r.data); // the native layer sends binary as base64
    if (r.data instanceof ArrayBuffer) return new Uint8Array(r.data);
    return new TextEncoder().encode(JSON.stringify(r.data));
  });
}

/** Repository errors in words people can act on (Android's own messages are Java exceptions). */
function friendlyRepoError(e: unknown, url: string): string {
  const msg = String((e as Error)?.message ?? e);
  let host = 'the site';
  try {
    host = new URL(url.replace(/^[a-z]+:\/\/add-repo\?url=/i, '')).hostname || host;
  } catch {
    /* not a URL */
  }
  if (/Unable to resolve host|No address associated|UnknownHost|EAI_NODATA/i.test(msg))
    return navigator.onLine === false
      ? "You're offline. Check your connection and try again."
      : `Your network can't find ${host} right now, and its mirror didn't answer either. If it keeps happening, your provider may be blocking it: turn on Private DNS (Settings → Network → Private DNS → dns.google) or use a VPN.`;
  if (/timeout|timed out/i.test(msg)) return `${host} took too long to answer. Try again later.`;
  return msg;
}

// ───────────── Repositories ─────────────
function resolveRepoUrl(u: string): string {
  u = u.trim();
  if (u === BUILTIN_REPO) return new URL('sample-repo/index.json', location.href).href;
  return resolveRemoteRepoUrl(u);
}

async function fetchRepo(url: string): Promise<RepoResult> {
  try {
    return await loadRepo(indexCandidates(resolveRepoUrl(url)), httpText, url, httpBytes);
  } catch (e: any) {
    return { url, name: url, error: friendlyRepoError(e, url), extensions: [] };
  }
}

// ───────────── Extension sandbox (iframe without same-origin access) ─────────────
const RUNNER = `<!doctype html><script>
const ARITY = ${JSON.stringify(EXT_METHODS)};
const mods = {}; const pend = {}; let fid = 0;
function sfetch(input, init) {
  init = init || {};
  const url = typeof input === 'string' ? input : String((input && input.url) || input);
  // A Request brings its own method and headers.
  if (input && typeof input === 'object' && input.url && input.method) init = Object.assign({ method: input.method, headers: input.headers }, init);
  const headers = {};
  if (Array.isArray(init.headers)) for (const [k, v] of init.headers) headers[k] = v;
  else if (init.headers) { if (typeof init.headers.forEach === 'function') init.headers.forEach((v, k) => (headers[k] = v)); else Object.assign(headers, init.headers); }
  let body = init.body == null ? undefined : init.body;
  // What a browser says by itself about a form.
  if (body instanceof FormData) body = new URLSearchParams([...body].filter(([, v]) => typeof v === 'string'));
  if (body instanceof URLSearchParams && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';
  return new Promise((res, rej) => {
    const id = ++fid; pend[id] = { res, rej };
    parent.postMessage({ t: 'fetch', id, url, method: init.method || 'GET', headers, body: body === undefined ? undefined : String(body) }, '*');
  });
}
addEventListener('message', async (e) => {
  const m = e.data;
  if (m.t === 'fetchRes') {
    const p = pend[m.id]; delete pend[m.id]; if (!p) return;
    if (m.error) return p.rej(new Error(m.error));
    const noBody = [101, 204, 205, 304].includes(m.status);
    const res = new Response(noBody ? null : m.body, { status: m.status < 200 || m.status > 599 ? 200 : m.status, headers: m.headers || {} });
    if (m.url) Object.defineProperty(res, 'url', { value: m.url });
    p.res(res);
    return;
  }
  if (m.t !== 'call') return;
  try {
    let mod = mods[m.key];
    if (!mod) {
      if (!m.code) throw new Error('__NOCODE__');
      if (m.other) {
        // Written for another app: its adapter runs it. The adapters are sent once.
        if (m.runtime) window.LuminaForeign = new Function(m.runtime + ';return LuminaForeign')();
        mod = mods[m.key] = LuminaForeign.adapt(m.other.format, m.other.info, m.other.code, sfetch);
      } else {
        const module = { exports: {} };
        new Function('module', 'exports', 'fetch', m.code)(module, module.exports, sfetch);
        mod = mods[m.key] = module.exports;
      }
    }
    let result;
    if (m.method === '__settings') result = (typeof mod.settings === 'function' ? await mod.settings() : mod.settings) || [];
    else if (m.method === '__methods') result = Object.keys(ARITY).filter((k) => typeof mod[k] === 'function');
    else {
      if (!(m.method in ARITY) || typeof mod[m.method] !== 'function') throw new Error('Extension does not implement ' + m.method + '()');
      const a = Array.from({ length: ARITY[m.method] }, (_, i) => (m.args || [])[i]);
      result = await mod[m.method](...a, m.ctx);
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

// ───── Cloudflare (JS extensions): like Mihon, a hidden WebView passes the check; one that wants a click shows
// inside Lumina. Later requests to the site carry the pass with the User-Agent it was earned with.
type CfPass = { ua: string; cookie: string };
const CF_KEY = 'lumina.cfPass.v1';
const cfPass: Record<string, CfPass> = (() => {
  try {
    return JSON.parse(localStorage.getItem(CF_KEY) ?? '{}');
  } catch {
    return {};
  }
})();
const cfRunning = new Map<string, Promise<CfPass | null>>();
const lower = (h: Record<string, string> | undefined) => Object.fromEntries(Object.entries(h ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]));
const cfClearance = (cookie: string) => /(?:^|;\s*)cf_clearance=([^;]*)/.exec(cookie)?.[1];
function isCfCheck(status: number, headers: Record<string, string>, body: string) {
  if (status !== 403 && status !== 503 && status !== 429) return false;
  if (headers['cf-mitigated'] === 'challenge') return true;
  return /cloudflare/i.test(headers['server'] ?? '') && /challenge-platform|cf-chl|<title>just a moment/i.test(body.slice(0, 60_000));
}
function withPass(url: string, headers: Record<string, string> = {}) {
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    return headers;
  }
  const p = cfPass[origin];
  if (!p) return headers;
  const out: Record<string, string> = {};
  let cookie = '';
  for (const [k, v] of Object.entries(headers)) {
    if (/^user-agent$/i.test(k)) continue;
    if (/^cookie$/i.test(k)) cookie = String(v);
    else out[k] = v;
  }
  // The pass's cookies, then the extension's own (never its stale copy of the pass).
  const own = cookie
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith('cf_clearance='));
  const names = new Set(own.map((x) => x.split('=')[0]));
  const pass = p.cookie
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x && !names.has(x.split('=')[0]));
  out['User-Agent'] = p.ua;
  out['Cookie'] = [...pass, ...own].join('; ');
  return out;
}
function solveCf(url: string, ua: string | undefined): Promise<CfPass | null> {
  const origin = new URL(url).origin;
  let job = cfRunning.get(origin);
  if (!job) {
    const old = cfPass[origin] ? cfClearance(cfPass[origin].cookie) : undefined;
    job = Native.cfSolve({ url, userAgent: ua, old })
      .then((r) => {
        if (r.refused) throw new Error(`${new URL(url).hostname} is blocking Lumina: its Cloudflare check passed, then turned its own pass away. Ticking again won't help. Pick another source.`);
        if (r.later) throw new Error(`${new URL(url).hostname} needs a quick check first.`);
        if (!r.ok) return null;
        cfPass[origin] = { ua: r.userAgent, cookie: r.cookie };
        localStorage.setItem(CF_KEY, JSON.stringify(cfPass));
        return cfPass[origin];
      })
      .catch((e) => {
        if (/needs a quick check first|is blocking Lumina/.test(String(e?.message))) throw e;
        return null;
      })
      .finally(() => setTimeout(() => cfRunning.delete(origin), 1500));
    cfRunning.set(origin, job);
  }
  return job;
}
async function extRequest(m: { url: string; method: string; headers?: Record<string, string>; body?: string }) {
  const once = (headers: Record<string, string> | undefined, ms = 0) =>
    CapacitorHttp.request({ url: m.url, method: m.method, headers, data: m.body, responseType: 'text', connectTimeout: ms || 15_000, readTimeout: 30_000 });
  let n = 0;
  // Something that is sent goes out once. A page: not 15 s for a connection that never comes.
  const ask = (headers: Record<string, string> | undefined) => (/^(GET|HEAD)$/i.test(m.method) ? ((n = 0), again(() => once(headers, [6000, 10_000][n++]))) : once(headers));
  let r = await ask(withPass(m.url, m.headers));
  const text = () => (typeof r.data === 'string' ? r.data : JSON.stringify(r.data ?? ''));
  if (isCfCheck(r.status, lower(r.headers), text())) {
    const ua = Object.entries(m.headers ?? {}).find(([k]) => /^user-agent$/i.test(k))?.[1];
    const pass = await solveCf(m.url, cfPass[new URL(m.url).origin]?.ua ?? ua);
    if (pass) r = await ask(withPass(m.url, m.headers));
    else throw new Error(`${new URL(m.url).hostname}'s Cloudflare check wasn't passed. Try again, and tick the box if it asks.`);
  }
  return { status: r.status, headers: r.headers, body: text(), url: r.url || m.url };
}

async function onFrameMessage(e: MessageEvent) {
  if (!frame || e.source !== frame.contentWindow) return;
  const m = e.data;
  if (m.t === 'fetch') {
    try {
      // Fail a dead or stalled site in seconds instead of hanging the whole call on a slow connection.
      const r = await extRequest(m);
      post({ t: 'fetchRes', id: m.id, status: r.status, headers: r.headers, body: r.body, url: r.url });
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
      // A reload of the sandbox (Android can do that under memory pressure) forgets every loaded extension.
      frame.onload = () => (loadedInFrame.clear(), (runtimeSent = false), resolve());
      frame.srcdoc = RUNNER;
      document.body.appendChild(frame);
      window.addEventListener('message', onFrameMessage);
    });
  }
  return frameReady;
}

// Extension code is read from storage once and sent into the sandbox once per version; every later call
// only sends the method and its arguments (re-sending a large script on each call made sources slow).
const codeCache = new Map<string, Promise<string | null>>();
const loadedInFrame = new Set<string>();
let runtimeSent = false;
function extCode(id: string, key: string) {
  let p = codeCache.get(key);
  if (!p) {
    p = Native.storeGet({ key: `extcode:${id}` }).then((r) => r.value ?? null);
    codeCache.set(key, p);
    p.then((c) => !c && codeCache.delete(key), () => codeCache.delete(key));
  }
  return p;
}
function forgetExtCode(id: string) {
  for (const k of [...codeCache.keys()]) if (k.startsWith(id + '@')) codeCache.delete(k);
}

// ───────────── Aniyomi / Mihon APK extensions (run natively by app.lumina.apkhost.ApkHost) ─────────────
const APK_METHODS = ['getPopular', 'getLatest', 'search', 'getFilters', 'getDetails', 'getEpisodes', 'getStreams'];
const MANGA_APK_METHODS = ['getPopular', 'getLatest', 'search', 'getFilters', 'getDetails', 'getChapters', 'getPages'];

async function apkOp(req: Record<string, unknown>): Promise<any> {
  const { response } = await Native.apk({ request: JSON.stringify(req) });
  const r = JSON.parse(response);
  if (!r.ok) throw new Error(r.error || 'The extension failed');
  return r.result;
}

/** The APK knows its real type and name; repositories built from bare .apk links only guess them. */
function withApkInfo(meta: ExtMeta, info: any): ExtMeta {
  if (info?.type === 'manga' || info?.type === 'anime') {
    meta = { ...meta, type: info.type, apk: info.type === 'manga' ? 'Mihon/Tachiyomi' : 'Aniyomi' };
  }
  if (meta.id.startsWith('apk.') && Array.isArray(info?.sources) && info.sources[0]?.name) {
    const first = info.sources.find((s: any) => s.lang === 'en') ?? info.sources[0];
    meta = { ...meta, name: String(first.name), lang: info.sources.length > 1 ? 'all' : String(first.lang ?? meta.lang) };
  }
  return meta;
}

async function callApkExtension(meta: ExtMeta, method: string, args: unknown[], audio = '', first = false) {
  const methods = meta.type === 'manga' ? MANGA_APK_METHODS : APK_METHODS;
  if (method === '__methods') return methods;
  if (method === '__settings') return [];
  if (!methods.includes(method)) throw new Error(`${meta.apk} extensions don't implement ${method}()`);
  // The bridge waits for the servers of the audio you chose instead of stopping at the first ones to answer.
  // `first`: just the first good one of a getStreams that is running already.
  const full = method === 'getStreams' ? [args?.[0], audio, first ? 'first' : ''] : (args ?? []);
  return apkOp({ op: 'call', id: meta.id, lang: meta.lang, method, args: full });
}

async function callExtension(id: string, method: string, args: unknown[], ctx: Record<string, unknown>): Promise<unknown> {
  const apkMeta = getState().installed[id];
  if (apkMeta?.apk) return callApkExtension(apkMeta, method, args, String(ctx?.audio ?? ''), !!ctx?.first);
  try {
    return await callExtensionOnce(id, method, args, ctx);
  } catch (e: any) {
    // The sandbox didn't have the code (it was reset, or loading it failed last time): send it again, once.
    if (String(e?.message) !== '__NOCODE__') throw e;
    const meta = getState().installed[id];
    if (meta) loadedInFrame.delete(`${id}@${meta.version}@${meta.installedAt}`);
    return callExtensionOnce(id, method, args, ctx);
  }
}

async function callExtensionOnce(id: string, method: string, args: unknown[], ctx: Record<string, unknown>) {
  const meta = getState().installed[id];
  if (!meta) throw new Error(`Extension "${id}" is not installed`);
  const key = `${id}@${meta.version}@${meta.installedAt}`;
  const inFrame = loadedInFrame.has(key);
  const code = inFrame ? '' : await extCode(id, key);
  if (!inFrame && !code) throw new Error(`${meta.name} is missing its code. Reinstall it.`);
  await ensureFrame();
  const other = code ? readMark(code) : null;
  const adapters = other && !runtimeSent ? (await import('../extRuntime/bundle.txt?raw')).default : undefined;
  if (!inFrame) loadedInFrame.add(key);
  // Asked again here: two sources can start at the same moment.
  const runtime = runtimeSent ? undefined : adapters;
  if (runtime) runtimeSent = true;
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
      key,
      code: other ? 'other' : code,
      other,
      runtime,
      method,
      args,
      ctx: { ...ctx, settings: getState().extSettings[id] ?? {} },
    });
  });
}

async function setInstalled(next: Record<string, ExtMeta>) {
  await Native.storeSet({ key: 'installed', value: JSON.stringify(next) });
  return next;
}

// ───────────── Install ─────────────
/** At start-up an answer from Android can get lost (the page was replaced mid-call): ask again, don't wait forever. */
function sure<T>(ask: () => Promise<T>): Promise<T> {
  return new Promise((res, rej) => {
    let left = 8;
    const go = () => {
      ask().then((v) => (clearInterval(t), res(v)), (e) => (clearInterval(t), rej(e)));
      if (--left <= 0) clearInterval(t);
    };
    const t = setInterval(go, 2000);
    go();
  });
}

export async function installAndroidBridge() {
  const { port, coverPorts } = await sure(() => Native.startServer());
  const base = `http://127.0.0.1:${port}`;
  document.documentElement.classList.add('touch-device');

  let onVolume: ((dir: 1 | -1) => void) | null = null;
  void Native.addListener('volumeKey', (e) => onVolume?.(e.dir));

  window.lumina = {
    platform: 'android',
    coverBases: coverPorts.map((p) => `http://127.0.0.1:${p}/proxy/`),
    storage: {
      usage: async () => ({ covers: (await Native.pictures({ act: 'usage' })).used, web: 0 }),
      clear: async () => void (await Native.pictures({ act: 'clear' })),
      limit: (mb) => void Native.pictures({ act: 'limit', mb }).catch(() => {}),
    },
    volumeKeys: (cb) => {
      onVolume = cb;
      void Native.setVolumeKeys({ on: !!cb }).catch(() => {});
    },
    proxyBase: `${base}/proxy/`,
    // MangaDex and Open Library (volume covers): natively, as the desktop does from its main process, since
    // MangaDex refuses requests from the app's web origin.
    coverApi: async (url: string) => {
      if (!/^https:\/\/(api\.mangadex\.org\/(manga|cover|manga\/[0-9a-f-]{36}\/aggregate)\?|openlibrary\.org\/search\.json\?)/.test(url)) throw new Error('Bad cover API link.');
      const r = await CapacitorHttp.get({ url, headers: { Accept: 'application/json', 'User-Agent': 'Lumina' }, responseType: 'text' });
      if (r.status >= 400) throw new Error(`Cover API answered ${r.status}`);
      return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    },
    news: async (from) => {
      const url = ({ crunchyroll: 'https://cr-news-api-service.prd.crunchyrollsvc.com/v1/en-US/rss', mal: 'https://myanimelist.net/rss/news.xml' })[from];
      if (!url) throw new Error('Unknown news feed.');
      const r = await CapacitorHttp.get({ url, headers: { Accept: 'application/rss+xml, application/xml', 'User-Agent': 'Lumina' }, responseType: 'text', connectTimeout: 15_000, readTimeout: 20_000 });
      if (r.status >= 400) throw new Error(`The news feed answered ${r.status}.`);
      return String(r.data);
    },
    videoPage: async (url) => {
      const ok = (u: unknown) => typeof u === 'string' && /^https:\/\/(?:(?:www|m|vm|vt)\.)?(?:tiktok\.com|youtube\.com|youtu\.be|instagram\.com)\//i.test(u);
      if (!ok(url)) throw new Error('Bad video link.');
      const r = await CapacitorHttp.get({ url, headers: { Accept: 'text/html', 'Accept-Language': 'en', 'User-Agent': 'Lumina' }, responseType: 'text', connectTimeout: 15_000, readTimeout: 20_000 });
      if (r.status === 429) throw new Error('The video site answered 429.');
      if (r.status >= 400 || !ok(r.url || url) || /\/accounts\/login/.test(r.url ?? '')) throw new Error("The video's page can't be read.");
      const pass = Object.entries(r.headers ?? {}).filter(([k]) => /^set-cookie$/i.test(k)).map(([, x]) => String(x).match(/\btt_chain_token=[^;,\s]+/)?.[0]).find(Boolean);
      return String(r.data).slice(0, 4_000_000) + (pass ? `<!--pass ${pass}-->` : '');
    },
    videoGet: async (url, o) => {
      if (!/^https:\/\/(?:www\.youtube\.com\/youtubei\/v1\/next\?|www\.tiktok\.com\/api\/comment\/list\/|[\w-]+-webapp[\w-]*\.tiktok\.com\/|[\w.-]+\.tiktokcdn(?:-[a-z]+)?\.com\/|i\d?\.ytimg\.com\/|www\.(?:tiktok|youtube)\.com\/oembed\?|[\w.-]+\.(?:cdninstagram\.com|fbcdn\.net)\/)/.test(url)) throw new Error('Bad video link.');
      const r = await CapacitorHttp.request({ url, method: o?.json ? 'POST' : 'GET', data: o?.json ? JSON.parse(o.json) : undefined, headers: { 'Accept-Language': 'en', 'User-Agent': 'Lumina', ...(o?.json ? { 'Content-Type': 'application/json' } : {}) }, responseType: o?.bytes ? 'arraybuffer' : 'text', disableRedirects: true, connectTimeout: 15_000, readTimeout: 20_000 });
      if (r.status >= 400) throw new Error(`The video site answered ${r.status}.`);
      return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    },
    player: {
      open: (id, most) => {
        const url = playerUrl(id);
        if (!PLAYER_URL.test(url)) throw new Error('Bad video link.');
        return Native.playerOpen({ url, from: PLAYER_FROM, script: playerStart(most) });
      },
      take: async () => (await Native.playerRun({ script: PLAYER_TAKE })).value,
      close: () => Native.playerClose(),
    },
    dlBase: `${base}/dl/`,
    canOpenFolder: false,
    playerMode: (on) => void Native.setPlayerMode({ on }).catch(() => {}),
    immersive: (on) => void Native.setImmersive({ on }).catch(() => {}),
    screenBrightness: {
      get: async () => (await Native.getBrightness()).value,
      set: (value) => void Native.setBrightness({ value }).catch(() => {}),
    },
    store: {
      getAll: () => sure(getAll),
      set: async (key, value) => {
        if (key === 'auth') {
          await Native.secureSet({ key: 'auth', value: value ? JSON.stringify(value) : '' });
          await Native.storeSet({ key: 'auth' });
          return;
        }
        await Native.storeSet({ key, value: JSON.stringify(value) });
      },
    },
    anilistRedirect: 'http://127.0.0.1:47561/callback',
    anilistLogin: async (clientId, mode) =>
      mode === 'window'
        ? (await Native.anilistLogin({ clientId: clientId.trim() })).token
        : (await Native.anilistBrowserLogin({ clientId: clientId.trim() })).token,
    saveFile: async (name, text) => (await Native.saveFile({ name, text })).path,
    keepPicture: async (how, name, png) => {
      let s = '';
      for (let i = 0; i < png.length; i += 32768) s += String.fromCharCode(...png.subarray(i, i + 32768));
      return (await Native.keepPicture({ how, name, data: btoa(s) })).path;
    },
    watchList: (list, enabled, ask) => Native.setWatchList({ list: JSON.stringify(list), enabled, ask }),
    syncJob: (job) => Native.setSyncJob({ job: JSON.stringify(job) }),
    syncPower: async (ask) => (await Native.syncPower({ ask })).free,
    syncTake: async () => JSON.parse((await Native.takeSynced()).list || '[]'),
    setReminders: async (list, ask) => (await Native.setReminders({ list: JSON.stringify(list), ask })).allowed,
    takeReminded: async () => JSON.parse((await Native.takeReminded()).said || '[]'),
    takeOpen: async () => (await Native.takeOpen()).open,
    takeShare: async () => {
      const s = await Native.takeShare();
      return { ...s, video: s.video && Capacitor.convertFileSrc(s.video) };
    },
    onShare: (cb) => {
      const h = Native.addListener('shared', cb);
      return () => void h.then((x) => x.remove());
    },
    castVideo: (url, headers, title, hls) => Native.openVideo({ url, headers: headers ?? {}, title, hls }),
    anilistLogout: () => Native.clearCookies(),
    repos: { fetch: (urls) => Promise.all(urls.map(fetchRepo)) },
    checks: {
      watching: (on) => void Native.cfMayShow({ watching: on }).catch(() => {}),
      allow: (host) => void Native.cfMayShow({ host: host ?? '' }).catch(() => {}),
    },
    ext: {
      install: async (meta) => {
        if (!/^[\w.-]+$/.test(meta.id)) throw new Error('Invalid extension id');
        if (meta.apk) {
          if (!/^https?:/.test(meta.script)) throw new Error('Invalid APK link');
          // The APK is downloaded natively; a GitHub one that can't be reached comes from jsDelivr's mirror instead.
          let info: any;
          try {
            info = await apkOp({ op: 'install', id: meta.id, url: meta.script, sha256: meta.sha256 });
          } catch (e) {
            const mirrors = githubMirrors(meta.script);
            if (!mirrors.length || !isReachError(e)) throw e;
            let done = false;
            for (const m of mirrors) {
              try {
                info = await apkOp({ op: 'install', id: meta.id, url: m, sha256: meta.sha256 });
                done = true;
                break;
              } catch {
                /* next mirror */
              }
            }
            if (!done) throw e;
          }
          const m = withApkInfo(meta, info);
          return setInstalled({ ...getState().installed, [m.id]: { ...m, installedAt: Date.now() } });
        }
        const want = meta.sha256?.toLowerCase();
        // Line-ending conversion (\r\n ↔ \n) by a checkout or host is the only difference accepted.
        const check = async (code: string) => {
          if (want && (await sha256Hex(code)) !== want && (await sha256Hex(code.replace(/\r\n/g, '\n'))) !== want) {
            throw new Error('the download does not match the checksum in the repository (the file may have been tampered with)');
          }
        };
        let code: string;
        if (meta.format) ({ meta, code } = await foreignInstall(meta, httpText, check));
        else {
          await check((code = await httpText(meta.script)));
          ({ meta, code } = await ownOrForeign(meta, code));
        }
        await Native.storeSet({ key: `extcode:${meta.id}`, value: code });
        forgetExtCode(meta.id);
        return setInstalled({ ...getState().installed, [meta.id]: { ...meta, installedAt: Date.now() } });
      },
      setNsfw: async (flags) => {
        const next = { ...getState().installed };
        for (const [id, nsfw] of Object.entries(flags)) if (next[id]) next[id] = { ...next[id], nsfw };
        return setInstalled(next);
      },
      uninstall: async (id) => {
        if (getState().installed[id]?.apk) await apkOp({ op: 'uninstall', id }).catch(() => {});
        await Native.storeSet({ key: `extcode:${id}` });
        forgetExtCode(id);
        const next = { ...getState().installed };
        delete next[id];
        return setInstalled(next);
      },
      // Android: a direct link to an Aniyomi / Mihon .apk or a Lumina .js extension.
      addFrom: async (source) => {
        // A link copied from a code host's file page (GitHub blob, Gitea src…) → the file itself.
        const url = rawFileUrl(source.trim());
        if (!/^https?:\/\//i.test(url)) throw new Error('Enter a full https:// link to an .apk or .js extension');
        const file = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
        // No telling name (download?id=…, short links): a script says what it is when it's read.
        const named = /\.(apk|js|ts)$/i.exec(file)?.[1].toLowerCase();
        const script = named === 'apk' ? null : await httpText(url).catch((e) => { if (named) throw e; return null; });
        if (!named && script && /^\s*[[{]/.test(script)) throw new Error('REPO_LINK: That link is a repository, not a single extension.');
        if (named === 'apk' || (!named && (script == null || script.startsWith('PK')))) {
          // An APK (or a link without a telling name): the package name is only known once it's loaded.
          const tmpId = `custom-${Math.random().toString(36).slice(2, 10)}`;
          let info: any;
          try {
            info = await apkOp({ op: 'install', id: tmpId, url });
          } catch (e: any) {
            throw new Error(/valid APK|not an Aniyomi/i.test(String(e?.message)) ? 'That link isn’t an extension Lumina can run: an Aniyomi or Mihon .apk, or a .js made for Lumina, Mangayomi, Sora, Miru or Seanime' : e.message);
          }
          const id = String(info.pkg);
          if (!/^[\w.-]+$/.test(id)) throw new Error('Unexpected package name in the APK');
          await apkOp({ op: 'rename', id: tmpId, to: id });
          const sources: any[] = info.sources ?? [];
          const first = sources.find((s) => s.lang === 'en') ?? sources[0] ?? {};
          const meta: ExtMeta = {
            id,
            name: String(first.name ?? id),
            version: String(info.version ?? '1.0'),
            lang: sources.length > 1 ? 'all' : String(first.lang ?? 'all'),
            type: info.type === 'manga' ? 'manga' : 'anime',
            nsfw: false,
            description: `Added from ${new URL(url).hostname}.` + (first.baseUrl ? ` Site: ${String(first.baseUrl).replace(/^https?:\/\//, '')}` : ''),
            script: url,
            repo: 'custom',
            repoName: 'Added by you',
            apk: info.type === 'manga' ? 'Mihon/Tachiyomi' : 'Aniyomi',
          };
          const installed = await setInstalled({ ...getState().installed, [id]: { ...meta, installedAt: Date.now() } });
          return { installed, meta };
        }
        const { meta, code } = await loneScript(file.replace(/\.(js|ts)$/i, '') || 'extension', url, script!);
        const { id } = meta;
        await Native.storeSet({ key: `extcode:${id}`, value: code });
        forgetExtCode(id);
        const installed = await setInstalled({ ...getState().installed, [id]: { ...meta, installedAt: Date.now() } });
        return { installed, meta };
      },
      pickFile: async () => '',
      call: (id, method, args, ctx) => callExtension(id, method, args, (ctx ?? {}) as Record<string, unknown>),
    },
    net: { register: async (headers) => (await Native.registerHeaders({ headers: headers ?? {} })).key },
    dl: {
      start: async (req: DownloadRequest) => {
        // A site with a Cloudflare pass only answers with that pass, also for its files.
        const pass = <T extends { url: string; headers?: Record<string, string> }>(x: T): T => ({ ...x, headers: withPass(x.url, x.headers) });
        const full = { ...req, stream: req.stream && pass(req.stream), others: req.others?.map(pass), pages: req.pages?.map(pass) };
        return JSON.parse((await Native.dlStart({ request: JSON.stringify(full) })).task) as DownloadTask;
      },
      cancel: (id) => Native.dlCancel({ id }),
      remove: (id) => Native.dlRemove({ id }),
      list: async () => JSON.parse((await Native.dlList()).tasks) as DownloadTask[],
      space: () => Native.dlSpace(),
      openFolder: async () => {},
      onUpdate: (cb) => {
        const h = Native.addListener('dlUpdate', (e) => cb(JSON.parse(e.task)));
        return () => void h.then((x) => x.remove());
      },
    },
    browser: {
      ownScreen: true,
      open: async (url) => {
        const r = await Native.browse({ url });
        // A check done there counts for JS extensions too (APK ones share the cookies themselves).
        if (!cfClearance(r.cookie)) return;
        cfPass[new URL(url).origin] = { ua: r.userAgent, cookie: r.cookie };
        localStorage.setItem(CF_KEY, JSON.stringify(cfPass));
      },
      clear: async () => {
        for (const k of Object.keys(cfPass)) delete cfPass[k];
        localStorage.removeItem(CF_KEY);
        await Native.clearCookies();
      },
      siteOf: async (id) => {
        if (!getState().installed[id]?.apk) return '';
        const info = await apkOp({ op: 'info', id });
        const sources: any[] = (info?.sources ?? []).filter((s: any) => /^https?:\/\//i.test(s?.baseUrl ?? ''));
        return String((sources.find((s) => s.lang === 'en') ?? sources[0])?.baseUrl ?? '');
      },
    },
    openExternal: (url) => Native.openExternal({ url }),
    oldApp: {
      version: async () => (await Native.oldApp({ act: 'version' })).version ?? '',
      open: async () => void (await Native.oldApp({ act: 'open' })),
      uninstall: async () => void (await Native.oldApp({ act: 'uninstall' })),
    },
    update: {
      target: 'android',
      canInstall: true,
      fetchJson: async (url) => {
        if (!/^https?:\/\//.test(url)) throw new Error('Update links must start with http(s)://');
        const r = await CapacitorHttp.get({ url, headers: { Accept: 'application/vnd.github+json, application/json' }, responseType: 'text' });
        const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
        try {
          return JSON.parse(text);
        } catch {
          throw new Error(r.status >= 400 ? `Update source answered ${r.status}.` : 'The update source did not return JSON.');
        }
      },
      download: async (url, sha256) => (await Native.updateDownload({ url, sha256 })).path,
      install: (file) => Native.updateInstall({ path: file }),
      onProgress: (cb) => {
        const h = Native.addListener('updateProgress', (e) => cb(e));
        return () => void h.then((x) => x.remove());
      },
    },
  };

  void App.addListener('backButton', () => {
    if (!handleBack()) void App.minimizeApp();
  });
}
