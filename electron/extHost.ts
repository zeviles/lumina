// Runs extensions in a separate utility process, each inside its own vm context.
// Extensions only get a small set of globals (fetch, URL, timers...): no fs, no require.
import vm from 'node:vm';
import fs from 'node:fs';
import { webcrypto } from 'node:crypto';
import runtime from '../src/extRuntime/bundle.txt';
import { readMark } from '../src/lib/foreign';
import { EXT_METHODS } from '../src/lib/repoParse';

const port = process.parentPort;
/**
 * A vm context is no wall by itself: every object handed in leads to this realm's Function, and with it to
 * `process` and the disk. So: this realm compiles no code from strings (the flag in main.ts), `process` loses all
 * that reaches files, modules and programs, and what host code relies on can't be swapped for a trap.
 * `npm run check:sandbox` tries the known ways out; run it after changing anything here.
 */
function lockDown() {
  const gone = ['binding', '_linkedBinding', 'getBuiltinModule', 'mainModule', 'dlopen', 'kill', '_kill', '_debugProcess', '_debugEnd', 'execve', 'loadEnvFile', 'report', 'chdir', 'parentPort', 'argv', 'execPath', 'execArgv', 'stdin', 'openStdin', 'setSourceMapsEnabled', 'crash', 'crashReporter', 'takeHeapSnapshot', 'getCreationTime'];
  for (const k of gone) {
    if (!(k in process)) continue;
    try {
      Object.defineProperty(process, k, { value: undefined, writable: false, configurable: false });
    } catch {
      /* fixed by Electron (parentPort): it only reaches Lumina's own answers */
    }
  }
  for (const k of ['require', 'module', 'exports', '__filename', '__dirname']) delete (globalThis as any)[k];
  Object.defineProperty(Error, 'prepareStackTrace', { value: undefined, writable: false, configurable: false });
  for (const o of [Function, Map, Promise, Reflect, JSON]) Object.freeze(o);
  for (const o of [Function.prototype, Map.prototype, Promise.prototype]) Object.freeze(o);
}
const say = (how: 'log' | 'warn' | 'error') => (...a: unknown[]) => console[how](...a.map((x) => (typeof x === 'string' ? x : String((x as Error)?.message ?? x))));
/** Not the real console: that one leads to the process's own streams. */
const extConsole = { log: say('log'), info: say('log'), debug: say('log'), warn: say('warn'), error: say('error') };

type Mod = Record<string, any>;
const cache = new Map<string, { mtime: number; mod: Mod }>();

// ── Cloudflare: requests that hit a challenge are made by Lumina's browser engine instead (main process),
// which passes the check; later requests to that site go there directly.
const viaLumina = new Set<string>();
const cfWaiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
let cfSeq = 0;

function isChallenge(r: Response) {
  if (r.status !== 403 && r.status !== 503) return false;
  if (r.headers.get('cf-mitigated') === 'challenge') return true;
  return /cloudflare/i.test(r.headers.get('server') ?? '') && /text\/html/i.test(r.headers.get('content-type') ?? '');
}

/** The body as it goes over the line, and what it is when only the browser can tell (a form's boundary). */
async function bodyBase64(body: unknown, type: (t: string) => void): Promise<string | undefined> {
  if (body == null) return undefined;
  if (typeof body === 'string') return Buffer.from(body).toString('base64');
  if (body instanceof URLSearchParams) return type('application/x-www-form-urlencoded;charset=UTF-8'), Buffer.from(body.toString()).toString('base64');
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('base64');
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('base64');
  // FormData, Blob…: let a Request serialize it.
  const r = new Request('http://x/', { method: 'POST', body: body as any });
  type(r.headers.get('content-type') ?? '');
  return Buffer.from(await r.arrayBuffer()).toString('base64');
}

async function luminaFetch(url: string, init: any = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  new Headers(init.headers ?? {}).forEach((v, k) => (headers[k] = v));
  const body = await bodyBase64(init.body, (t) => t && (headers['content-type'] ??= t));
  const req = { url, method: init.method ?? 'GET', headers, body };
  const id = ++cfSeq;
  const res: any = await new Promise((resolve, reject) => {
    cfWaiting.set(id, { resolve, reject });
    port.postMessage({ cf: id, req });
  });
  const noBody = res.status === 204 || res.status === 304 || req.method === 'HEAD';
  const h = new Headers();
  for (const [k, v] of Object.entries(res.headers as Record<string, string>)) {
    if (k !== 'content-encoding' && k !== 'content-length') h.set(k, v);
  }
  return new Response(noBody ? null : Buffer.from(res.body, 'base64'), { status: res.status, statusText: res.statusText, headers: h });
}

/**
 * A page read (GET) on a line that drops things: no answer for a while, or the connection broke, and it is asked for
 * again. Anything that sends something goes out once.
 */
async function steadyFetch(input: any, init: any = {}): Promise<Response> {
  const method = String(init?.method ?? (typeof input === 'object' ? input?.method : '') ?? 'GET').toUpperCase() || 'GET';
  if (method !== 'GET' && method !== 'HEAD') return fetch(input, init);
  const given: AbortSignal | undefined = init?.signal ?? undefined;
  for (let n = 0; ; n++) {
    const ctl = new AbortController();
    // The last try has all the time it wants: some sites are just slow.
    const late = n < 2 ? setTimeout(() => ctl.abort(), [7000, 12_000][n]) : undefined;
    try {
      return await fetch(input, { ...init, signal: given ? AbortSignal.any([given, ctl.signal]) : ctl.signal });
    } catch (e) {
      const code = String((e as any)?.cause?.code ?? '');
      if (given?.aborted || n >= 3 || (!ctl.signal.aborted && !/ECONN(RESET|ABORTED)|ETIMEDOUT|EPIPE|ENETUNREACH|ENETDOWN|EAI_AGAIN|UND_ERR_(SOCKET|CONNECT)/.test(code))) throw e;
      await new Promise((r) => setTimeout(r, 300 + 900 * n));
    } finally {
      clearTimeout(late);
    }
  }
}

async function sandboxFetch(input: any, init?: any): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String(input?.url ?? input);
  let origin = '';
  try {
    origin = new URL(url).origin;
  } catch {
    return fetch(input, init);
  }
  if (!viaLumina.has(origin)) {
    const r = await steadyFetch(input, init);
    if (!isChallenge(r)) return r;
    void r.body?.cancel().catch(() => {});
    viaLumina.add(origin);
  }
  // A Request object carries its own method, headers and body.
  if (typeof input === 'object' && !(input instanceof URL) && input?.url) {
    const rq = input as Request;
    init = { method: rq.method, headers: rq.headers, body: rq.method !== 'GET' && rq.method !== 'HEAD' ? await rq.clone().arrayBuffer() : undefined, ...(init ?? {}) };
  }
  return luminaFetch(url, init);
}

function load(file: string): Mod {
  const st = fs.statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.mod;
  const code = fs.readFileSync(file, 'utf8');
  const module = { exports: {} as Mod };
  const sandbox: Record<string, unknown> = {
    module,
    exports: module.exports,
    console: extConsole,
    fetch: sandboxFetch,
    URL,
    URLSearchParams,
    Headers,
    AbortController,
    TextEncoder,
    TextDecoder,
    atob,
    btoa,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    structuredClone,
    crypto: webcrypto,
    Response,
    Request,
    Blob,
    FormData,
  };
  vm.createContext(sandbox);
  // Written for another app: its adapter runs it, in the same closed-off context.
  const other = readMark(code);
  if (other) {
    vm.runInContext(runtime, sandbox, { filename: 'extRuntime.js', timeout: 5000 });
    Object.assign(sandbox, { __format: other.format, __info: JSON.stringify(other.info), __code: other.code });
    vm.runInContext('module.exports = LuminaForeign.adapt(__format, JSON.parse(__info), __code, fetch)', sandbox, { filename: file, timeout: 5000 });
  } else vm.runInContext(code, sandbox, { filename: file, timeout: 3000 });
  const mod = (sandbox.module as { exports: Mod }).exports;
  cache.set(file, { mtime: st.mtimeMs, mod });
  return mod;
}

// An extension's stray promise must not take every other extension down with it.
process.on('uncaughtException', (e) => console.error('[ext] uncaught:', e));
process.on('unhandledRejection', (e) => console.error('[ext] unhandled rejection:', e));

port.on('message', async (e) => {
  const reply = e.data as { cfReply?: number; ok: boolean; result?: unknown; error?: string };
  if (reply.cfReply != null) {
    const w = cfWaiting.get(reply.cfReply);
    cfWaiting.delete(reply.cfReply);
    if (reply.ok) w?.resolve(reply.result);
    else w?.reject(new Error(reply.error ?? 'request failed'));
    return;
  }
  if (e.data.ping) return port.postMessage({ reqId: e.data.reqId, ok: true, result: null });
  const { reqId, file, method, args, ctx } = e.data as {
    reqId: number;
    file: string;
    method: string;
    args: unknown[];
    ctx: Record<string, unknown>;
  };
  try {
    const mod = load(file);
    let result: unknown;
    if (method === '__settings') {
      result = (typeof mod.settings === 'function' ? await mod.settings() : mod.settings) ?? [];
    } else if (method === '__methods') {
      result = Object.keys(EXT_METHODS).filter((k) => typeof mod[k] === 'function');
    } else {
      if (!(method in EXT_METHODS) || typeof mod[method] !== 'function') {
        throw new Error(`Extension does not implement ${method}()`);
      }
      // Pad to the method's arity so the context is always the last argument.
      const a = Array.from({ length: EXT_METHODS[method] }, (_, i) => (args ?? [])[i]);
      result = await mod[method](...a, ctx ?? {});
    }
    // Round-trip through JSON so nothing from the vm realm leaks out.
    port.postMessage({ reqId, ok: true, result: JSON.parse(JSON.stringify(result ?? null)) });
  } catch (err: any) {
    port.postMessage({ reqId, ok: false, error: String(err?.message ?? err) });
  }
});

lockDown();
