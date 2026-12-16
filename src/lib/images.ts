// Pictures on any connection: covers come in the size that's needed, small ones first on a slow line, and one that
// fails to load is tried again (a few times, and as soon as the connection is back) instead of staying empty.

/** A connection on which a big cover would take noticeable time (mobile data saving included). */
export function slowLine(): boolean {
  const c = (navigator as { connection?: { effectiveType?: string; downlink?: number; saveData?: boolean } }).connection;
  return !!c && (!!c.saveData || (!!c.effectiveType && c.effectiveType !== '4g') || (!!c.downlink && c.downlink < 1.2));
}

// AniList keeps every cover in three sizes under the same name: small (100 px, 8 KB), medium (230 px, 35 KB)
// and large (460 px, 130 KB).
const ANILIST = /(anilistcdn\/media\/(?:anime|manga)\/cover\/)(small|medium|large)\//;
const MANGADEX = /(uploads\.mangadex\.org\/covers\/.+)\.(256|512)\.jpg$/;

/** The sizes of a cover to show one after the other, for a picture `wide` CSS pixels across. */
export function coverSteps(url: string, wide: number): string[] {
  if (!url) return [];
  const need = wide * Math.min(3, window.devicePixelRatio || 1);
  const slow = slowLine();
  if (ANILIST.test(url)) {
    const at = (s: string) => url.replace(ANILIST, `$1${s}/`);
    const out = slow ? [at('small'), at('medium')] : [at('medium')];
    // A bit of enlarging doesn't show; sharper only when it would, and when it costs no waiting.
    if (need > (slow ? 600 : 340)) out.push(at('large'));
    return out;
  }
  if (MANGADEX.test(url)) return need > 400 && !slow ? [url.replace(MANGADEX, '$1.256.jpg'), url] : [url.replace(MANGADEX, '$1.256.jpg')];
  return [url];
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
      if (!(img instanceof HTMLImageElement) || !/^https?:/.test(img.src) || 'noretry' in img.dataset) return;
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
