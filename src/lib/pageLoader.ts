// Manga pages in the order they're needed. What is on screen has the line to itself; the pages after it follow, a few
// at a time on a fast line and one by one on a slow one. Until 1.0.15 the page on screen, its neighbours and the
// prefetched ones were all asked for at once, and on a slow line none of them arrived for a long time.
import { slowLine } from './images';

/** A page's shape (width / height) once it has been seen: keeps its place when it is shown again. */
const shapes = new Map<string, number>();
export const shapeOf = (url: string) => shapes.get(url);

/** Loaded pages that stay ready to be shown at once. */
const KEEP = 14;
/** A page that failed is asked for again after this. */
const RETRY_MS = 4000;

export class PageLoader {
  private done = new Map<string, HTMLImageElement>();
  private seen = new Set<string>();
  private going = new Map<string, HTMLImageElement>();
  private failed = new Map<string, { at: number; n: number }>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private front: string[] = [];
  private ahead: string[] = [];
  /** How long a page takes, in ms. */
  private avg = 0;

  constructor(private loaded: (url: string, ratio: number) => void) {}

  has(url: string) {
    return this.seen.has(url);
  }

  /** `front`: on screen now. `ahead`: needed next, most urgent first. Anything else still loading is stopped. */
  want(front: string[], ahead: string[]) {
    this.front = front;
    this.ahead = ahead;
    for (const [u, img] of this.going) if (!front.includes(u) && !ahead.includes(u)) this.stop(u, img);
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
    return list.filter((u) => !this.seen.has(u) && !(now - (this.failed.get(u)?.at ?? 0) < RETRY_MS));
  }

  private pump() {
    const front = this.todo(this.front);
    for (const u of front) if (!this.going.has(u)) this.load(u, true);
    if (front.length) return; // the ones after it wait
    const lanes = this.avg > 2500 || (!this.avg && slowLine()) ? 1 : this.avg > 700 ? 2 : 4;
    for (const u of this.todo(this.ahead)) {
      if (this.going.size >= lanes) return;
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
      this.done.set(u, img);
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
        const t = setTimeout(() => (this.timers.delete(t), this.pump()), RETRY_MS + 100);
        this.timers.add(t);
      }
    };
    img.src = u;
  }
}
