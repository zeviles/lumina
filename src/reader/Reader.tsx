// Manga / comic reader: vertical webtoon scroll, single pages (LTR / RTL) and two-page spreads,
// with zoom (Ctrl+wheel / pinch / double-click / + -), drag to pan, fit modes and webtoon auto-scroll.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { closeReader, openReader, setReaderBack, type ReaderProps, type ReaderStart } from '../nav';
import { forgetPages, pageUrl, sourcePages } from '../lib/extensions';
import { chapterElsewhere } from '../lib/coverage';
import { unmix } from '../lib/mix';
import type { ExtChapter, ExtPageImage } from '../types';
import { PageLoader, shapeOf } from '../lib/pageLoader';
import { syncProgress } from '../lib/anilist';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { addHistory, getState, isIncognito, persistNow, READER_BACK_BUTTON, READER_BACK_TO, READER_COLORS, READER_MODES, setState, subscribeState, updateSettings, useAppState, type ReaderFit, type ReaderMode, type ReadPos } from '../state';
import { askDevices } from '../lib/devices';
import { roomy } from '../lib/images';
import { warnIncognito } from '../lib/incognito';
import { shelveDone, shelveSpot } from '../lib/shelf';
import { EndScene } from '../components/EndScene';
import { IncognitoPill } from '../components/Incognito';
import { noteDone, noteTime, saveDiary } from '../lib/diary';
import { clearSpot, noteSpot } from '../lib/spot';
import { downloadsLoaded, findDownload, getDownloadTasks } from '../lib/downloads';
import { Segmented, Spinner, Toggle } from '../components/ui';
import { IBack, IBook, ICheck, IChevronL, IChevronR, IFull, IGrid, INext, IPrev, IScrollDown, ISettings, IZoomIn, IZoomOut } from '../components/icons';
import { useActiveArt } from '../lib/backdrop';

const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
/** Zoom carries over to the next chapter. */
let lastZoom = 1;
/** Auto-scroll carries over when a webtoon chapter goes on to the next one by itself. */
let carryAuto = false;
/** "Moving to chapter 12" — shown by the next Reader when it opens. */
let announce: string | null = null;
/** Series whose pages turned out to be long strips: their next chapters open as Webtoon at once. */
const strips = new Set<number>();
/** The usual page shape of a series, to keep the right room for pages that aren't here yet. */
const usualShape = new Map<number, number>();
/** The "tap here" hint shows once per launch. */
let tapHintShown = false;
const chapterLabel = (n: number, t?: string) => `chapter ${n}${t && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(t.trim()) ? `: ${t}` : ''}`;

// ───────────── Auto-crop white / black margins ─────────────
const cropCache = new Map<string, Promise<string>>();
/** Cropped copies live in memory until they're let go: the oldest make room. */
const CROPS = 60;
function cropMargins(src: string): Promise<string> {
  if (!cropCache.has(src) && cropCache.size >= CROPS) {
    const [old, p] = cropCache.entries().next().value!;
    cropCache.delete(old);
    void p.then((u) => u.startsWith('blob:') && setTimeout(() => URL.revokeObjectURL(u), 60_000));
  }
  if (!cropCache.has(src)) {
    cropCache.set(
      src,
      new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          try {
            const W = img.naturalWidth;
            const H = img.naturalHeight;
            const s = Math.min(1, 220 / Math.max(W, H));
            const w = Math.max(1, Math.round(W * s));
            const h = Math.max(1, Math.round(H * s));
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            const g = c.getContext('2d', { willReadFrequently: true })!;
            g.drawImage(img, 0, 0, w, h);
            const d = g.getImageData(0, 0, w, h).data;
            const lum = (x: number, y: number) => {
              const i = (y * w + x) * 4;
              return (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
            };
            const bg = lum(0, 0);
            const isBg = (x: number, y: number) => Math.abs(lum(x, y) - bg) < 24;
            const rowBg = (y: number) => {
              for (let x = 0; x < w; x++) if (!isBg(x, y)) return false;
              return true;
            };
            const colBg = (x: number, y0: number, y1: number) => {
              for (let y = y0; y <= y1; y++) if (!isBg(x, y)) return false;
              return true;
            };
            let top = 0;
            let bottom = h - 1;
            let left = 0;
            let right = w - 1;
            while (top < bottom && rowBg(top)) top++;
            while (bottom > top && rowBg(bottom)) bottom--;
            while (left < right && colBg(left, top, bottom)) left++;
            while (right > left && colBg(right, top, bottom)) right--;
            const pad = 2;
            const sx = Math.max(0, (left - pad) / s);
            const sy = Math.max(0, (top - pad) / s);
            const sw = Math.min(W - sx, (right - left + 1 + pad * 2) / s);
            const sh = Math.min(H - sy, (bottom - top + 1 + pad * 2) / s);
            if (sw > W * 0.97 && sh > H * 0.97) return resolve(src);
            const out = document.createElement('canvas');
            out.width = Math.round(sw);
            out.height = Math.round(sh);
            out.getContext('2d')!.drawImage(img, sx, sy, sw, sh, 0, 0, out.width, out.height);
            out.toBlob((b) => resolve(b ? URL.createObjectURL(b) : src), 'image/jpeg', 0.92);
          } catch {
            resolve(src);
          }
        };
        img.onerror = () => resolve(src);
        img.src = src;
      }),
    );
  }
  return cropCache.get(src)!;
}

/** Every chapter to go to. Kept apart: a series can have a thousand, and the reader draws itself at every page. */
const ChapterSelect = memo(function ChapterSelect({ chapters, index, onPick }: { chapters: ExtChapter[]; index: number; onPick: (i: number) => void }) {
  return (
    <select className="ch-select" value={index} onChange={(e) => onPick(Number(e.target.value))} title="Go to chapter">
      {chapters.map((c, i) => (
        <option key={c.id} value={i}>
          Chapter {c.number}
          {c.title && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(c.title.trim()) ? ` · ${c.title}` : ''}
        </option>
      ))}
    </select>
  );
});

/** One page. Until its turn comes (`show`) or it arrives, it keeps its place in the right shape. */
const PageImg = memo(function PageImg({
  src,
  crop,
  show = true,
  ratio,
  onRatio,
  onDead,
  className,
  index,
  style,
}: {
  src: string;
  crop: boolean;
  show?: boolean;
  /** Webtoon: the shape to keep free (width / height). */
  ratio?: number;
  onRatio: (index: number, r: number) => void;
  /** Didn't load after several tries: its link may have run out. */
  onDead?: () => void;
  className?: string;
  index: number;
  style?: React.CSSProperties;
}) {
  const [url, setUrl] = useState(crop ? '' : src);
  const [tries, setTries] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!crop) return setUrl(src);
    if (!show) return;
    let alive = true;
    void cropMargins(src).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [src, crop, show]);
  // A page that failed is asked for again after a moment, and as soon as the connection is back.
  useEffect(() => {
    if (!waiting) return;
    const again = () => (setWaiting(false), setTries((n) => n + 1));
    const t = tries < 3 ? setTimeout(again, 600 * 2 ** tries) : undefined;
    window.addEventListener('online', again);
    return () => {
      clearTimeout(t);
      window.removeEventListener('online', again);
    };
  }, [waiting, tries]);
  const room = ratio ? { ...style, aspectRatio: String(ratio) } : style;
  if (waiting && tries >= 3)
    return (
      <div className={cx('page-error', className)} data-index={index} style={room}>
        <span>Page {index + 1} didn’t load.</span>
        <button className="btn sm glass" onClick={(e) => (e.stopPropagation(), setWaiting(false), setTries(0), onDead?.())}>Try again</button>
      </div>
    );
  if (!show || !url || waiting)
    return (
      <div className={cx('page-loading', className)} data-index={index} style={room}>
        <span className="page-wait">{index + 1}</span>
      </div>
    );
  return (
    <img
      key={`${url}#${tries}`}
      className={cx(className, !loaded && 'coming')}
      // "auto": its own shape as soon as that is known.
      style={ratio ? { ...style, aspectRatio: `auto ${ratio}` } : style}
      data-index={index}
      data-noretry=""
      src={tries && !url.startsWith('blob:') ? `${url}${url.includes('?') ? '&' : '?'}retry=${tries}` : url}
      decoding="async"
      fetchPriority="high"
      draggable={false}
      alt={`Page ${index + 1}`}
      onLoad={(e) => {
        setLoaded(true);
        onRatio(index, e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight));
      }}
      onError={() => {
        if (tries === 2) onDead?.();
        setWaiting(true);
      }}
    />
  );
});

/** The saved page in a copy of the chapter that may have another number of pages (another source, a credits page). */
const spotIn = (pos: ReadPos | undefined, count: number) => {
  if (!pos) return 0;
  // A strip left in the middle of its last (often very long) picture isn't finished.
  if (pos.total === count && pos.page === count - 1 && pos.y != null && pos.y < 0.9) return pos.page;
  const p = pos.total > 0 && pos.total !== count ? Math.round((pos.page / Math.max(1, pos.total - 1)) * (count - 1)) : pos.page;
  return p < count - 1 ? Math.max(0, p) : 0;
};

/** Webtoon: puts point `y` (0 – 1) of a page back on the reading line, a third of the way down the screen. */
function scrollToSpot(root: HTMLElement | null, page: number, y: number, end = false) {
  const el = root?.querySelector(`[data-index="${page}"]`);
  if (!root || !el) return;
  if (!y) return el.scrollIntoView({ block: end ? 'end' : 'start' });
  const r = el.getBoundingClientRect();
  root.scrollTop += r.top + y * r.height - (root.getBoundingClientRect().top + root.clientHeight / 3);
}

/**
 * The chapter after (1) or before (-1) this one, or -1. A plain source list can have one number several times, each by
 * another group: that is the same chapter again, so it is passed over, and the group you are reading is kept.
 */
export function chapterBeside(list: ExtChapter[], index: number, dir: 1 | -1): number {
  const here = list[index];
  const again = (a: ExtChapter, b: ExtChapter) => a.number > 0 && a.number === b.number && !!a.group && !!b.group && a.group !== b.group;
  let i = index + dir;
  while (list[i] && again(here, list[i])) i += dir;
  const first = list[i];
  if (!first) return -1;
  for (let j = i; list[j] && (j === i || again(first, list[j])); j += dir) if (list[j].group === here.group) return j;
  return i;
}

export function Reader(props: ReaderProps) {
  const s = useAppState((st) => st.settings);
  const online = props.kind === 'online';
  const ch = online ? props.chapters[props.index] : null;
  const task = online ? null : props.task;
  const mediaId = online ? props.mediaId : props.task.mediaId;
  const title = online ? props.title : props.task.title;
  const cover = online ? props.cover : props.task.cover;
  useActiveArt(cover);
  const total = online ? props.totalChapters : props.task.totalEpisodes;
  const number = online ? ch!.number : props.task.episode;
  const rawTitle = online ? ch!.title : props.task.episodeTitle;
  const chTitle = rawTitle && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(rawTitle.trim()) ? rawTitle : undefined;
  const queueIdx = online ? -1 : props.queue.findIndex((t) => t.id === props.task.id);
  const prevIdx = online ? chapterBeside(props.chapters, props.index, -1) : queueIdx - 1;
  const nextIdx = online ? chapterBeside(props.chapters, props.index, 1) : queueIdx >= 0 && queueIdx < props.queue.length - 1 ? queueIdx + 1 : -1;
  const hasPrev = prevIdx >= 0;
  const hasNext = nextIdx >= 0;
  const posKey = `${mediaId}:c${number}`;
  /** The saved copy this chapter opened with, and this reader's own last save time (see progressMerge). */
  const readBase = useRef(0);
  const readMine = useRef(0);
  const readFor = useRef('');
  if (readFor.current !== posKey) {
    readFor.current = posKey;
    readBase.current = getState().readPos[posKey]?.at ?? 0;
    readMine.current = 0;
  }
  useEffect(() => (askDevices(mediaId), warnIncognito()), [mediaId]);
  const incognito = !!s.incognito;
  /** How far down the page you are (ReadPos.y), and what writes it down. */
  const pageY = useRef<number | undefined>(undefined);
  const saveY = useRef(() => {});
  // Leaving or hiding the app: what was read is written to disk at once.
  useEffect(() => {
    const now = () => (saveY.current(), saveDiary(true), persistNow('readPos', 'readLocal', 'history'), clearSpot());
    const onVis = () => document.visibilityState === 'hidden' && now();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', now);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', now);
      now();
    };
  }, []);

  // Reading time for the diary: only while something happens. A page left open over lunch isn't read.
  const extOf = props.kind === 'online' ? props.extId : undefined;
  useEffect(() => {
    let moved = Date.now();
    const touch = () => void (moved = Date.now());
    const what = ['scroll', 'wheel', 'pointerdown', 'keydown', 'touchmove'] as const;
    for (const w of what) window.addEventListener(w, touch, { passive: true, capture: true });
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - moved < 75_000) noteTime('r', mediaId, 5, extOf);
    }, 5000);
    return () => {
      clearInterval(t);
      for (const w of what) window.removeEventListener(w, touch, { capture: true });
    };
  }, [mediaId, extOf]);

  // The first time the reader opens (each launch), show where to tap.
  const [tapHint, setTapHint] = useState(() =>
    !tapHintShown && (getState().settings.readerTapZones ?? 'normal') !== 'off');
  const [pages, setPages] = useState<string[] | null>(null);
  const ready = !!pages;
  useEffect(() => {
    // Counts from when the pages are on screen, not while the chapter is still loading.
    // Marked as shown only now, so a mount that never displayed it doesn't use it up.
    if (!tapHint || !ready) return;
    tapHintShown = true;
    const t = setTimeout(() => setTapHint(false), 2600);
    return () => clearTimeout(t);
  }, [tapHint, ready]);
  const [banner, setBanner] = useState(() => {
    const a = announce;
    announce = null;
    return a;
  });
  useEffect(() => {
    if (!banner || !ready) return;
    const t = setTimeout(() => setBanner(null), 2000);
    return () => clearTimeout(t);
  }, [banner, ready]);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [ui, setUi] = useState(true);
  const [menu, setMenu] = useState(false);
  const [menuTab, setMenuTab] = useState<'layout' | 'picture' | 'controls'>('layout');
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const [zoom, setZoom] = useState(lastZoom);
  /** Asked again after a failure. */
  const [attempt, setAttempt] = useState(0);
  const [auto, setAuto] = useState(() => {
    const a = carryAuto;
    carryAuto = false;
    return a;
  });
  const [overview, setOverview] = useState(false);
  const [modeMenu, setModeMenu] = useState(false);
  const [nextIn, setNextIn] = useState<number | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const autoReachedEnd = useRef(false);
  /** Mode picked for this chapter by long-strip detection (not saved). */
  const [autoMode, setAutoMode] = useState<ReaderMode | null>(() => (s.readerAutoDetect && strips.has(mediaId) && s.readerMode !== 'webtoon' ? 'webtoon' : null));
  const seriesMode = useAppState((st) => st.readerSeries?.[mediaId]?.mode);
  const shift = useAppState((st) => !!st.readerSeries?.[mediaId]?.shift);
  const [vp, setVp] = useState({ w: window.innerWidth, h: window.innerHeight });
  const scroller = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  /** Where to keep the point under the cursor (or the screen centre) while the zoom changes. */
  const zoomAnchor = useRef<{ px: number; py: number; cx: number; cy: number; f: number } | null>(null);
  const drag = useRef<{ x: number; y: number; sl: number; st: number; moved: boolean } | null>(null);
  const dragged = useRef(false);
  const fit: ReaderFit = s.readerFit ?? 'screen';
  const markedRead = useRef(false);
  const restored = useRef(false);
  /** Webtoon: the restored page while the layout settles (-1 when not restoring). */
  const holding = useRef(-1);
  /** Gone back into this chapter: a page starts at its bottom, where you came from. */
  const cameBack = useRef(props.at === 'end');
  /** You scrolled or tapped here yourself: from then on the end of the chapter may lead to the next one. */
  const moved = useRef(false);
  /** Webtoon: the first and last page on screen. */
  const [span, setSpan] = useState<[number, number]>([0, 1]);
  // Reading mode: the series' own choice, else what long-strip detection picked, else the default.
  const mode: ReaderMode = seriesMode ?? autoMode ?? s.readerMode;
  const paged = mode !== 'webtoon';
  const rtl = mode === 'rtl';
  const vertical = mode === 'vertical';
  const modeInfo = READER_MODES.find((m) => m.value === mode) ?? READER_MODES[0];

  /** This chapter comes from another source than the list says. */
  const elsewhere = useRef<{ extId: string; id: string } | null>(null);
  // Load page list
  useEffect(() => {
    let alive = true;
    let failed: Error | null = null;
    setPages(null);
    setError('');
    markedRead.current = false;
    restored.current = false;
    (async () => {
      // Downloaded already: read from this device, also when it's opened from the title's page.
      getDownloadTasks();
      await Promise.race([downloadsLoaded, new Promise((r) => setTimeout(r, 1500))]);
      const saved = task ?? findDownload(mediaId, 'manga', number);
      if (saved && (task || (saved.status === 'done' && saved.pages?.length))) return (saved.pages ?? []).map((f) => `${window.lumina.dlBase}${saved.id}/${f}`);
      const from = (props as Extract<ReaderProps, { kind: 'online' }>).extId;
      elsewhere.current = null;
      let list = await sourcePages(from, ch!.id).catch((e: Error) => ((failed = e), [] as ExtPageImage[]));
      if (!list?.length && alive) {
        // It doesn't work any more: the same chapter from another source, in Auto.
        const found = await chapterElsewhere(mediaId, title, number, unmix(from, ch!.id)[0], () => alive).catch(() => null);
        if (found) {
          list = found.pages;
          elsewhere.current = { extId: found.ext.id, id: found.chapter.id };
          toast(`That source stopped working. Reading on from ${found.ext.name}.`, 'success');
        }
      }
      if (!list?.length) throw failed ?? new Error('This chapter has no pages.');
      return Promise.all(list.map((p) => pageUrl(p.url, p.headers)));
    })()
      .then((urls) => {
        if (!alive) return;
        if (!urls.length) throw new Error('This chapter has no pages.');
        const was = getState().readPos[posKey];
        const at = props.at === 'end' ? urls.length - 1 : props.at === 'start' ? 0 : spotIn(was, urls.length);
        pageY.current = !props.at && was?.page === at && was.total === urls.length ? was.y : undefined;
        // Shapes seen before (this chapter was open already): the layout is right from the start.
        const known: Record<number, number> = {};
        urls.forEach((u, i) => {
          const r = shapeOf(u);
          if (r) known[i] = r;
        });
        setRatios(known);
        setPages(urls);
        setPage(at);
        setSpan([at, at + 1]);
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch?.id, task?.id, attempt]);

  // The same function every time: a page is only drawn again when something about it changed.
  const onRatio = useCallback((i: number, r: number) => setRatios((prev) => (prev[i] === r ? prev : { ...prev, [i]: r })), []);

  // Page links run out after a while (a chapter left open, an old list): asked for again once, without losing the page.
  const renewed = useRef(0);
  const renew = () => {
    if (props.kind !== 'online' || Date.now() - renewed.current < 20_000 || !pages) return;
    renewed.current = Date.now();
    const at = elsewhere.current ?? { extId: props.extId, id: ch!.id };
    forgetPages(at.extId, at.id);
    void sourcePages(at.extId, at.id)
      .then((list) => Promise.all(list.map((p) => pageUrl(p.url, p.headers))))
      .then((urls) => urls.length === pages.length && setPages(urls))
      .catch(() => {});
  };
  const renewRef = useRef(renew);
  renewRef.current = renew;
  const onDead = useCallback(() => renewRef.current(), []);

  useEffect(() => {
    window.lumina.immersive?.(true);
    return () => window.lumina.immersive?.(false);
  }, []);

  useEffect(() => {
    addHistory({
      mediaId,
      kind: 'manga',
      title,
      cover,
      number,
      label: chTitle,
      extId: online ? props.extId : undefined,
      itemId: online ? props.itemId : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaId, number, incognito]);

  // Two-page spreads: first page alone (cover), wide pages alone, others in pairs.
  const spreads = useMemo(() => {
    if (!pages) return [] as number[][];
    if (mode !== 'double') return pages.map((_, i) => [i]);
    const out: number[][] = [];
    let i = 0;
    while (i < pages.length) {
      const wide = (ratios[i] ?? 0.7) > 1;
      if ((i === 0 && !shift) || wide || i === pages.length - 1 || (ratios[i + 1] ?? 0.7) > 1) {
        out.push([i]);
        i++;
      } else {
        out.push([i, i + 1]);
        i += 2;
      }
    }
    return out;
  }, [pages, ratios, mode, shift]);
  const spreadIdx = Math.max(0, spreads.findIndex((sp) => sp.includes(page)));
  const lastIdx = (pages?.length ?? 1) - 1;
  const atEnd = !!pages && (paged ? spreads[spreadIdx]?.includes(lastIdx) : page >= lastIdx);
  // "Counts as read at" (Settings): the share of pages seen before the chapter counts as read.
  const seenPage = paged ? Math.max(page, ...(spreads[spreadIdx] ?? [page])) : page;
  const readEnough = !!pages && (atEnd || (seenPage + 1) / pages.length >= Math.min(1, Math.max(0.5, s.readThreshold ?? 1)));

  // Save position + mark read at the end
  useEffect(() => {
    if (!pages) return;
    if (isIncognito()) {
      // Kept in memory only, for when you turn Incognito off and want it saved after all.
      saveY.current = () => isIncognito() && shelveSpot('readPos', posKey, { page, total: pages.length, at: Date.now(), ...(pageY.current ? { y: pageY.current } : {}) }, getState().readPos[posKey]);
      saveY.current();
      if (readEnough && !markedRead.current) {
        markedRead.current = true;
        shelveDone(mediaId, number, total, true);
      }
      return;
    }
    const prev = getState().readPos[posKey];
    if (prev && prev.page === page && prev.total === pages.length && readMine.current === prev.at) {
      // Same page as this reader's last save: nothing new.
    } else {
      // Follows on from this reader's own last save or the copy it opened with (see progressMerge).
      const own = !!prev && (readMine.current === prev.at || prev.at <= readBase.current);
      const base = prev ? (own ? prev.at : readBase.current) : 0;
      const at = Date.now();
      readMine.current = at;
      setState('readPos', { ...getState().readPos, [posKey]: { page, total: pages.length, at, ...(pageY.current ? { y: pageY.current } : {}), ...(base ? { b: base } : {}) } });
    }
    saveY.current = () => {
      const p = getState().readPos[posKey];
      const y = pageY.current == null ? undefined : Math.round(pageY.current * 1e4) / 1e4;
      // Only on top of this reader's own save of this page: a newer one from another device isn't touched.
      if (isIncognito() || !p || p.at !== readMine.current || p.page !== page || Math.abs((p.y ?? 0) - (y ?? 0)) < 0.002) return;
      readMine.current = Date.now();
      const next: ReadPos = { ...p, at: readMine.current, b: p.at, y };
      setState('readPos', { ...getState().readPos, [posKey]: next });
      noteSpot(() => ({ key: 'readPos', id: posKey, pos: next, mediaId, title, number, manga: true }));
    };
    noteSpot(() => ({ key: 'readPos', id: posKey, pos: getState().readPos[posKey], mediaId, title, number, manga: true }));
    if (readEnough && !markedRead.current) {
      markedRead.current = true;
      noteDone('r', mediaId, pages.length, extOf);
      const st = getState();
      setState('readLocal', { ...st.readLocal, [mediaId]: Math.max(st.readLocal[mediaId] ?? 0, Math.floor(number)) });
      if (st.settings.readerSync && st.auth && mediaId > 0) {
        syncProgress(mediaId, number, total)
          .then((r) => r && toast(`AniList updated: chapter ${Math.floor(number)}${r.status === 'COMPLETED' ? ' (completed!)' : ''}${r.pending ? ' (will sync when online)' : ''}`, 'success'))
          .catch((e) => toast(`AniList sync failed: ${e.message}`, 'error'));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pages, readEnough, incognito]);

  // A newer spot arrives from another device (it was offline, or you just switched): carry on there.
  const pageRef = useRef(0);
  pageRef.current = page;
  useEffect(() => {
    if (!pages) return;
    const opened = Date.now();
    const startPage = pageRef.current;
    let offered = 0;
    const off = subscribeState(() => {
      const p = getState().readPos[posKey];
      if (!p || p.at === readMine.current || p.at <= readBase.current || p.at === offered || Date.now() - opened > 5 * 60_000) return;
      offered = p.at;
      const to = spotIn(p, pages.length);
      if (to <= pageRef.current + 1) return;
      const jump = () => {
        readBase.current = p.at;
        restored.current = false;
        pageY.current = to === p.page ? p.y : undefined;
        setPage(to);
        // A strip is moved by hand: nothing else scrolls it once it's open.
        scrollToSpot(scroller.current, to, pageY.current ?? 0);
      };
      // Not a page turned here yet: just go there.
      if (pageRef.current === startPage) (jump(), toast(`Carrying on at page ${to + 1}, from your other device`));
      else toast(`Read up to page ${to + 1} on another device`, 'info', { label: `Go to page ${to + 1}`, run: jump });
    });
    return () => void off();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, posKey]);

  // What's on screen loads first, then the pages after it (and the one before, for turning back).
  const [, redraw] = useState(0);
  const loader = useRef<PageLoader | null>(null);
  useEffect(() => {
    if (!pages) return;
    const l = new PageLoader((url, r) => {
      const i = pages.indexOf(url);
      if (i >= 0) onRatio(i, r);
      if (getState().settings.readerCrop) void cropMargins(url);
      redraw((n) => n + 1);
    });
    loader.current = l;
    return () => {
      l.close();
      loader.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages]);
  const [a, b] = paged ? [spreads[spreadIdx]?.[0] ?? page, spreads[spreadIdx]?.at(-1) ?? page] : [Math.min(span[0], page), Math.max(span[1], page)];
  useEffect(() => {
    if (!pages) return;
    const front = pages.slice(a, b + 1);
    const ahead = pages.slice(b + 1, b + 1 + Math.max(1, s.readerPrefetch));
    if (a > 0) ahead.splice(Math.min(2, ahead.length), 0, pages[a - 1]);
    // The rest of the chapter too, on a good line: then no page is waited for any more.
    loader.current?.want(front, ahead, roomy() ? pages.slice(b + 1) : []);
  }, [pages, a, b, s.readerPrefetch]);
  /** On screen, or here already: shown. The rest keeps its place until it has arrived. */
  const shows = (i: number) => (i >= a && i <= b) || !!loader.current?.has(pages![i]);
  /** The room a page that isn't here yet will need: like the other pages of this chapter or series. */
  const usual = useMemo(() => {
    const rs = Object.values(ratios).sort((x, y) => x - y);
    const mid = rs[Math.floor(rs.length / 2)];
    if (mid) usualShape.set(mediaId, mid);
    return mid ?? usualShape.get(mediaId) ?? 0.7;
  }, [ratios, mediaId]);

  // The end of the chapter before, ready while you are on the first pages: going back a page is then instant.
  useEffect(() => {
    if (props.kind !== 'online' || !pages || !hasPrev || page > 1 || (s.readerBackTo ?? 'page') !== 'page' || !loader.current?.has(pages[a])) return;
    const prev = props.chapters[prevIdx];
    if (findDownload(mediaId, 'manga', prev.number)?.status === 'done') return;
    let alive = true;
    const t = setTimeout(() => {
      void sourcePages(props.extId, prev.id)
        .then((list) => Promise.all(list.slice(-1).map((p) => pageUrl(p.url, p.headers))))
        .then((urls) => alive && urls.forEach((u) => (new Image().src = u)))
        .catch(() => {});
    }, 1200);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, page, hasPrev, ratios[a]]);

  // The next chapter, ready before you get there: its page list as soon as this chapter has loaded (one small
  // request), its first pages from halfway through, and a few more near the end. "Next chapter" then opens at once.
  const nextFetched = useRef({ id: '', upTo: 0 });
  useEffect(() => {
    if (props.kind !== 'online' || !pages || !hasNext) return;
    const next = props.chapters[nextIdx];
    if (!next || findDownload(mediaId, 'manga', next.number)?.status === 'done') return;
    if (nextFetched.current.id !== next.id) nextFetched.current = { id: next.id, upTo: 0 };
    const want = page >= lastIdx - 3 ? 8 : page >= lastIdx / 2 ? 4 : 0;
    const list = sourcePages(props.extId, next.id); // cached: asked once
    if (want <= nextFetched.current.upTo) return void list.catch(() => {});
    const from = nextFetched.current.upTo;
    nextFetched.current.upTo = want;
    list
      .then((all) => Promise.all(all.slice(from, want).map((p) => pageUrl(p.url, p.headers))))
      // One after the other, so they don't slow down the pages of this chapter.
      .then((urls) =>
        urls.reduce(
          (p, u) =>
            p.then(
              () =>
                new Promise<void>((res) => {
                  const im = new Image();
                  im.dataset.noretry = '';
                  im.onload = im.onerror = () => res();
                  im.src = u;
                }),
            ),
          Promise.resolve(),
        ),
      )
      // Asked again with the next page you turn.
      .catch(() => nextFetched.current.id === next.id && (nextFetched.current.upTo = Math.min(nextFetched.current.upTo, from)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pages, hasNext, lastIdx]);

  // ───── Reading mode (per series) ─────
  const saveSeriesMode = (m: ReaderMode | undefined) => {
    const all = { ...getState().readerSeries };
    const { mode: _, ...rest } = all[mediaId] ?? {};
    if (m || rest.shift) all[mediaId] = m ? { ...rest, mode: m } : rest;
    else delete all[mediaId];
    setState('readerSeries', all);
  };
  const setShift = (on: boolean) => {
    const all = { ...getState().readerSeries };
    const { shift: _, ...rest } = all[mediaId] ?? {};
    if (on || rest.mode) all[mediaId] = on ? { ...rest, shift: true } : rest;
    else delete all[mediaId];
    setState('readerSeries', all);
  };
  /** Picking a mode in the reader keeps it for this series. */
  const setMode = (m: ReaderMode) => {
    restored.current = false; // webtoon: scroll to the current page when switching to it
    setAutoMode(null);
    saveSeriesMode(m);
  };
  const cycleMode = () => {
    const i = READER_MODES.findIndex((m) => m.value === mode);
    const next = READER_MODES[(i + 1) % READER_MODES.length];
    setMode(next.value);
    toast(`${next.label} (kept for this series)`);
  };
  const makeDefault = () => {
    updateSettings({ readerMode: mode });
    saveSeriesMode(undefined);
    toast(`${modeInfo.label} is now the default for every series`, 'success');
  };
  const useDefault = () => {
    restored.current = false;
    setAutoMode(null);
    saveSeriesMode(undefined);
  };

  // Long-strip pages (much taller than wide) read best as a webtoon: switch for this chapter.
  const detected = useRef(false);
  useEffect(() => {
    if (!pages || detected.current || seriesMode || autoMode || !s.readerAutoDetect || s.readerMode === 'webtoon') return;
    if (Object.values(ratios).some((r) => r < 0.45)) {
      detected.current = true;
      strips.add(mediaId);
      restored.current = false;
      setAutoMode('webtoon');
      toast('Long-strip pages, so this chapter opens as Webtoon');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratios, pages, seriesMode, s.readerAutoDetect, s.readerMode]);

  const goChapter = useCallback(
    (delta: 1 | -1, at?: ReaderStart) => {
      const verb = delta > 0 ? 'Moving to' : 'Back to';
      if (props.kind === 'online') {
        const index = chapterBeside(props.chapters, props.index, delta);
        const c = props.chapters[index];
        if (c) {
          announce = `${verb} ${chapterLabel(c.number, c.title)}`;
          openReader({ ...props, index, at });
        }
      } else {
        const next = props.queue[queueIdx + delta];
        if (next) {
          announce = `${verb} ${chapterLabel(next.episode, next.episodeTitle)}`;
          openReader({ ...props, task: next, at });
        }
      }
    },
    [props, queueIdx],
  );

  // Back from the first page: the last page of the chapter before (one page back, not a whole chapter), unless
  // Settings → Reading says otherwise.
  const pastStart = useCallback(() => {
    if (!hasPrev) return void toast('This is the first page of the first chapter');
    if (s.readerBackTo === 'stay') return void toast('First page of this chapter', 'info', { label: 'Previous chapter', run: () => goChapter(-1) });
    goChapter(-1, s.readerBackTo === 'start' ? 'start' : 'end');
  }, [hasPrev, goChapter, s.readerBackTo]);
  /** The last chapter is read: the end scene is up. */
  const [finished, setFinished] = useState(false);
  const pastEnd = useCallback(() => (hasNext ? goChapter(1) : setFinished(true)), [hasNext, goChapter]);

  /** Webtoon: at the top of the first page (the button to the chapter before is above it). */
  const atTop = () => (scroller.current?.scrollTop ?? 0) <= (scroller.current?.querySelector<HTMLElement>('[data-index="0"]')?.offsetTop ?? 0) + 4;
  const step = useCallback(
    (dir: 1 | -1, share = 0.85) => {
      if (!pages) return;
      moved.current = true;
      holding.current = -1;
      if (!paged) {
        const el = scroller.current;
        if (!el) return;
        if (dir < 0 && atTop()) return pastStart();
        if (dir > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 4) return pastEnd();
        el.scrollBy({ top: dir * el.clientHeight * share, behavior: 'smooth' });
        return;
      }
      // A page taller than the screen (fit to width, zoomed in) is scrolled through before the page turns.
      const el = stage.current;
      if (el) {
        const room = dir > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
        if (room > 4) {
          el.scrollBy({ top: dir * Math.min(room, el.clientHeight * 0.85), behavior: 'smooth' });
          return;
        }
      }
      const ni = spreadIdx + dir;
      if (ni < 0) return pastStart();
      if (ni >= spreads.length) return pastEnd();
      cameBack.current = dir < 0;
      setPage(spreads[ni][0]);
    },
    [pages, paged, spreadIdx, spreads, pastStart, pastEnd],
  );
  const stepRef = useRef(step);
  stepRef.current = step;

  const jumpTo = (i: number) => {
    cameBack.current = false;
    moved.current = true;
    holding.current = -1;
    setSpan([i, i + 1]);
    setPage(i);
    if (!paged) scroller.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView();
    setOverview(false);
  };

  // Webtoon: track current page while scrolling, restore saved position once.
  useEffect(() => {
    if (paged || !pages) return;
    const root = scroller.current;
    if (!root) return;
    // Current page = the last page whose top edge is above the reading line (a third of the way down).
    const update = () => {
      const top = root.getBoundingClientRect().top;
      const line = top + root.clientHeight / 3;
      const bottom = top + root.clientHeight;
      let cur = 0;
      let y = 0;
      let from = -1;
      let to = 0;
      for (const el of root.querySelectorAll<HTMLElement>('[data-index]')) {
        const r = el.getBoundingClientRect();
        if (r.top > bottom) break;
        const i = Number(el.dataset.index) || 0;
        if (r.top <= line) {
          cur = i;
          y = r.height > 0 ? Math.min(1, (line - r.top) / r.height) : 0;
        }
        if (r.bottom >= top) {
          if (from < 0) from = i;
          to = i;
        }
      }
      if (from >= 0) setSpan((x) => (x[0] === from && x[1] === to ? x : [from, to]));
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) (cur = pages.length - 1), (y = 1);
      if (holding.current >= 0) return; // still settling on the restored page
      pageY.current = y;
      setPage(cur);
      laterY();
    };
    // The exact spot: as soon as the scrolling rests, and every second and a half while it goes on.
    let yTimer: number | undefined;
    let ySince = 0;
    const laterY = () => {
      const now = Date.now();
      if (!yTimer) ySince = now;
      clearTimeout(yTimer);
      yTimer = window.setTimeout(() => ((yTimer = undefined), saveY.current()), Math.max(0, Math.min(250, ySince + 1500 - now)));
    };
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    // Restoring the saved page: pages above it are still loading and change height, which used to push the
    // reading line back and save an earlier page over the real one. Keep the saved page in view (and saved)
    // until the layout settles or you scroll yourself.
    let ro: ResizeObserver | null = null;
    let hold: number | undefined;
    const release = () => {
      holding.current = -1;
      ro?.disconnect();
      ro = null;
      clearTimeout(hold);
      for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) window.removeEventListener(ev, release, true);
    };
    if (!restored.current) {
      restored.current = true;
      const target = page;
      const y0 = cameBack.current ? 0 : (pageY.current ?? 0);
      if (target > 0 || hasPrev || y0) {
        holding.current = target;
        // Gone back into this chapter: the end of its last page, at the bottom of the screen.
        const snap = () => scrollToSpot(root, target, y0, cameBack.current);
        snap();
        setTimeout(() => holding.current === target && snap(), 60);
        if (typeof ResizeObserver !== 'undefined') {
          ro = new ResizeObserver(() => {
            if (holding.current !== target) return;
            snap();
            onScroll();
          });
          for (const el of Array.from(root.children)) ro.observe(el);
        }
        hold = window.setTimeout(release, 6000);
        for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) window.addEventListener(ev, release, { capture: true, passive: true });
      }
    }
    onScroll();
    return () => {
      release();
      clearTimeout(yTimer);
      saveY.current();
      root.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paged, pages]);

  // ───── Zoom ─────
  const view = () => (paged ? stage.current : scroller.current);
  const zoomTo = useCallback(
    (next: number, at?: { x: number; y: number }) => {
      const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(next * 100) / 100));
      const prev = zoomRef.current;
      if (z === prev) return;
      const el = paged ? stage.current : scroller.current;
      if (el) {
        const r = el.getBoundingClientRect();
        const px = at ? at.x - r.left : el.clientWidth / 2;
        const py = at ? at.y - r.top : paged ? el.clientHeight / 2 : el.clientHeight / 3;
        zoomAnchor.current = { px, py, cx: el.scrollLeft + px, cy: el.scrollTop + py, f: z / prev };
      }
      zoomRef.current = z;
      lastZoom = z;
      setZoom(z);
    },
    [paged],
  );
  // After the new size is laid out, scroll so the anchor point stays put.
  useLayoutEffect(() => {
    const a = zoomAnchor.current;
    const el = view();
    zoomAnchor.current = null;
    if (!a || !el) return;
    el.scrollLeft = a.cx * a.f - a.px;
    el.scrollTop = a.cy * a.f - a.py;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom]);

  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Ctrl + wheel (and trackpad pinch, which arrives as one) zooms at the cursor.
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const d = Math.max(-50, Math.min(50, e.deltaY));
      zoomTo(zoomRef.current * Math.exp(-d * 0.006), { x: e.clientX, y: e.clientY });
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => window.removeEventListener('wheel', onWheel);
  }, [zoomTo]);

  // Two-finger pinch on touch screens.
  useEffect(() => {
    const el = view();
    if (!el) return;
    let pinch: { d: number; z: number } | null = null;
    let swipe: { x: number; y: number; t: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinch = { d: dist(e.touches), z: zoomRef.current };
        swipe = null;
      } else if (e.touches.length === 1) swipe = { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() };
    };
    // Paged, not zoomed in: a quick swipe turns the page (left / right, or up / down in vertical pages).
    const onSwipeEnd = (e: TouchEvent) => {
      const sw = swipe;
      swipe = null;
      if (!sw || !paged || zoomRef.current > 1.01 || Date.now() - sw.t > 600) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sw.x;
      const dy = t.clientY - sw.y;
      if (vertical) {
        if (Math.abs(dy) > 50 && Math.abs(dy) > Math.abs(dx) * 1.3) stepRef.current(dy < 0 ? 1 : -1);
      } else if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.3) stepRef.current((rtl ? dx > 0 : dx < 0) ? 1 : -1);
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const t = e.touches;
      zoomTo(pinch.z * (dist(t) / pinch.d), { x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2 });
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length === 0 && !pinch) onSwipeEnd(e);
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paged, vertical, rtl, !!pages, zoomTo]);

  // Paged: a new page starts at its top (and at its first column: the right one in R → L).
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    el.scrollTop = cameBack.current ? el.scrollHeight : 0;
    el.scrollLeft = rtl !== cameBack.current ? el.scrollWidth : 0;
    if (!paged || !pages) return;
    // A page taller than the screen: back to the spot where you stopped, once it has its height.
    let y0 = !cameBack.current && !restored.current ? (pageY.current ?? 0) : 0;
    restored.current = true;
    pageY.current = y0 || undefined;
    const back = () => y0 && el.scrollHeight > el.clientHeight + 4 && (el.scrollTop = y0 * el.scrollHeight - el.clientHeight / 3);
    back();
    const ro = new ResizeObserver(back);
    if (y0) for (const c of Array.from(el.children)) ro.observe(c);
    let t: number | undefined;
    const mine = () => (y0 = 0);
    const onScroll = () => {
      if (y0 || el.scrollHeight <= el.clientHeight + 4) return;
      pageY.current = Math.min(1, (el.scrollTop + el.clientHeight / 3) / el.scrollHeight);
      clearTimeout(t);
      t = window.setTimeout(() => saveY.current(), 250);
    };
    const settled = window.setTimeout(mine, 6000);
    for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) el.addEventListener(ev, mine, { capture: true, passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      ro.disconnect();
      clearTimeout(t);
      clearTimeout(settled);
      for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) el.removeEventListener(ev, mine, true);
      el.removeEventListener('scroll', onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spreadIdx, paged, rtl, !!pages]);

  // The mouse wheel turns pages. A page taller than the window scrolls first; the same spin never does both.
  useEffect(() => {
    if (!paged) return;
    let sum = 0;
    let last = 0;
    let turned = 0;
    let scrolled = 0;
    const onWheel = (e: WheelEvent) => {
      const el = stage.current;
      if (e.ctrlKey || !el || !el.contains(e.target as Node)) return;
      const now = Date.now();
      const d = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : rtl ? -e.deltaX : e.deltaX;
      const room = d > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
      if (room > 4 || now - scrolled < 220) return void (scrolled = now);
      sum = now - last > 300 || Math.sign(sum) !== Math.sign(d) ? d : sum + d;
      last = now;
      if (Math.abs(sum) < 60 || now - turned < 320) return;
      turned = now;
      sum = 0;
      stepRef.current(d > 0 ? 1 : -1);
    };
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => window.removeEventListener('wheel', onWheel);
  }, [paged, rtl]);

  // The volume keys turn pages (Android, when switched on).
  useEffect(() => {
    if (!s.readerVolumeKeys || !window.lumina.volumeKeys) return;
    window.lumina.volumeKeys((dir) => stepRef.current(dir));
    return () => window.lumina.volumeKeys?.(null);
  }, [s.readerVolumeKeys]);

  // The phone's or mouse's back button: closes what's open on top first, then goes by the setting.
  useEffect(() => {
    setReaderBack(() => {
      if (overview) return setOverview(false), true;
      if (modeMenu) return setModeMenu(false), true;
      if (menu) return setMenu(false), true;
      const first = !hasPrev && (paged ? spreadIdx === 0 : atTop());
      if (s.readerBackButton !== 'page' || !pages || first) return false;
      step(-1);
      return true;
    });
    return () => setReaderBack(null);
  });

  useEffect(() => {
    const yes = () => void (moved.current = true);
    for (const ev of ['wheel', 'touchmove', 'keydown'] as const) window.addEventListener(ev, yes, { passive: true });
    return () => {
      for (const ev of ['wheel', 'touchmove', 'keydown'] as const) window.removeEventListener(ev, yes);
    };
  }, []);

  // Drag with the mouse to pan a page that's bigger than the window.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragged.current = false;
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1) return;
    drag.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 6) return;
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    e.currentTarget.scrollLeft = d.sl - dx;
    e.currentTarget.scrollTop = d.st - dy;
  };
  const onPointerUp = () => {
    if (drag.current?.moved) dragged.current = true;
    drag.current = null;
  };

  // ───── Webtoon auto-scroll ─────
  useEffect(() => {
    if (!auto || paged) return;
    const el = scroller.current;
    if (!el) return;
    holding.current = -1; // moving from here on: not held in place
    let pos = el.scrollTop;
    let last = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const dt = Math.min(100, now - last);
      last = now;
      if (Math.abs(el.scrollTop - pos) > 2) pos = el.scrollTop; // the user scrolled: carry on from there
      pos += (getState().settings.readerAutoSpeed * dt) / 1000;
      el.scrollTop = pos;
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
        autoReachedEnd.current = true;
        return setAuto(false);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [auto, paged, pages]);
  const toggleAuto = () => {
    if (paged) return;
    autoReachedEnd.current = false;
    setAuto((v) => {
      if (!v) setUi(false);
      return !v;
    });
  };

  // Webtoon auto-continue: the end of the chapter in view moves on to the next one a second later.
  useEffect(() => {
    const el = endRef.current;
    if (!el || paged || !hasNext || !s.readerAutoNext) return;
    // Only once you've actually scrolled through (a short chapter whose pages are still loading shouldn't skip ahead).
    const io = new IntersectionObserver(([en]) => setNextIn(en.isIntersecting && (moved.current || auto) && (scroller.current?.scrollTop ?? 0) > 300 ? 1 : null), { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, [paged, hasNext, s.readerAutoNext, pages, auto]);
  // The very last chapter read to the bottom: the end scene comes up, once. Gone back from it, the page stays yours.
  const sceneShown = useRef(false);
  useEffect(() => {
    const el = scroller.current;
    if (!el || paged || hasNext || !pages || !s.readerAutoNext) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(t);
      if (sceneShown.current || !(moved.current || auto) || el.scrollTop < 300 || el.scrollTop + el.clientHeight < el.scrollHeight - 6) return;
      t = setTimeout(() => ((sceneShown.current = true), setFinished(true)), 900);
    };
    el.addEventListener('scroll', look, { passive: true });
    return () => (clearTimeout(t), el.removeEventListener('scroll', look));
  }, [paged, hasNext, s.readerAutoNext, pages, auto]);
  useEffect(() => {
    if (nextIn == null) return;
    if (nextIn <= 0) {
      carryAuto = auto || autoReachedEnd.current;
      goChapter(1);
      return;
    }
    const t = setTimeout(() => setNextIn((n) => (n == null ? n : n - 1)), 1000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextIn]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (((tag === 'INPUT' || tag === 'SELECT') && e.key !== 'Escape') || (tag === 'BUTTON' && e.key === ' ')) return;
      const key = e.key.toLowerCase(); // letters, with Caps Lock on too
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        return zoomTo(zoomRef.current * 1.25);
      }
      if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        return zoomTo(zoomRef.current / 1.25);
      }
      if (e.key === '0') {
        e.preventDefault();
        return zoomTo(1);
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (key === 'a') return toggleAuto();
      if (key === 'm') return cycleMode();
      if (key === 'g') return setOverview((v) => !v);
      const fwd = rtl ? 'ArrowLeft' : 'ArrowRight';
      const back = rtl ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === fwd || e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey) || (paged && e.key === 'ArrowDown')) {
        e.preventDefault();
        step(1);
      } else if (e.key === back || e.key === 'PageUp' || e.key === ' ' || (paged && e.key === 'ArrowUp')) {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        scroller.current?.scrollBy({ top: (e.key === 'ArrowDown' ? 0.25 : -0.25) * scroller.current.clientHeight, behavior: 'smooth' });
      } else if (pages && (e.key === 'Home' || e.key === 'End')) {
        e.preventDefault();
        jumpTo(e.key === 'Home' ? 0 : lastIdx);
      } else if (e.key === 'Escape') {
        if (overview) setOverview(false);
        else if (modeMenu) setModeMenu(false);
        else if (menu) setMenu(false);
        else close();
      }
      else if (key === 'f') toggleFs();
      else if (key === 'n' && hasNext) goChapter(1);
      else if (key === 'p' && hasPrev) goChapter(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const toggleFs = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  };
  const close = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    closeReader();
  };

  // Tap zones (paged): left / right thirds turn pages, the middle shows the controls.
  const onTap = (e: React.MouseEvent) => {
    if (dragged.current) return void (dragged.current = false);
    if (menu) return setMenu(false);
    if (modeMenu) return setModeMenu(false);
    if (auto) return setAuto(false); // a tap stops the scrolling, nothing else
    const zones = s.readerTapZones ?? 'normal';
    const pos = tapPos(e);
    // Middle: show / hide the controls. Right side: next page. Left side: back. Same in every layout
    // (in Webtoon it scrolls a screen down, or back up a little).
    if (zones === 'off' || (pos > 0.35 && pos < 0.65)) return setUi((v) => !v);
    let forward = pos >= 0.65;
    if (zones === 'reversed') forward = !forward;
    setUi(false);
    step(forward ? 1 : -1, forward ? 0.85 : 0.6);
  };
  /** Where the tap landed across the screen, left (0) → right (1). */
  const tapPos = (e: React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return (e.clientX - r.left) / r.width;
  };
  // Double-click (the middle of the page in the paged layouts) zooms in there, or back out.
  const onDoubleTap = (e: React.MouseEvent) => {
    if ((s.readerTapZones ?? 'normal') !== 'off') {
      const pos = tapPos(e);
      if (pos <= 0.35 || pos >= 0.65) return;
    }
    zoomTo(zoomRef.current > 1.05 ? 1 : 2, { x: e.clientX, y: e.clientY });
  };

  // Paged page sizes, from each page's shape: fit the screen, its width or its height, then zoom.
  const pageSizes = useMemo(() => {
    const sp = spreads[spreadIdx] ?? [];
    const rs = sp.map((i) => ratios[i] ?? 0.7);
    const sum = rs.reduce((a, b) => a + b, 0) || 0.7;
    const h = (fit === 'width' ? vp.w / sum : fit === 'height' ? vp.h : Math.min(vp.h, vp.w / sum)) * zoom;
    return rs.map((r) => ({ width: Math.round(h * r), height: Math.round(h) }));
  }, [spreads, spreadIdx, ratios, fit, vp, zoom]);

  const filter = `${(s.readerBright ?? 1) < 1 ? `brightness(${s.readerBright}) ` : ''}${s.readerColor === 'gray' ? 'grayscale(1) ' : s.readerColor === 'invert' ? 'invert(1) hue-rotate(180deg) ' : ''}contrast(${s.readerContrast}) ${s.readerNight ? `sepia(${s.readerNight * 0.55}) brightness(${1 - s.readerNight * 0.2})` : ''}`;

  const chapters = online ? props.chapters : null;
  const propsRef = useRef(props);
  propsRef.current = props;
  const onPick = useCallback((index: number) => {
    if (propsRef.current.kind === 'online') openReader({ ...propsRef.current, index, at: undefined });
  }, []);
  const pannable = zoom > 1.01 || (paged && fit !== 'screen');
  const zoomPct = `${Math.round(zoom * 100)}%`;

  return (
    <div
      className={cx('reader', `mode-${mode}`, `bg-${s.readerBg ?? 'black'}`, !ui && 'hide-ui', pannable && 'pannable')}
      style={{
        ['--page-gap' as any]: `${s.readerGap}px`,
        ['--page-filter' as any]: filter,
        ['--wt-w' as any]: `calc(min(100%, ${s.readerWidth ?? 900}px) * ${zoom})`,
      }}
    >
      {error ? (
        <div className="player-center">
          <div className="player-error glass strong">
            <b>Can't open this chapter</b>
            <span>{error}</span>
            <div className="row-actions">
              <button className="btn primary" onClick={() => (online && forgetPages(props.extId, ch!.id), setAttempt((n) => n + 1))}>Try again</button>
              <button className="btn glass" onClick={close}>Close</button>
            </div>
          </div>
        </div>
      ) : !pages ? (
        <div className="player-center">
          <Spinner size={46} />
        </div>
      ) : paged ? (
        <div
          className="reader-stage"
          ref={stage}
          onClick={onTap}
          onDoubleClick={onDoubleTap}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div className={cx('spread', rtl && 'rtl', spreads[spreadIdx]?.length === 2 && 'two')}>
            {(spreads[spreadIdx] ?? []).map((i, k) => (
              <PageImg key={`${i}|${pages[i]}`} src={pages[i]} index={i} crop={s.readerCrop} onRatio={onRatio} onDead={onDead} className="rpage" style={pageSizes[k]} />
            ))}
          </div>
          {/* keep neighbours decoded for instant turns */}
          <div className="preload" aria-hidden>
            {[spreadIdx + 1, spreadIdx - 1]
              .flatMap((si) => spreads[si] ?? [])
              .filter(shows)
              .map((i) => (
                <PageImg key={`${i}|${pages[i]}`} src={pages[i]} index={i} crop={s.readerCrop} onRatio={onRatio} />
              ))}
          </div>
        </div>
      ) : (
        <div
          className="reader-scroll"
          ref={scroller}
          onClick={onTap}
          onDoubleClick={onDoubleTap}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          {hasPrev && (
            <button className="btn sm ghost chapter-start" onClick={(e) => (e.stopPropagation(), goChapter(-1, 'end'))}>
              <IChevronL size={14} /> Chapter {props.kind === 'online' ? props.chapters[prevIdx].number : props.queue[prevIdx].episode}
            </button>
          )}
          {pages.map((src, i) => (
            <PageImg key={`${i}|${src}`} src={src} index={i} crop={s.readerCrop} show={shows(i)} ratio={ratios[i] ?? usual} onRatio={onRatio} onDead={onDead} className="rpage" />
          ))}
          <div className="chapter-end" ref={endRef}>
            <b>End of chapter {number}</b>
            {hasNext ? (
              <>
                <button className="btn primary" onClick={(e) => (e.stopPropagation(), (carryAuto = auto || autoReachedEnd.current), goChapter(1))}>
                  {nextIn != null ? `Moving to ${chapterLabel(props.kind === 'online' ? props.chapters[nextIdx].number : props.queue[nextIdx].episode)}…` : 'Next chapter'}
                </button>
                {nextIn != null && (
                  <button className="btn sm ghost" onClick={(e) => (e.stopPropagation(), setNextIn(null))}>
                    Stay here
                  </button>
                )}
              </>
            ) : (
              <button className="btn primary" onClick={(e) => (e.stopPropagation(), setFinished(true))}>
                See what's next
              </button>
            )}
          </div>
        </div>
      )}
      {finished && !hasNext && (
        <EndScene
          kind="manga"
          mediaId={mediaId}
          title={props.kind === 'online' ? props.title : props.task.title}
          cover={props.kind === 'online' ? props.cover : props.task.cover}
          at={number}
          total={total}
          onBack={() => setFinished(false)}
          onLeave={close}
          actions={
            <button className="btn ghost" onClick={close}>
              <IBack size={16} /> Back to chapters
            </button>
          }
        />
      )}
      {s.readerNight > 0 && <div className="night-tint" style={{ opacity: s.readerNight * 0.35 }} />}
      {tapHint && (
        <div className={cx('tap-hint', (s.readerTapZones ?? 'normal') === 'reversed' && 'reversed')} aria-hidden onClick={() => setTapHint(false)}>
          <div className="tap-zone back">
            <IChevronL size={34} />
            <span>Tap to go back</span>
          </div>
          <div className="tap-zone mid">
            <span>Tap the middle for controls</span>
          </div>
          <div className="tap-zone next">
            <span>Tap for next page</span>
            <IChevronR size={34} />
          </div>
        </div>
      )}
      {banner && (
        <div className="chapter-banner glass strong" role="status">
          {banner}
        </div>
      )}

      <div className="reader-top glass strong">
        <button className="icon-btn" onClick={close} aria-label="Close reader" title="Close (Esc)">
          <IBack size={20} />
        </button>
        <div className="player-title">
          <b>{title}</b>
          {chapters && chapters.length > 1 ? (
            <ChapterSelect chapters={chapters} index={(props as Extract<ReaderProps, { kind: 'online' }>).index} onPick={onPick} />
          ) : (
            <span>
              Chapter {number}
              {chTitle ? ` · ${chTitle}` : ''}
              {task ? ' · Offline' : ''}
            </span>
          )}
        </div>
        <div className="spacer" />
        <IncognitoPill />
        <button className="icon-btn" onClick={toggleFs} title="Fullscreen (F)">
          <IFull size={20} />
        </button>
        <button className={cx('icon-btn', menu && 'active')} onClick={() => setMenu(!menu)} title="Reader settings">
          <ISettings size={20} />
        </button>
      </div>

      {menu && (
        <div className="reader-menu glass strong" onClick={(e) => e.stopPropagation()}>
          <Segmented
            size="sm"
            value={menuTab}
            onChange={setMenuTab}
            options={[
              { value: 'layout', label: 'Layout' },
              { value: 'picture', label: 'Picture' },
              { value: 'controls', label: 'Controls' },
            ]}
          />
          {menuTab === 'layout' && (
            <>
              <div className="field">
                <span>Reading mode {seriesMode ? '(this series)' : autoMode ? '(long strips detected)' : '(default)'}</span>
                <Segmented<ReaderMode> size="sm" value={mode} onChange={setMode} options={READER_MODES.map((m) => ({ value: m.value, label: m.short }))} />
                <ModeScope seriesMode={seriesMode} defaultMode={s.readerMode} mode={mode} onMakeDefault={makeDefault} onUseDefault={useDefault} />
              </div>
              {paged ? (
                <div className="field">
                  <span>Page fit</span>
                  <Segmented<ReaderFit>
                    size="sm"
                    value={fit}
                    onChange={(v) => updateSettings({ readerFit: v })}
                    options={[
                      { value: 'screen', label: 'Whole page' },
                      { value: 'width', label: 'Width' },
                      { value: 'height', label: 'Height' },
                    ]}
                  />
                </div>
              ) : (
                <>
                  <label className="field">
                    <span>Page width: {s.readerWidth ?? 900}px</span>
                    <input type="range" min={400} max={2400} step={50} value={s.readerWidth ?? 900} onChange={(e) => updateSettings({ readerWidth: Number(e.target.value) })} />
                  </label>
                  <label className="field">
                    <span>Gap between pages: {s.readerGap}px</span>
                    <input type="range" min={0} max={40} value={s.readerGap} onChange={(e) => updateSettings({ readerGap: Number(e.target.value) })} />
                  </label>
                </>
              )}
              {mode === 'double' && (
                <div className="field row">
                  <span>Shift the pairs by one page</span>
                  <Toggle checked={shift} onChange={setShift} />
                </div>
              )}
              <div className="field row">
                <span>Crop white margins</span>
                <Toggle checked={s.readerCrop} onChange={(v) => updateSettings({ readerCrop: v })} />
              </div>
              <div className="field row">
                <span>Page number while reading</span>
                <Toggle checked={s.readerPageNum ?? true} onChange={(v) => updateSettings({ readerPageNum: v })} />
              </div>
            </>
          )}
          {menuTab === 'picture' && (
            <>
              <label className="field">
                <span>Brightness: {Math.round((s.readerBright ?? 1) * 100)}%</span>
                <input type="range" min={0.3} max={1} step={0.05} value={s.readerBright ?? 1} onChange={(e) => updateSettings({ readerBright: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>Contrast: {Math.round(s.readerContrast * 100)}%</span>
                <input type="range" min={1} max={1.6} step={0.05} value={s.readerContrast} onChange={(e) => updateSettings({ readerContrast: Number(e.target.value) })} />
              </label>
              <label className="field">
                <span>Night tint: {Math.round(s.readerNight * 100)}%</span>
                <input type="range" min={0} max={1} step={0.05} value={s.readerNight} onChange={(e) => updateSettings({ readerNight: Number(e.target.value) })} />
              </label>
              <div className="field">
                <span>Colours</span>
                <Segmented size="sm" value={s.readerColor ?? 'normal'} onChange={(v) => updateSettings({ readerColor: v })} options={READER_COLORS} />
              </div>
              <div className="field">
                <span>Background</span>
                <Segmented
                  size="sm"
                  value={s.readerBg ?? 'black'}
                  onChange={(v) => updateSettings({ readerBg: v })}
                  options={[
                    { value: 'black', label: 'Black' },
                    { value: 'gray', label: 'Grey' },
                    { value: 'white', label: 'White' },
                  ]}
                />
              </div>
            </>
          )}
          {menuTab === 'controls' && (
            <>
              <div className="field">
                <span>Going back from a chapter's first page</span>
                <Segmented size="sm" value={s.readerBackTo ?? 'page'} onChange={(v) => updateSettings({ readerBackTo: v })} options={READER_BACK_TO} />
              </div>
              <div className="field">
                <span>{window.lumina.volumeKeys ? 'The phone’s back button' : 'The mouse’s back button'}</span>
                <Segmented size="sm" value={s.readerBackButton ?? 'close'} onChange={(v) => updateSettings({ readerBackButton: v })} options={READER_BACK_BUTTON} />
              </div>
              <div className="field">
                <span>Tap zones</span>
                <Segmented
                  size="sm"
                  value={s.readerTapZones ?? 'normal'}
                  onChange={(v) => updateSettings({ readerTapZones: v })}
                  options={[
                    { value: 'normal', label: 'Normal' },
                    { value: 'reversed', label: 'Reversed' },
                    { value: 'off', label: 'Off' },
                  ]}
                />
              </div>
              {window.lumina.volumeKeys && (
                <div className="field row">
                  <span>Volume keys turn pages</span>
                  <Toggle checked={!!s.readerVolumeKeys} onChange={(v) => updateSettings({ readerVolumeKeys: v })} />
                </div>
              )}
              {!paged && (
                <>
                  <div className="field row">
                    <span>Go on to the next chapter by itself</span>
                    <Toggle checked={!!s.readerAutoNext} onChange={(v) => updateSettings({ readerAutoNext: v })} />
                  </div>
                  <label className="field">
                    <span>Auto-scroll speed: {s.readerAutoSpeed ?? 120} px/s</span>
                    <input type="range" min={20} max={600} step={10} value={s.readerAutoSpeed ?? 120} onChange={(e) => updateSettings({ readerAutoSpeed: Number(e.target.value) })} />
                  </label>
                </>
              )}
              <label className="field">
                <span>Pages to load ahead: {s.readerPrefetch}</span>
                <input type="range" min={1} max={12} value={s.readerPrefetch} onChange={(e) => updateSettings({ readerPrefetch: Number(e.target.value) })} />
              </label>
              <div className="reader-keys small muted desktop-only">
                <b>Keys</b> {vertical ? '↑ ↓' : '← →'} or Space turn page · Home / End first and last page · N / P chapter · M reading mode · G all pages · + − 0 zoom
                {paged ? ' · mouse wheel turns pages' : ' · A auto-scroll'} · F fullscreen
              </div>
            </>
          )}
        </div>
      )}

      {pages && (
        <div className="reader-bottom glass strong" onClick={(e) => e.stopPropagation()}>
          <div className={cx('bar-nav', rtl && 'rtl')}>
            <button className="icon-btn" disabled={!hasPrev} onClick={() => goChapter(-1)} title="Previous chapter (P)">
              <IPrev size={18} />
            </button>
            <button className="icon-btn" disabled={!hasPrev && spreadIdx === 0 && page === 0} onClick={() => step(-1)} title="Back a page">
              <IChevronL size={20} />
            </button>
            <span className="small page-count">{page + 1}</span>
            <input
              className={cx('page-slider', rtl && 'rtl')}
              type="range"
              min={0}
              max={lastIdx}
              value={page}
              onChange={(e) => jumpTo(Number(e.target.value))}
              aria-label="Page"
            />
            <span className="small page-count">{pages.length}</span>
            <button className="icon-btn" disabled={!hasNext && atEnd} onClick={() => step(1)} title="Next page">
              <IChevronR size={20} />
            </button>
            <button className="icon-btn" disabled={!hasNext} onClick={() => goChapter(1)} title="Next chapter (N)">
              <INext size={18} />
            </button>
          </div>
          <span className="bar-sep" />
          <div className="bar-tools">
          <button className={cx('mode-btn', modeMenu && 'active')} onClick={() => setModeMenu(!modeMenu)} title="Reading mode (M)">
            <IBook size={16} /> <span>{modeInfo.short}</span>
          </button>
          <button className={cx('icon-btn', overview && 'active')} onClick={() => setOverview(!overview)} title="All pages (G)">
            <IGrid size={18} />
          </button>
          <span className="bar-sep" />
          <button className="icon-btn" disabled={zoom <= ZOOM_MIN} onClick={() => zoomTo(zoom / 1.25)} title="Zoom out (−)">
            <IZoomOut size={19} />
          </button>
          <button className="zoom-pct" onClick={() => zoomTo(1)} title="Reset zoom (0)">
            {zoomPct}
          </button>
          <button className="icon-btn" disabled={zoom >= ZOOM_MAX} onClick={() => zoomTo(zoom * 1.25)} title="Zoom in (+)">
            <IZoomIn size={19} />
          </button>
          {!paged && (
            <button className={cx('icon-btn', auto && 'active')} onClick={toggleAuto} title="Auto-scroll (A)">
              <IScrollDown size={19} />
            </button>
          )}
          </div>
        </div>
      )}

      {modeMenu && pages && (
        <div className="mode-pop glass strong" onClick={(e) => e.stopPropagation()}>
          <div className="mode-pop-head small muted">Reading mode · {seriesMode ? 'kept for this series' : autoMode ? 'long strips detected' : 'your default'}</div>
          {READER_MODES.map((m) => (
            <button key={m.value} className={cx('mode-opt', m.value === mode && 'on')} onClick={() => (setMode(m.value), setModeMenu(false))}>
              <span className="mode-opt-text">
                <b>{m.label}</b>
                <span className="small muted">{m.hint}</span>
              </span>
              {m.value === mode && <ICheck size={16} />}
            </button>
          ))}
          <ModeScope seriesMode={seriesMode} defaultMode={s.readerMode} mode={mode} onMakeDefault={makeDefault} onUseDefault={useDefault} />
        </div>
      )}

      {overview && pages && (
        <div className="reader-overview" onClick={() => setOverview(false)}>
          <div className="overview-head" onClick={(e) => e.stopPropagation()}>
            <b>All pages</b>
            <span className="muted small">{pages.length} pages · click one to jump there</span>
            <div className="spacer" />
            <button className="btn sm glass" onClick={() => setOverview(false)}>Close</button>
          </div>
          <div className={cx('overview-grid', rtl && 'rtl')} onClick={(e) => e.stopPropagation()}>
            {pages.map((src, i) => (
              <button key={i} className={cx('ov-page', (paged ? spreads[spreadIdx]?.includes(i) : i === page) && 'on')} onClick={() => jumpTo(i)}>
                <img src={src} loading="lazy" decoding="async" alt="" draggable={false} />
                <span>{i + 1}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {(s.readerPageNum ?? true) && pages && !ui && !overview && (
        <div className="page-pill">
          {paged && spreads[spreadIdx]?.length === 2 ? `${spreads[spreadIdx][0] + 1}–${spreads[spreadIdx][1] + 1}` : page + 1} / {pages.length}
        </div>
      )}
    </div>
  );
}

/** Where the current reading mode comes from, with the two ways to change that. */
function ModeScope({
  seriesMode,
  defaultMode,
  mode,
  onMakeDefault,
  onUseDefault,
}: {
  seriesMode?: ReaderMode;
  defaultMode: ReaderMode;
  mode: ReaderMode;
  onMakeDefault: () => void;
  onUseDefault: () => void;
}) {
  const label = (m: ReaderMode) => READER_MODES.find((x) => x.value === m)?.label ?? m;
  if (!seriesMode && mode === defaultMode) return <div className="mode-scope small muted">Picking a mode keeps it for this series.</div>;
  return (
    <div className="mode-scope small">
      {mode !== defaultMode && (
        <button className="btn sm ghost" onClick={onMakeDefault} title="Use this mode for every series without one of its own">
          Make default
        </button>
      )}
      {seriesMode && (
        <button className="btn sm ghost" onClick={onUseDefault} title="Forget this series' mode">
          Use default ({label(defaultMode)})
        </button>
      )}
    </div>
  );
}
