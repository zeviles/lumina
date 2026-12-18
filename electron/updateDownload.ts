// Downloads an app update into `dir`: one verified file, resumable, with retries. Kept apart from main.ts so it
// can be tested on its own.
import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import fsp from 'fs/promises';
import https from 'https';
import path from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { net } from 'electron';

export async function downloadUpdate(
  send: (channel: string, data: { received: number; total: number }) => void,
  url: string,
  sha256: string | undefined,
  dir: string,
  appVersion: string,
): Promise<string> {
  await fsp.mkdir(dir, { recursive: true });
  const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'Lumina-update.exe').replace(/[^\w.-]/g, '_');
  const file = path.join(dir, name);
  const want = sha256?.toLowerCase();
  const fileHash = async (f: string) => {
    const h = crypto.createHash('sha256');
    await pipeline(fs.createReadStream(f), h);
    return h.digest('hex');
  };
  // Already downloaded and intact (e.g. a retry after the install didn't start): use it as it is.
  if (want && fs.existsSync(file) && (await fileHash(file).catch(() => '')) === want) {
    const size = (await fsp.stat(file)).size;
    send('update:progress', { received: size, total: size });
    return file;
  }
  // Clear out what older updates left, file by file; anything still in use is simply left behind.
  for (const old of await fsp.readdir(dir).catch(() => [] as string[])) {
    if (old === 'install.log' || old === 'installing.lock') continue;
    await fsp.rm(path.join(dir, old), { recursive: true, force: true }).catch(() => {});
  }
  // Up to three tries, each writing its own file that only takes the real name once it's complete and verified.
  // A file that comes out wrong (a proxy, antivirus or flaky connection changed it) is thrown away and fetched
  // again from scratch, the last time through Node's own connection instead of Chromium's (no cache, no
  // resuming), so one bad download never ends the update.
  let lastBad = '';
  for (const how of ['chromium', 'chromium-fresh', 'node'] as const) {
    // Started as the computer wakes up (or the Wi-Fi drops): wait for the connection instead of failing every try at once.
    await waitOnline(45_000);
    const part = path.join(dir, `${name}.${crypto.randomBytes(4).toString('hex')}.part`);
    const got = await fetchFile(how, url, part, appVersion, send).catch(async (err) => {
      await fsp.rm(part, { force: true }).catch(() => {});
      lastBad = (err as Error).message;
      return null;
    });
    if (!got) continue;
    const hash = await fileHash(part);
    if (!want || hash === want) {
      send('update:progress', { received: got.received, total: got.received });
      return placeFile(part, file, dir, name);
    }
    await fsp.rm(part, { force: true }).catch(() => {});
    lastBad = 'checksum';
    console.warn(`[update] ${how} download of ${name} came out wrong: ${got.received} bytes, sha256 ${hash}, expected ${want}`);
  }
  if (lastBad === 'checksum') {
    throw new Error('The update downloaded three times but never matched GitHub\'s checksum, so nothing was installed. Something on this network may be changing downloads.');
  }
  throw new Error(`The download didn't finish (${lastBad || 'no answer'}). Check your connection and try again.`);
}

type Send = (channel: string, data: { received: number; total: number }) => void;

/** Downloads `url` into `part`. "chromium" resumes dropped connections; the others always start from zero. */
async function fetchFile(how: 'chromium' | 'chromium-fresh' | 'node', url: string, part: string, appVersion: string, send: Send) {
  let total = 0;
  let received = 0;
  let last = 0;
  let lastErr = '';
  const tick = () => {
    if (Date.now() - last > 150) {
      last = Date.now();
      send('update:progress', { received, total });
    }
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) {
      await new Promise((res) => setTimeout(res, 1500 * attempt));
      await waitOnline(30_000);
    }
    const have = how === 'chromium' && fs.existsSync(part) ? (await fsp.stat(part)).size : 0;
    try {
      if (how === 'node') {
        received = 0;
        total = await nodeGet(url, part, appVersion, (n, t) => {
          received = n;
          total = t;
          tick();
        });
        received = (await fsp.stat(part)).size;
      } else {
        const r = await net.fetch(url, {
          cache: 'no-store',
          headers: { 'User-Agent': `Lumina/${appVersion}`, 'Cache-Control': 'no-cache', ...(have ? { Range: `bytes=${have}-` } : {}) },
        } as any);
        if (r.status === 416 && have && total && have >= total) break; // already complete
        if (!r.ok || !r.body) throw new Error(`server answered ${r.status}`);
        const resumed = r.status === 206 && have > 0;
        const len = Number(r.headers.get('content-length')) || 0;
        total = resumed ? have + len : len;
        received = resumed ? have : 0;
        const body = Readable.fromWeb(r.body as any);
        body.on('data', (chunk: Buffer) => {
          received += chunk.length;
          tick();
        });
        await pipeline(body, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
        received = (await fsp.stat(part)).size;
      }
      if (!total || received >= total) return { received, total };
      lastErr = 'the connection closed early';
    } catch (err) {
      lastErr = (err as Error).message;
    }
  }
  throw new Error(lastErr || 'no answer');
}

/** Resolves once the computer has a connection again, or after `ms` either way. */
async function waitOnline(ms: number) {
  const end = Date.now() + ms;
  while (!net.isOnline() && Date.now() < end) await new Promise((res) => setTimeout(res, 1000));
}

// Node looks names up with the system's resolver only (Chromium's requests already fall back to encrypted DNS, see
// configureHostResolver in main.ts). When the system can't find github.com, public resolvers are asked instead.
const publicDns = new dns.Resolver({ timeout: 4000, tries: 2 });
publicDns.setServers(['1.1.1.1', '8.8.8.8', '9.9.9.9']);
const lookupWithFallback = ((host: string, opts: dns.LookupOptions, cb: (...a: any[]) => void) => {
  dns.lookup(host, opts, (err, address: any, family?: number) => {
    if (!err) return cb(null, address, family);
    publicDns.resolve4(host, (err2, found) => {
      if (err2 || !found?.length) return cb(err);
      if (opts?.all) cb(null, found.map((a) => ({ address: a, family: 4 })));
      else cb(null, found[0], 4);
    });
  });
}) as unknown as typeof dns.lookup;

/** Plain HTTPS download through Node (follows GitHub's redirect to its file server). Resolves to the size. */
function nodeGet(url: string, dest: string, appVersion: string, progress: (n: number, total: number) => void, hops = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': `Lumina/${appVersion}`, 'Cache-Control': 'no-cache' }, timeout: 30_000, lookup: lookupWithFallback }, (res) => {
      const code = res.statusCode ?? 0;
      if (code >= 300 && code < 400 && res.headers.location && hops < 8) {
        res.resume();
        return void nodeGet(new URL(res.headers.location, url).toString(), dest, appVersion, progress, hops + 1).then(resolve, reject);
      }
      if (code !== 200) {
        res.resume();
        return reject(new Error(`server answered ${code}`));
      }
      const total = Number(res.headers['content-length']) || 0;
      let n = 0;
      res.on('data', (c: Buffer) => progress((n += c.length), total));
      pipeline(res, fs.createWriteStream(dest)).then(() => resolve(total), reject);
    });
    req.on('timeout', () => req.destroy(new Error('the connection stalled')));
    req.on('error', reject);
  });
}

async function placeFile(part: string, file: string, dir: string, name: string): Promise<string> {
  // Into place. If an old copy under that name is still locked, keep a fresh name instead.
  let dest = file;
  await fsp.rm(file, { force: true }).catch(() => {});
  try {
    await fsp.rename(part, dest);
  } catch {
    dest = path.join(dir, `${path.parse(name).name}-${crypto.randomBytes(3).toString('hex')}${path.parse(name).ext}`);
    await fsp.rename(part, dest);
  }
  return dest;
}
