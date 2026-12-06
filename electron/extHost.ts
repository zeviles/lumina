// Runs extensions in a separate utility process, each inside its own vm context.
// Extensions only get a small set of globals (fetch, URL, timers...): no fs, no require.
import vm from 'node:vm';
import fs from 'node:fs';
import { EXT_METHODS } from '../src/lib/repoParse';

type Mod = Record<string, any>;
const cache = new Map<string, { mtime: number; mod: Mod }>();

function load(file: string): Mod {
  const st = fs.statSync(file);
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.mod;
  const code = fs.readFileSync(file, 'utf8');
  const module = { exports: {} as Mod };
  const sandbox: Record<string, unknown> = {
    module,
    exports: module.exports,
    console,
    fetch: (input: any, init?: any) => fetch(input, init),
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
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: file, timeout: 3000 });
  const mod = (sandbox.module as { exports: Mod }).exports;
  cache.set(file, { mtime: st.mtimeMs, mod });
  return mod;
}

process.parentPort.on('message', async (e) => {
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
      result = mod.settings ?? [];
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
    process.parentPort.postMessage({ reqId, ok: true, result: JSON.parse(JSON.stringify(result ?? null)) });
  } catch (err: any) {
    process.parentPort.postMessage({ reqId, ok: false, error: String(err?.message ?? err) });
  }
});
