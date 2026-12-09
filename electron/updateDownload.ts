// Downloads an app update into `dir`: one verified file, resumable, with retries. Kept apart from main.ts so it
// can be tested on its own.
import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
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
  // Each download writes its own file and only takes the real name once it's complete and verified.
  const part = path.join(dir, `${name}.${crypto.randomBytes(4).toString('hex')}.part`);
  // Resumable: a dropped connection carries on from where it stopped (HTTP Range), up to 5 tries, instead
  // of failing the whole update. The checksum is taken from the finished file.
  let total = 0;
  let received = 0;
  let last = 0;
  let lastErr = '';
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await new Promise((res) => setTimeout(res, 1500 * attempt));
    const have = fs.existsSync(part) ? (await fsp.stat(part)).size : 0;
    try {
      const r = await net.fetch(url, {
        headers: { 'User-Agent': `Lumina/${appVersion}`, ...(have ? { Range: `bytes=${have}-` } : {}) },
      });
      if (r.status === 416 && have && total && have >= total) break; // already complete
      if (!r.ok || !r.body) throw new Error(`server answered ${r.status}`);
      const resumed = r.status === 206 && have > 0;
      const len = Number(r.headers.get('content-length')) || 0;
      total = resumed ? have + len : len;
      received = resumed ? have : 0;
      const body = Readable.fromWeb(r.body as any);
      body.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (Date.now() - last > 150) {
          last = Date.now();
          send('update:progress', { received, total });
        }
      });
      await pipeline(body, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }));
      if (!total || received >= total) {
        lastErr = '';
        break;
      }
      lastErr = 'the connection closed early';
    } catch (err) {
      lastErr = (err as Error).message;
    }
  }
  if (lastErr) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw new Error(`The download didn't finish (${lastErr}). Check your connection and try again.`);
  }
  const got = await fileHash(part);
  send('update:progress', { received, total: total || received });
  if (want && got !== want) {
    await fsp.rm(part, { force: true }).catch(() => {});
    throw new Error('The downloaded update is damaged or was changed (checksum mismatch). Nothing was installed. Try again.');
  }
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
