// Manga pages in the order they're needed. What is on screen has the line to itself; the pages after it follow, a few
// at a time on a fast line and one by one on a slow one. Until 1.0.15 the page on screen, its neighbours and the
// prefetched ones were all asked for at once, and on a slow line none of them arrived for a long time.
import { pageUrl, sourcePages } from './extensions';
import { roomy, slowLine } from './images';

/** A page's shape (width / height) once it has been seen: keeps its place when it is shown again. */
const shapes = new Map<string, number>();
export const shapeOf = (url: string) => shapes.get(url);

const warmed = new Map<string, number>();
/**
 * Gets a chapter ready before it's opened: its page list and the first pages you'd see (from page `at` on), which the
 * picture store keeps. Not on mobile data. `count` 0: only the list. Calls again only fetch what's new.
 */
export async function warmChapter(extId: string, chapterId: string, at = 0, count = slowLine() ? 1 : 3): Promise<void> {
  if (!roomy()) return;
  const list = await sourcePages(extId, chapterId).catch(() => []);
  // One after the other: the first is the one you'll wait for.
  for (const p of list.slice(at, at + count)) {
    const u = await pageUrl(p.url, p.headers);
    if (Date.now() - (warmed.get(u) ?? 0) < 10 * 60_000) continue;
    warmed.set(u, Date.now());
    if (warmed.size > 300) warmed.delete(warmed.keys().next().value!);
    await new Promise<void>((done) => {
      const img = new Image();
      img.dataset.noretry = '';
      img.onload = () => (shapes.set(u, img.naturalWidth / Math.max(1, img.naturalHeight)), done());
      img.onerror = () => (warmed.delete(u), done());
      img.src = u;
    });
  }
}

/** Loaded pages that stay ready to be shown at once. */
const KEEP = 14;
/** A page that failed is asked for again after this: soon the first time. */
const retryMs = (n: number) => (n > 1 ? 4000 : 800);
/** Pages of the chapter fetched further ahead, at once. */
const REST_LANES = 2;

export class PageLoader {
  private done = new Map<string, HTMLImageElement>();
  private seen = new Set<string>();
  private going = new Map<string, HTMLImageElement>();
  private failed = new Map<string, { at: number; n: number }>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private front: string[] = [];
  private ahead: string[] = [];
  private rest: string[] = [];
  /** How long a page takes, in ms. */
  private avg = 0;

  constructor(private loaded: (url: string, ratio: number) => void) {}

  has(url: string) {
    return this.seen.has(url);
  }

  /**
   * `front`: on screen now. `ahead`: needed next, most urgent first. `rest`: later in the chapter, into the picture
   * store while nothing else is waiting. Anything else still loading is stopped.
   */
  want(front: string[], ahead: string[], rest: string[] = []) {
    this.rest = rest;
    this.front = front;
    this.ahead = ahead;
    for (const [u, img] of this.going) if (!front.includes(u) && !ahead.includes(u) && !rest.includes(u)) this.stop(u, img);
    this.pump();
  }

  close() {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.want([], []);
    this.done.clear();
  }

  private stop(u: string, img: HTMLImageElement) {
    img.onload = img.onerror = null;
    img.src = '';
    this.going.delete(u);
  }

  private todo(list: string[]) {
    const now = Date.now();
    return list.filter((u) => {
      const f = this.failed.get(u);
      return !this.seen.has(u) && !(f && now - f.at < retryMs(f.n));
    });
  }

  private pump() {
    const front = this.todo(this.front);
    for (const u of front) if (!this.going.has(u)) this.load(u, true);
    // On a line known to be quick the page after it comes along (most of the wait is the site answering, not the line);
    // else the ones after it wait.
    const quick = !slowLine() && this.avg < 1200;
    if (front.length && !(quick && front.length === 1)) return;
    const lanes = front.length ? 2 : this.avg > 3000 || (!this.avg && slowLine()) ? 1 : this.avg > 1500 ? 2 : 4;
    for (const u of this.todo(this.ahead)) {
      if (this.going.size >= lanes) return;
      if (!this.going.has(u)) this.load(u, false);
    }
    // A slow site gets no more than what's needed next.
    if (front.length || !this.seen.size || this.avg > 2500) return;
    for (const u of this.todo(this.rest)) {
      if (this.going.size >= REST_LANES) return;
      if (!this.going.has(u)) this.load(u, false);
    }
  }

  private load(u: string, now: boolean) {
    const img = new Image();
    const t0 = performance.now();
    this.going.set(u, img);
    img.dataset.noretry = '';
    img.decoding = 'async';
    (img as { fetchPriority?: string }).fetchPriority = now ? 'high' : 'low';
    img.onload = () => {
      this.going.delete(u);
      const ms = performance.now() - t0;
      if (ms > 40) this.avg = this.avg ? this.avg * 0.7 + ms * 0.3 : ms;
      const ratio = img.naturalWidth / Math.max(1, img.naturalHeight);
      if (shapes.size > 4000) shapes.clear();
      shapes.set(u, ratio);
      this.seen.add(u);
      // Further ahead: the picture store has it, it needn't be in memory as well.
      if (this.front.includes(u) || this.ahead.includes(u)) this.done.set(u, img);
      if (this.done.size > KEEP) this.done.delete(this.done.keys().next().value!);
      this.loaded(u, ratio);
      this.pump();
    };
    img.onerror = () => {
      this.going.delete(u);
      const n = (this.failed.get(u)?.n ?? 0) + 1;
      this.failed.set(u, { at: Date.now(), n });
      this.pump();
      // Nobody else asks again: without this a page that failed ahead of time stayed missing until you got to it.
      if (n < 5) {
        const t = setTimeout(() => (this.timers.delete(t), this.pump()), retryMs(n) + 50);
        this.timers.add(t);
      }
    };
    img.src = u;
  }
}
