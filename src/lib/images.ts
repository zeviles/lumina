// Pictures on any connection: covers come from Lumina's own store when they were here before (electron/pictures.ts,
// Pictures.java), else in the size that's needed, what is on screen first and small ones first on a slow line. One
// that fails to load is tried again (a few times, and as soon as the connection is back) instead of staying empty.
import { getState } from '../state';

// ── How fast is this line? ──
// The browser's own guess is often missing or wrong, so covers that came from the network are timed as well. Kept
// between starts: the first screen after opening Lumina already loads the right way.
const LINE = 'lumina.coverMs.v1';
let coverMs = Number(localStorage.getItem(LINE)) || 0;
let lineSaved = 0;
/** Timed since Lumina started, and when last: enough of them say more than the browser does. */
let timed = 0;
let timedAt = 0;
function noteLoad(ms: number, small: boolean, together: number) {
  if (ms < 60) return; // from the store or memory: says nothing about the line
  if (small) ms *= 2.5; // a small one is a quarter of the size
  // Thirty at once share the line: each takes longer, and that doesn't make it a slow one.
  if (together > 6) ms /= Math.min(4, together / 6);
  timed++;
  timedAt = Date.now();
  coverMs = coverMs ? coverMs * 0.85 + ms * 0.15 : ms;
  if (Date.now() - lineSaved < 5000) return;
  lineSaved = Date.now();
  try {
    localStorage.setItem(LINE, String(Math.round(coverMs)));
  } catch {
    /* only a hint */
  }
}
/** A connection on which a big cover would take noticeable time (mobile data saving included). */
export function slowLine(): boolean {
  const c = (navigator as { connection?: { effectiveType?: string; downlink?: number; saveData?: boolean } }).connection;
  if (c?.saveData) return true;
  // The browser's guess stays bad for minutes after one slow answer: covers that just came quickly know better.
  if (timed >= 5 && Date.now() - timedAt < 60_000) return coverMs > 900;
  return coverMs > 900 || (!!c && ((!!c.effectiveType && c.effectiveType !== '4g') || (!!c.downlink && c.downlink < 1.2)));
}

/** Not on mobile data or data saving: things you'll probably open next may be fetched ahead. */
export function roomy(): boolean {
  const c = (navigator as { connection?: { saveData?: boolean; type?: string } }).connection;
  return navigator.onLine !== false && !c?.saveData && c?.type !== 'cellular';
}

/** Fine for one video, not for several at once (the browser's figure, in Mbit/s, stops at 10). */
export function thinLine(): boolean {
  const d = (navigator as { connection?: { downlink?: number } }).connection?.downlink;
  return slowLine() || (!!d && d < 6);
}

/** Nothing loaded over it yet: treated as slow until the first covers say otherwise. */
const unknownLine = () => !coverMs;

/** A cover through Lumina's picture store. `key`: its request headers (headerKey in extensions.ts), '0' for none. */
export function coverUrl(url: string, key = '0'): string {
  if (!/^https?:\/\//.test(url) || /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url)) return url;
  const bases = window.lumina.coverBases;
  // A phone's WebView asks one address for six things at a time at most: the covers are spread over several.
  let at = 0;
  if (bases) for (let i = 0; i < url.length; i++) at = (at * 31 + url.charCodeAt(i)) >>> 0;
  return `${bases?.[at % bases.length] ?? window.lumina.proxyBase}?k=${key}&pic=cover&u=${encodeURIComponent(url)}`;
}

// AniList keeps every cover in three sizes under the same name: small (100 px, 8 KB), medium (230 px, 35 KB)
// and large (460 px, 130 KB).
const ANILIST = /(anilistcdn\/media\/(?:anime|manga)\/cover\/)(small|medium|large)\//;
const MANGADEX = /(uploads\.mangadex\.org\/covers\/.+)\.(256|512)\.jpg$/;

// Episode pictures are often 1280 px wide or badly packed: the same sites have small ones next to them.
const TVDB = /(artworks\.thetvdb\.com\/banners\/.*episodes?\/.+?)(?:_t)?\.jpg$/; // _t: 640 px, a fifth of the size
const CRUNCHY = /(img1\.ak\.crunchyroll\.com\/i\/.+)_full\.jpg$/; // _large: 200 px, a sixth

// Kitsu: tiny (110 px, 8 KB), small, medium (390 px, 40 KB), large; banners from tiny (33 KB) to large (85 KB).
const KITSU = /(media\.kitsu\.(?:app|io)\/(?:anime|manga)\/(poster|cover)_images\/\d+\/)(?:tiny|small|medium|large)\.(?=\w+(?:$|\?))/;
const sizes = new Map<string, string[]>();
/** Smaller versions of a picture whose names can't be told from its own, smallest first. */
export function noteSmall(url?: string, ...small: (string | undefined)[]) {
  if (!url || KITSU.test(url) || sizes.has(url)) return;
  sizes.set(url, small.filter((s): s is string => !!s && s !== url));
  if (sizes.size > 2000) sizes.delete(sizes.keys().next().value!);
}
/** Kitsu's sizes of this picture: the tiny one, the one for a card, the big one. */
function kitsuSizes(url: string): string[] | null {
  const m = KITSU.exec(url);
  if (m) return (m[2] === 'poster' ? ['tiny', 'medium', 'large'] : ['tiny', 'large']).map((s) => url.replace(KITSU, `$1${s}.`));
  const known = sizes.get(url);
  return known ? [...known, url] : null;
}

/** The sizes of a cover to show one after the other, for a picture `wide` CSS pixels across. */
export function coverSteps(url: string, wide: number): string[] {
  if (!url) return [];
  const need = wide * Math.min(3, window.devicePixelRatio || 1);
  const want = getState()?.settings.coverQuality ?? 'auto';
  const light = want === 'fast' || (want === 'auto' && (slowLine() || unknownLine()));
  if (ANILIST.test(url)) {
    const at = (s: string) => url.replace(ANILIST, `$1${s}/`);
    if (need <= 110) return [at('small')];
    const out = light ? [at('small'), at('medium')] : [at('medium')];
    // A bit of enlarging doesn't show; sharper only when it would, and when it costs no waiting.
    if (want !== 'fast' && need > (want === 'sharp' ? 240 : light ? 480 : 270)) out.push(at('large'));
    return out;
  }
  const kitsu = kitsuSizes(url);
  if (kitsu) {
    if (need <= 110) return [kitsu[0]];
    const banner = wide > 1000;
    const fit = kitsu.slice(0, banner || (want !== 'fast' && !light && need > (want === 'sharp' ? 390 : 480)) ? undefined : 2);
    return light ? fit : fit.slice(1);
  }
  if (MANGADEX.test(url)) return need > (want === 'sharp' ? 256 : 400) && !light ? [url.replace(MANGADEX, '$1.256.jpg'), url] : [url.replace(MANGADEX, '$1.256.jpg')];
  if (TVDB.test(url) && need <= 700) return [url.replace(TVDB, '$1_t.jpg')];
  if (CRUNCHY.test(url) && (need <= 230 || light)) return [url.replace(CRUNCHY, '$1_large.jpg')];
  return [url];
}

/** The 8 KB version of a cover, for when the bigger one keeps you waiting. '' when there is none or `url` is it. */
export const tinyCover = (url: string) => {
  if (ANILIST.test(url)) return url.includes('/cover/small/') ? '' : url.replace(ANILIST, '$1small/');
  const tiny = kitsuSizes(url)?.[0] ?? '';
  return tiny === url ? '' : tiny;
};

// ── A video is playing ──
// The pages behind the player keep their pictures for later: a banner is ten seconds of a slow line, taken from the video.
let playing = false;
const after = new Set<() => void>();
export function videoOn(on: boolean) {
  playing = on;
  if (on) return;
  for (const go of [...after]) go();
  after.clear();
  pump();
}

// ── What's on screen first ──
/** Covers that were shown since Lumina started: there at once, no waiting for its turn. */
const shown = new Set<string>();
export const wasShown = (url: string) => shown.has(url);
const observers = new Map<string, IntersectionObserver>();
const calls = new WeakMap<Element, () => void>();
function observer(margin: string): IntersectionObserver {
  let io = observers.get(margin);
  if (!io) {
    io = new IntersectionObserver(
      (list) => {
        for (const e of list) if (e.isIntersecting) calls.get(e.target)?.();
      },
      // scrollMargin: the same for rows that scroll sideways.
      { rootMargin: margin, scrollMargin: margin } as IntersectionObserverInit,
    );
    observers.set(margin, io);
  }
  return io;
}
/**
 * Calls `go` once `el` is on screen or close to it. On a slow line the ones close to it wait until everything on
 * screen is there.
 */
export function whenNear(el: Element, go: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return go(), () => {};
  if (playing && !el.closest('.player')) {
    let stop = () => {};
    const start = () => void (stop = whenNear(el, go));
    after.add(start);
    return () => (after.delete(start), stop());
  }
  // On screen already: no waiting for the observer's first report.
  const r = el.getBoundingClientRect();
  if (r.width && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth) return go(), () => {};
  const watching: IntersectionObserver[] = [];
  let over = false;
  const stop = () => {
    over = true;
    for (const io of watching) io.unobserve(el);
    calls.delete(el);
  };
  const watch = (margin: string) => {
    if (over) return;
    const io = observer(margin);
    watching.push(io);
    io.observe(el);
  };
  calls.set(el, () => (stop(), go()));
  // Then further and further ahead whenever nothing on screen waits, so scrolling down meets covers that are there.
  const ahead = slowLine() || unknownLine() ? ['0px', '400px', '1000px', '1800px'] : ['900px', '1800px'];
  void (async () => {
    for (const [i, m] of ahead.entries()) {
      if (i) await quiet(true);
      if (over || (i > 1 && !roomy())) return;
      watch(m);
    }
  })();
  return stop;
}

/** First pictures still on their way. Sharper copies wait for these. */
const first = new Set<object>();
const sharper: (() => void)[] = [];
let sharpening = 0;
const quietly: (() => void)[] = [];
/**
 * Resolves once the covers on screen are there: for everything that would only slow them down (banners, looking up
 * other editions). At once on a fast line unless `always`.
 */
export function quiet(always = false): Promise<void> {
  if (!always && !slowLine() && !unknownLine()) return Promise.resolve();
  // A page that just opened hasn't asked for its covers yet.
  return new Promise((res) => setTimeout(() => (quietly.push(res), pump()), 500));
}
function pump() {
  if (first.size === 0) for (const go of quietly.splice(0)) go();
  const lanes = slowLine() ? 2 : 6;
  while (!playing && sharper.length && sharpening < lanes && (first.size === 0 || !slowLine())) sharper.shift()!();
}
/** Times a first picture and holds the sharper ones back until it's there. Call the result when it loaded or failed. */
export function firstLoad(url: string): (ok: boolean) => void {
  // A banner is as big as ten covers: it says nothing about them, and they don't wait for it.
  if (/\/banner\/|\/cover_images?\//.test(url)) return (ok) => void (ok && shown.add(url));
  const me = {};
  const t0 = performance.now();
  first.add(me);
  const together = first.size;
  // One that never answers doesn't hold up the rest.
  const giveUp = setTimeout(() => (first.delete(me), pump()), 8000);
  let over = false;
  return (ok) => {
    if (over) return;
    over = true;
    clearTimeout(giveUp);
    first.delete(me);
    if (ok) {
      shown.add(url);
      noteLoad(performance.now() - t0, /\/cover\/small\/|\/tiny[.-]/.test(url), together);
    }
    pump();
  };
}
/** Fetches a sharper copy behind the one on screen. Resolves once it can be swapped in. */
export function sharpen(url: string): { ready: Promise<boolean>; stop: () => void } {
  let stop = () => {};
  const ready = new Promise<boolean>((res) => {
    const job = () => {
      sharpening++;
      const pic = new Image();
      const end = (ok: boolean) => {
        pic.onload = pic.onerror = null;
        sharpening--;
        if (ok) shown.add(url);
        res(ok);
        pump();
      };
      pic.decoding = 'async';
      pic.dataset.noretry = '';
      (pic as { fetchPriority?: string }).fetchPriority = 'low';
      pic.onload = () => end(true);
      pic.onerror = () => end(false);
      pic.src = coverUrl(url);
      stop = () => {
        if (!pic.onload) return;
        end(false);
        pic.src = '';
      };
    };
    sharper.push(job);
    stop = () => {
      const i = sharper.indexOf(job);
      if (i >= 0) sharper.splice(i, 1);
      res(false);
    };
    pump();
  });
  return { ready, stop: () => stop() };
}

// ── Ahead of the page they are for ──
/** Pictures fetched ahead. Held on to, so the page that shows them has them in the same moment. */
const held = new Map<string, HTMLImageElement>();
const HELD_MAX = 30;
/** Fetches a picture that will be wanted in a moment (a banner before its title is opened). */
export function warm(url?: string | null, now = false): Promise<void> {
  if (!url || navigator.onLine === false || (playing && !now)) return Promise.resolve();
  const had = held.get(url);
  if (had) {
    held.delete(url);
    held.set(url, had);
    return Promise.resolve();
  }
  const pic = new Image();
  pic.dataset.noretry = '';
  pic.decoding = 'async';
  (pic as { fetchPriority?: string }).fetchPriority = now ? 'high' : 'low';
  held.set(url, pic);
  if (held.size > HELD_MAX) held.delete(held.keys().next().value!);
  return new Promise((res) => {
    pic.onload = () => void pic.decode().catch(() => {}).then(() => (shown.add(url), res()));
    pic.onerror = () => (held.delete(url), res());
    pic.src = coverUrl(url);
  });
}
let warming = 0;
/** The banners of the first results, two at a time once the covers on screen are there. Not on mobile data or a slow line. */
export async function warmBanners(list: { bannerImage?: string | null }[], most = 6) {
  const mine = ++warming;
  await quiet(true);
  const urls = [...new Set(list.slice(0, most).flatMap((m) => m.bannerImage ?? []))];
  const go = async () => {
    // Another search since: those come first.
    while (urls.length && mine === warming && roomy() && !slowLine()) await warm(urls.shift());
  };
  await Promise.all([go(), go()]);
}

// ── Trying again ──
const WAITS = [1200, 4000, 12_000, 30_000];
const tries = new WeakMap<HTMLImageElement, { src: string; n: number }>();
const failed = new Set<WeakRef<HTMLImageElement>>();
let started = false;

function reload(img: HTMLImageElement, src: string) {
  // Gone from the page, or showing something else by now (its own fallback).
  if (img.isConnected && img.src === src && !(img.complete && img.naturalWidth > 0)) img.src = src; // setting it again starts a new request
}

/** Watches every picture in the app. Called once at start. */
export function startImageRetry() {
  if (started) return;
  started = true;
  document.addEventListener(
    'error',
    (e) => {
      const img = e.target;
      if (!(img instanceof HTMLImageElement) || !/^(https?|lumina-media):/.test(img.src) || 'noretry' in img.dataset) return;
      const src = img.src;
      const t = tries.get(img);
      const n = t?.src === src ? t.n : 0;
      tries.set(img, { src, n: n + 1 });
      if (navigator.onLine === false || n >= WAITS.length) {
        failed.add(new WeakRef(img));
        return;
      }
      setTimeout(() => reload(img, src), WAITS[n]);
    },
    true, // "error" doesn't bubble
  );
  window.addEventListener('online', () => {
    for (const ref of failed) {
      const img = ref.deref();
      if (!img) continue;
      tries.delete(img);
      reload(img, img.src);
    }
    failed.clear();
  });
}
