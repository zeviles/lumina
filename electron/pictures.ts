// Pictures: covers and manga pages.
//  • One download per picture, shared by everyone who asks for it, and shown while it is still arriving.
//  • Covers are kept on disk, big ones made smaller, so they show at once the next time (offline too).
//  • The last pages read are in memory, and on disk as well for opening a chapter again after a restart.
// Android does the same in Pictures.java: keep the rules of both alike.
import { nativeImage } from 'electron';
import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

type Get = (url: string, headers: Record<string, string>, signal: AbortSignal, second?: boolean) => Promise<Response>;
type Head = { status: number; type: string; length: number };

/** No answer after this long: asked a second time next to it, and the first to answer is used. */
const HURRY_MS = 900;
/** The line broke (no answer at all, not a refusal): asked again after these, as long as someone waits for it. */
const AGAIN = [250, 600, 1200, 2000, 3000];
/** It stopped in the middle for this long: the connection hangs. The rest is asked for again. */
const STALL_MS = 2500;
const RESTARTS = 4;
/** Nothing at all for this long: given up. */
const SILENT_MS = 20_000;
/**
 * How long an answer usually takes right now. On a line where everything takes seconds (bad reception, a big download
 * next to it) those limits stretch along: asking for every picture twice there only makes all of them later.
 */
let usual = 0;
// One that hung for long says nothing about the others.
const noteAnswer = (all: number, ms = Math.min(all, 1500)) => void (usual = usual ? usual * 0.6 + ms * 0.4 : ms);
const patient = (ms: number, times: number, max: number) => Math.min(max, Math.max(ms, usual * times));

/** An answer from a server that is sometimes silent for one request (a dead connection, one bad server of many). */
/** An answer, also when the line breaks for a moment. */
async function sure(get: Get, url: string, headers: Record<string, string>, all: AbortSignal) {
  for (let n = 0; ; n++) {
    try {
      return await hurried(get, url, headers, all);
    } catch (e) {
      if (all.aborted || n >= AGAIN.length) throw e;
      await new Promise((r) => setTimeout(r, AGAIN[n]));
      if (all.aborted) throw e;
    }
  }
}
async function hurried(get: Get, url: string, headers: Record<string, string>, all: AbortSignal): Promise<{ r: Response; stop: () => void }> {
  const ctls: AbortController[] = [];
  const ask = async (second = false) => {
    const t0 = Date.now();
    const c = new AbortController();
    ctls.push(c);
    const stop = () => c.abort();
    if (all.aborted) stop();
    all.addEventListener('abort', stop, { once: true });
    const r = await get(url, headers, c.signal, second);
    noteAnswer(Date.now() - t0);
    return { r, c, stop };
  };
  const first = ask();
  let t: NodeJS.Timeout | undefined;
  let both = false;
  const second = new Promise<Awaited<ReturnType<typeof ask>>>((res, rej) => {
    t = setTimeout(() => ((both = true), ask(true).then(res, rej)), patient(usual ? HURRY_MS : HURRY_MS * 2, 2.5, 5000));
    // Refused at once: no second one. Failed later: the second may still make it.
    first.catch((e) => both || (clearTimeout(t), rej(e)));
  });
  second.catch(() => {});
  try {
    const won = await Promise.any([first, second]);
    for (const c of ctls) if (c !== won.c) c.abort();
    return won;
  } catch (e) {
    throw (e as AggregateError).errors?.[0] ?? e;
  } finally {
    clearTimeout(t);
  }
}
/** Nobody waits for it any more (scrolled past, chapter closed): stopped after this long. */
const LEFT_MS = 400;
/** Pages kept in memory, so turning back and opening the next chapter are instant. */
const PAGES_MAX = 128 * 1024 * 1024;
/** And on disk. */
const PAGES_DISK = 120 * 1024 * 1024;
const ITEM_MAX = 16 * 1024 * 1024;
/** Covers bigger than this are kept as a smaller copy. */
const SHRINK_FROM = 90 * 1024;
const COVER_WIDE = 480;
/** A banner (wider than two screens are high) keeps enough to fill a window. */
const BANNER_WIDE = 1600;

const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': '*' };

/** What a picture is, from its first bytes: many hosts label them wrong or not at all. '' = not a picture. */
export function pictureType(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
  if (b[0] === 0x47 && b[1] === 0x49) return 'image/gif';
  if (b[0] === 0x42 && b[1] === 0x4d) return 'image/bmp';
  const text = Buffer.from(b.subarray(0, 256)).toString('latin1');
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  if (text.slice(4, 8) === 'ftyp' && /avi[fs]|mif1/.test(text.slice(8, 32))) return 'image/avif';
  if (text.startsWith('\xff\x0a') || text.slice(4, 8) === 'JXL ') return 'image/jxl';
  if (/^\s*(<\?xml[^>]*>\s*)?<svg/i.test(text)) return 'image/svg+xml';
  return '';
}

/** One picture on its way: whoever asks for it meanwhile reads along. */
class Flight {
  chunks: Uint8Array[] = [];
  size = 0;
  state: 'loading' | 'done' | 'failed' = 'loading';
  readers = 0;
  head: Promise<Head>;
  private wake = new Set<() => void>();
  private ctl = new AbortController();
  private left?: NodeJS.Timeout;

  constructor(url: string, headers: Record<string, string>, get: Get, end: (f: Flight, head: Head | null) => void) {
    const silent = setTimeout(() => this.ctl.abort(), patient(SILENT_MS, 8, 45_000));
    const stop = (state: 'done' | 'failed', head: Head | null) => {
      clearTimeout(silent);
      this.state = state;
      end(this, head);
      for (const w of this.wake) w();
    };
    const headOf = (r: Response): Head => ({
      status: r.status,
      type: r.headers.get('content-type') || '',
      // Packed on the way: the length is the packed one, and what arrives here is not.
      length: r.headers.get('content-encoding') ? 0 : Number(r.headers.get('content-length') || 0),
    });
    /** Reads one answer to its end. false: it stalled or broke off. `skip`: what an earlier answer brought already. */
    const drain = async (r: Response, halt: () => void) => {
      const reader = r.body?.getReader();
      let skip = this.size;
      while (reader) {
        let t: NodeJS.Timeout | undefined;
        const late = new Promise<null>((res) => (t = setTimeout(res, patient(STALL_MS, 3, 12_000), null)));
        const got = await Promise.race([reader.read(), late]).catch(() => null);
        clearTimeout(t);
        if (!got) return halt(), false;
        if (got.done) return true;
        let part = got.value;
        if (skip) {
          const cut = Math.min(skip, part.length);
          // Some sites send another version of the picture the second time: the two don't fit together.
          if (!this.same(this.size - skip, part.subarray(0, cut))) throw new Error('Another picture came the second time');
          skip -= cut;
          part = part.subarray(cut);
          if (!part.length) continue;
        }
        this.chunks.push(part);
        this.size += part.length;
        for (const w of this.wake) w();
      }
      return true;
    };
    this.head = sure(get, url, headers, this.ctl.signal).then(
      (first) => {
        const head = headOf(first.r);
        clearTimeout(silent);
        void (async () => {
          let ans = first;
          for (let go = 0; ; go++) {
            const whole = await drain(ans.r, ans.stop);
            if (whole && !(head.length && this.size < head.length)) return stop('done', head);
            // Only the same picture can be carried on with: without a length there's no telling.
            if (go >= RESTARTS || this.ctl.signal.aborted || head.status !== 200 || !head.length) return stop('failed', head);
            ans = await sure(get, url, headers, this.ctl.signal);
            const again = headOf(ans.r);
            if (again.status !== 200 || again.length !== head.length) return ans.stop(), stop('failed', head);
          }
        })().catch(() => (this.ctl.abort(), stop('failed', head)));
        return head;
      },
      (e) => {
        stop('failed', null);
        throw e;
      },
    );
    this.head.catch(() => {});
  }

  /** Is this what arrived before, from byte `at` on? */
  private same(at: number, b: Uint8Array): boolean {
    let done = 0;
    for (const c of this.chunks) {
      if (at >= c.length) {
        at -= c.length;
        continue;
      }
      const n = Math.min(c.length - at, b.length - done);
      if (Buffer.compare(c.subarray(at, at + n), b.subarray(done, done + n))) return false;
      done += n;
      at = 0;
      if (done >= b.length) break;
    }
    return true;
  }

  body(signal?: AbortSignal): ReadableStream<Uint8Array> {
    let i = 0;
    let open = true;
    this.readers++;
    clearTimeout(this.left);
    const leave = () => {
      if (!open) return;
      open = false;
      if (--this.readers === 0 && this.state === 'loading') this.left = setTimeout(() => this.ctl.abort(), LEFT_MS);
    };
    signal?.addEventListener('abort', leave, { once: true });
    return new ReadableStream<Uint8Array>({
      pull: async (c) => {
        while (i >= this.chunks.length && this.state === 'loading') {
          await new Promise<void>((res) => {
            const w = () => (this.wake.delete(w), res());
            this.wake.add(w);
          });
        }
        if (i < this.chunks.length) return c.enqueue(this.chunks[i++]);
        leave();
        if (this.state === 'failed') c.error(new Error('The picture stopped halfway'));
        else c.close();
      },
      cancel: leave,
    });
  }
}

const fileOf = (ck: string) => crypto.createHash('sha1').update(ck).digest('hex');

/** Pictures kept in a folder, the ones not seen for longest thrown out first. */
function shelf(dir: string, limit: () => number) {
  const kept = new Map<string, { size: number; at: number }>();
  let keptBytes = 0;
  let listed = false;
  const ready = (async () => {
    await fsp.mkdir(dir, { recursive: true });
    const names = await fsp.readdir(dir);
    const stats = await Promise.all(names.map(async (n) => ({ n, st: await fsp.stat(path.join(dir, n)).catch(() => null) })));
    for (const { n, st } of stats.sort((a, b) => (a.st?.mtimeMs ?? 0) - (b.st?.mtimeMs ?? 0))) {
      if (!st || n.endsWith('.tmp')) {
        void fsp.rm(path.join(dir, n), { force: true }).catch(() => {});
        continue;
      }
      if (kept.has(n)) continue; // saved meanwhile
      kept.set(n, { size: st.size, at: st.mtimeMs });
      keptBytes += st.size;
    }
  })()
    .catch(() => {})
    .then(() => void (listed = true));
  const drop = (n: string) => {
    keptBytes -= kept.get(n)?.size ?? 0;
    kept.delete(n);
    return fsp.rm(path.join(dir, n), { force: true }).catch(() => {});
  };
  const trim = () => {
    const max = limit();
    if (keptBytes <= max) return;
    for (const n of [...kept.keys()]) {
      if (keptBytes <= max * 0.9) break;
      void drop(n);
    }
  };
  const save = async (n: string, body: Buffer) => {
    const tmp = path.join(dir, `${n}.tmp`);
    await fsp.writeFile(tmp, body);
    await fsp.rename(tmp, path.join(dir, n));
    keptBytes += body.length - (kept.get(n)?.size ?? 0);
    kept.delete(n);
    kept.set(n, { size: body.length, at: Date.now() });
    trim();
  };
  const read = async (n: string): Promise<Buffer | null> => {
    // Right after the start the folder is still being gone through: the file itself says whether it is there.
    if (!listed) {
      const early = await fsp.readFile(path.join(dir, n)).catch(() => null);
      if (early?.length && !early.includes('HTTP/1.1 502 Error')) return early;
      if (!early) return null;
    }
    const e = kept.get(n);
    if (!e) return null;
    const body = await fsp.readFile(path.join(dir, n)).catch(() => null);
    // Up to 1.0.23 an extension's page that broke off could get the error message written into it (and was kept, all green).
    if (!body?.length || body.includes('HTTP/1.1 502 Error')) return void drop(n), null;
    // Last used: the ones not seen for longest go first. Written to disk once a day at most.
    kept.delete(n);
    kept.set(n, e);
    if (Date.now() - e.at > 86400_000) {
      e.at = Date.now();
      void fsp.utimes(path.join(dir, n), new Date(), new Date()).catch(() => {});
    }
    return body;
  };
  return {
    save,
    read,
    async used() {
      await ready;
      return keptBytes;
    },
    async clear() {
      await ready;
      await Promise.all([...kept.keys()].map(drop));
    },
  };
}

export function pictures(dir: string, coverLimit: () => number, getPage: Get, getCover: Get) {
  const flights = new Map<string, Flight>();

  // ── Pages: in memory ──
  const pages = new Map<string, { type: string; body: Buffer }>();
  let pageBytes = 0;
  const keepPage = (k: string, v: { type: string; body: Buffer }) => {
    pageBytes += v.body.length - (pages.get(k)?.body.length ?? 0);
    pages.delete(k);
    pages.set(k, v);
    for (const [ok, ov] of pages) {
      if (pageBytes <= PAGES_MAX) break;
      pages.delete(ok);
      pageBytes -= ov.body.length;
    }
  };

  // ── On disk ──
  const covers = shelf(dir, coverLimit);
  const pageShelf = shelf(`${dir}-pages`, () => PAGES_DISK);
  // Making a cover smaller takes some 20 ms on the main thread: one at a time, with room in between.
  let shrinking = Promise.resolve();
  const keepCover = (n: string, body: Buffer, type: string) => {
    if (body.length <= SHRINK_FROM || !/jpeg|png/.test(type)) return void covers.save(n, body).catch(() => {});
    shrinking = shrinking.then(async () => {
      await new Promise((r) => setTimeout(r, 120));
      let small = body;
      try {
        const img = nativeImage.createFromBuffer(body);
        const { width, height } = img.getSize();
        const wide = width > height * 2.2 ? BANNER_WIDE : COVER_WIDE;
        if (width) {
          const out = (width > wide ? img.resize({ width: wide, quality: 'good' }) : img).toJPEG(82);
          if (out.length && out.length < body.length) small = out;
        }
      } catch {
        /* kept as it is */
      }
      await covers.save(n, small).catch(() => {});
    });
  };

  const answer = (body: Buffer, type: string) =>
    new Response(new Uint8Array(body), { status: 200, headers: { ...CORS, 'content-type': type, 'content-length': String(body.length), 'cache-control': 'max-age=86400' } });

  /** The picture from the network, shared with whoever is already fetching it. */
  async function load(get: Get, ck: string, url: string, headers: Record<string, string>, signal: AbortSignal | undefined, done: (body: Buffer, type: string) => void): Promise<Response> {
    let f = flights.get(ck);
    if (!f || f.state === 'failed') {
      f = new Flight(url, headers, get, (me, head) => {
        if (flights.get(ck) === me) flights.delete(ck);
        if (me.state !== 'done' || head?.status !== 200 || me.size > ITEM_MAX) return;
        const body = Buffer.concat(me.chunks);
        const type = pictureType(body);
        if (type) done(body, type);
      });
      flights.set(ck, f);
    }
    const flight = f;
    const body = flight.body(signal);
    const head = await flight.head;
    return new Response(body, {
      status: head.status,
      headers: { ...CORS, 'content-type': head.type || 'image/jpeg', ...(head.length ? { 'content-length': String(head.length) } : {}), 'cache-control': head.status === 200 ? 'max-age=86400' : 'no-store' },
    });
  }

  return {
    /** A manga page. */
    async page(ck: string, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
      const hit = pages.get(ck);
      if (hit) {
        pages.delete(ck);
        pages.set(ck, hit);
        return answer(hit.body, hit.type);
      }
      const n = fileOf(ck);
      const had = flights.has(ck) ? null : await pageShelf.read(n);
      if (had) {
        const type = pictureType(had) || 'image/jpeg';
        keepPage(ck, { body: had, type });
        return answer(had, type);
      }
      return load(getPage, ck, url, headers, signal, (body, type) => {
        keepPage(ck, { body, type });
        void pageShelf.save(n, body).catch(() => {});
      });
    },
    /** A cover: from this device if it was here before. */
    async cover(ck: string, url: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
      const n = fileOf(ck);
      const had = await covers.read(n);
      if (had) return answer(had, pictureType(had) || 'image/jpeg');
      return load(getCover, `cover ${ck}`, url, headers, signal, (body, type) => keepCover(n, body, type));
    },
    async usage() {
      return (await covers.used()) + (await pageShelf.used());
    },
    async clear() {
      pages.clear();
      pageBytes = 0;
      await Promise.all([covers.clear(), pageShelf.clear()]);
    },
  };
}
