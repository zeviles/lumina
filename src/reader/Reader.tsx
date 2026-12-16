// Manga / comic reader: vertical webtoon scroll, single pages (LTR / RTL) and two-page spreads,
// with zoom (Ctrl+wheel / pinch / double-click / + -), drag to pan, fit modes and webtoon auto-scroll.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { closeReader, openReader, type ReaderProps } from '../nav';
import { playableUrl, sourcePages } from '../lib/extensions';
import { syncProgress } from '../lib/anilist';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { addHistory, getState, isIncognito, persistNow, READER_MODES, setState, subscribeState, updateSettings, useAppState, type ReaderFit, type ReaderMode, type ReadPos } from '../state';
import { askDevices } from '../lib/devices';
import { downloadsLoaded, findDownload, getDownloadTasks } from '../lib/downloads';
import { Segmented, Spinner, Toggle } from '../components/ui';
import { IBack, IBook, ICheck, IChevronL, IChevronR, IFull, IGrid, IScrollDown, ISettings, IZoomIn, IZoomOut } from '../components/icons';
import { useActiveArt } from '../lib/backdrop';

const ZOOM_MIN = 1;
const ZOOM_MAX = 4;
/** Zoom carries over to the next chapter. */
let lastZoom = 1;
/** Auto-scroll carries over when a webtoon chapter goes on to the next one by itself. */
let carryAuto = false;
/** "Moving to chapter 12" — shown by the next Reader when it opens. */
let announce: string | null = null;
/** The "tap here" hint shows once per launch. */
let tapHintShown = false;
const chapterLabel = (n: number, t?: string) => `chapter ${n}${t && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(t.trim()) ? `: ${t}` : ''}`;

// ───────────── Auto-crop white / black margins ─────────────
const cropCache = new Map<string, Promise<string>>();
function cropMargins(src: string): Promise<string> {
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

function PageImg({
  src,
  crop,
  onRatio,
  className,
  eager,
  index,
  style,
}: {
  src: string;
  crop: boolean;
  onRatio: (r: number) => void;
  className?: string;
  eager?: boolean;
  index: number;
  style?: React.CSSProperties;
}) {
  const [url, setUrl] = useState(crop ? '' : src);
  const [failed, setFailed] = useState(0);
  useEffect(() => {
    let alive = true;
    if (!crop) setUrl(src);
    else void cropMargins(src).then((u) => alive && setUrl(u));
    return () => {
      alive = false;
    };
  }, [src, crop]);
  if (failed > 2)
    return (
      <div className={cx('page-error', className)} data-index={index} style={style}>
        Page {index + 1} failed to load.
        <button className="btn sm glass" onClick={(e) => (e.stopPropagation(), setFailed(0))}>Retry</button>
      </div>
    );
  if (!url) return <div className={cx('page-loading', className)} data-index={index} style={style}><Spinner /></div>;
  return (
    <img
      key={`${url}#${failed}`}
      className={className}
      style={style}
      data-index={index}
      src={failed ? `${url}${url.includes('?') ? '&' : '?'}retry=${failed}` : url}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      fetchPriority={eager ? 'high' : 'auto'}
      draggable={false}
      alt={`Page ${index + 1}`}
      onLoad={(e) => onRatio(e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight))}
      onError={() => setFailed((f) => f + 1)}
    />
  );
}

/** The saved page in a copy of the chapter that may have another number of pages (another source, a credits page). */
const spotIn = (pos: ReadPos | undefined, count: number) => {
  if (!pos) return 0;
  const p = pos.total > 0 && pos.total !== count ? Math.round((pos.page / Math.max(1, pos.total - 1)) * (count - 1)) : pos.page;
  return p < count - 1 ? Math.max(0, p) : 0;
};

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
  const hasPrev = online ? props.index > 0 : queueIdx > 0;
  const hasNext = online ? props.index < props.chapters.length - 1 : queueIdx >= 0 && queueIdx < props.queue.length - 1;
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
  useEffect(() => askDevices(mediaId), [mediaId]);
  // Leaving or hiding the app: what was read is written to disk at once.
  useEffect(() => {
    const now = () => persistNow('readPos', 'readLocal', 'history');
    const onVis = () => document.visibilityState === 'hidden' && now();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', now);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', now);
      now();
    };
  }, []);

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
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const [zoom, setZoom] = useState(lastZoom);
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
  const [autoMode, setAutoMode] = useState<ReaderMode | null>(null);
  const seriesMode = useAppState((st) => st.readerSeries?.[mediaId]?.mode);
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
  // Reading mode: the series' own choice, else what long-strip detection picked, else the default.
  const mode: ReaderMode = seriesMode ?? autoMode ?? s.readerMode;
  const paged = mode !== 'webtoon';
  const rtl = mode === 'rtl';
  const vertical = mode === 'vertical';
  const modeInfo = READER_MODES.find((m) => m.value === mode) ?? READER_MODES[0];

  // Load page list
  useEffect(() => {
    let alive = true;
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
      const list = await sourcePages((props as Extract<ReaderProps, { kind: 'online' }>).extId, ch!.id);
      if (!list?.length) throw new Error('This chapter has no pages.');
      return Promise.all(list.map((p) => playableUrl(p.url, p.headers)));
    })()
      .then((urls) => {
        if (!alive) return;
        setPages(urls);
        const pos = getState().readPos[posKey];
        setPage(spotIn(pos, urls.length));
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ch?.id, task?.id]);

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
  }, [mediaId, number]);

  // Two-page spreads: first page alone (cover), wide pages alone, others in pairs.
  const spreads = useMemo(() => {
    if (!pages) return [] as number[][];
    if (mode !== 'double') return pages.map((_, i) => [i]);
    const out: number[][] = [];
    let i = 0;
    while (i < pages.length) {
      const wide = (ratios[i] ?? 0.7) > 1;
      if (i === 0 || wide || i === pages.length - 1 || (ratios[i + 1] ?? 0.7) > 1) {
        out.push([i]);
        i++;
      } else {
        out.push([i, i + 1]);
        i += 2;
      }
    }
    return out;
  }, [pages, ratios, mode]);
  const spreadIdx = Math.max(0, spreads.findIndex((sp) => sp.includes(page)));
  const lastIdx = (pages?.length ?? 1) - 1;
  const atEnd = !!pages && (paged ? spreads[spreadIdx]?.includes(lastIdx) : page >= lastIdx);
  // "Counts as read at" (Settings): the share of pages seen before the chapter counts as read.
  const seenPage = paged ? Math.max(page, ...(spreads[spreadIdx] ?? [page])) : page;
  const readEnough = !!pages && (atEnd || (seenPage + 1) / pages.length >= Math.min(1, Math.max(0.5, s.readThreshold ?? 1)));

  // Save position + mark read at the end
  useEffect(() => {
    if (!pages || isIncognito()) return;
    const prev = getState().readPos[posKey];
    if (prev && prev.page === page && prev.total === pages.length && readMine.current === prev.at) {
      // Same page as this reader's last save: nothing new.
    } else {
      // Follows on from this reader's own last save or the copy it opened with (see progressMerge).
      const own = !!prev && (readMine.current === prev.at || prev.at <= readBase.current);
      const base = prev ? (own ? prev.at : readBase.current) : 0;
      const at = Date.now();
      readMine.current = at;
      setState('readPos', { ...getState().readPos, [posKey]: { page, total: pages.length, at, ...(base ? { b: base } : {}) } });
    }
    if (readEnough && !markedRead.current) {
      markedRead.current = true;
      const st = getState();
      setState('readLocal', { ...st.readLocal, [mediaId]: Math.max(st.readLocal[mediaId] ?? 0, Math.floor(number)) });
      if (st.settings.readerSync && st.auth && mediaId > 0) {
        syncProgress(mediaId, number, total)
          .then((r) => r && toast(`AniList updated: chapter ${Math.floor(number)}${r.status === 'COMPLETED' ? ' (completed!)' : ''}${r.pending ? ' (will sync when online)' : ''}`, 'success'))
          .catch((e) => toast(`AniList sync failed: ${e.message}`, 'error'));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pages, readEnough]);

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
        setPage(to);
      };
      // Not a page turned here yet: just go there.
      if (pageRef.current === startPage) (jump(), toast(`Carrying on at page ${to + 1}, from your other device`));
      else toast(`Read up to page ${to + 1} on another device`, 'info', { label: `Go to page ${to + 1}`, run: jump }, 12_000);
    });
    return () => void off();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, posKey]);

  // Prefetch upcoming pages
  useEffect(() => {
    if (!pages) return;
    for (let i = page + 1; i <= Math.min(lastIdx, page + s.readerPrefetch); i++) {
      if (s.readerCrop) void cropMargins(pages[i]);
      else {
        const im = new Image();
        im.src = pages[i];
      }
    }
  }, [page, pages, s.readerPrefetch, s.readerCrop, lastIdx]);

  // The next chapter, ready before you get there: its page list as soon as this chapter has loaded (one small
  // request), its first pages from halfway through, and a few more near the end. "Next chapter" then opens at once.
  const nextFetched = useRef({ id: '', upTo: 0 });
  useEffect(() => {
    if (props.kind !== 'online' || !pages || !hasNext) return;
    const next = props.chapters[props.index + 1];
    if (!next) return;
    if (nextFetched.current.id !== next.id) nextFetched.current = { id: next.id, upTo: 0 };
    const want = page >= lastIdx - 3 ? 8 : page >= lastIdx / 2 ? 4 : 0;
    const list = sourcePages(props.extId, next.id); // cached: asked once
    if (want <= nextFetched.current.upTo) return void list.catch(() => {});
    const from = nextFetched.current.upTo;
    nextFetched.current.upTo = want;
    list
      .then((all) => Promise.all(all.slice(from, want).map((p) => playableUrl(p.url, p.headers))))
      .then((urls) =>
        urls.forEach((u) => {
          if (s.readerCrop) void cropMargins(u);
          else new Image().src = u;
        }),
      )
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pages, hasNext, lastIdx]);

  // ───── Reading mode (per series) ─────
  const saveSeriesMode = (m: ReaderMode | undefined) => {
    const all = { ...getState().readerSeries };
    if (m) all[mediaId] = { ...all[mediaId], mode: m };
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
    const rs = [0, 1, 2, 3].map((i) => ratios[i]).filter((r): r is number => r != null);
    if (rs.some((r) => r < 0.45)) {
      detected.current = true;
      restored.current = false;
      setAutoMode('webtoon');
      toast('Long-strip pages, so this chapter opens as Webtoon');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ratios, pages, seriesMode, s.readerAutoDetect, s.readerMode]);

  const goChapter = useCallback(
    (delta: number) => {
      const verb = delta > 0 ? 'Moving to' : 'Back to';
      if (props.kind === 'online') {
        const index = props.index + delta;
        const c = props.chapters[index];
        if (c) {
          announce = `${verb} ${chapterLabel(c.number, c.title)}`;
          openReader({ ...props, index });
        }
      } else {
        const next = props.queue[queueIdx + delta];
        if (next) {
          announce = `${verb} ${chapterLabel(next.episode, next.episodeTitle)}`;
          openReader({ ...props, task: next });
        }
      }
    },
    [props, queueIdx],
  );

  const step = useCallback(
    (dir: 1 | -1) => {
      if (!pages) return;
      if (!paged) {
        scroller.current?.scrollBy({ top: dir * scroller.current.clientHeight * 0.85, behavior: 'smooth' });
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
      if (ni < 0) return hasPrev && goChapter(-1);
      if (ni >= spreads.length) return hasNext ? goChapter(1) : toast('Last chapter');
      setPage(spreads[ni][0]);
    },
    [pages, paged, spreadIdx, spreads, hasPrev, hasNext, goChapter],
  );
  const stepRef = useRef(step);
  stepRef.current = step;

  const jumpTo = (i: number) => {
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
      const line = root.getBoundingClientRect().top + root.clientHeight / 3;
      let cur = 0;
      root.querySelectorAll<HTMLElement>('[data-index]').forEach((el) => {
        if (el.getBoundingClientRect().top <= line) cur = Number(el.dataset.index) || 0;
      });
      if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) cur = pages.length - 1;
      if (holding.current >= 0) return; // still settling on the restored page
      setPage(cur);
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
      if (target > 0) {
        holding.current = target;
        const snap = () => root.querySelector(`[data-index="${target}"]`)?.scrollIntoView();
        setTimeout(snap, 60);
        if (typeof ResizeObserver !== 'undefined') {
          ro = new ResizeObserver(() => holding.current === target && snap());
          for (const el of Array.from(root.children)) ro.observe(el);
        }
        hold = window.setTimeout(release, 6000);
        for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const) window.addEventListener(ev, release, { capture: true, passive: true });
      }
    }
    return () => {
      release();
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
    el.scrollTop = 0;
    el.scrollLeft = rtl ? el.scrollWidth : 0;
  }, [spreadIdx, paged, rtl]);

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

  // Webtoon auto-continue: the end of the chapter in view starts a 3 s countdown to the next one.
  useEffect(() => {
    const el = endRef.current;
    if (!el || paged || !hasNext || !s.readerAutoNext) return;
    // Only once you've actually scrolled through (a short chapter whose pages are still loading shouldn't skip ahead).
    const io = new IntersectionObserver(([en]) => setNextIn(en.isIntersecting && (scroller.current?.scrollTop ?? 0) > 300 ? 1 : null), { threshold: 0.6 });
    io.observe(el);
    return () => io.disconnect();
  }, [paged, hasNext, s.readerAutoNext, pages]);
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
      if (tag === 'INPUT' || tag === 'SELECT') return;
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
      if (e.key === 'a') return toggleAuto();
      if (e.key === 'm') return cycleMode();
      if (e.key === 'g') return setOverview((v) => !v);
      const fwd = rtl ? 'ArrowLeft' : 'ArrowRight';
      const back = rtl ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === fwd || e.key === 'PageDown' || (e.key === ' ' && paged) || (paged && e.key === 'ArrowDown')) {
        e.preventDefault();
        step(1);
      } else if (e.key === back || e.key === 'PageUp' || (paged && e.key === 'ArrowUp')) {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'Escape') {
        if (overview) setOverview(false);
        else if (modeMenu) setModeMenu(false);
        else if (menu) setMenu(false);
        else close();
      }
      else if (e.key === 'f') toggleFs();
      else if (e.key === 'n' && hasNext) goChapter(1);
      else if (e.key === 'p' && hasPrev) goChapter(-1);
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
    if (auto) setAuto(false);
    const zones = s.readerTapZones ?? 'normal';
    const pos = tapPos(e);
    // Middle: show / hide the controls. Right side: next page. Left side: back. Same in every layout
    // (in Webtoon it scrolls a screen down, or back up a little).
    if (zones === 'off' || (pos > 0.35 && pos < 0.65)) return setUi((v) => !v);
    let forward = pos >= 0.65;
    if (zones === 'reversed') forward = !forward;
    setUi(false);
    if (paged) step(forward ? 1 : -1);
    else scroller.current?.scrollBy({ top: (forward ? 0.85 : -0.6) * scroller.current.clientHeight, behavior: 'smooth' });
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

  const onRatio = (i: number) => (r: number) => setRatios((prev) => (prev[i] === r ? prev : { ...prev, [i]: r }));
  const filter = `contrast(${s.readerContrast}) ${s.readerNight ? `sepia(${s.readerNight * 0.55}) brightness(${1 - s.readerNight * 0.2})` : ''}`;

  const chapters = online ? props.chapters : null;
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
              <PageImg key={pages[i]} src={pages[i]} index={i} crop={s.readerCrop} onRatio={onRatio(i)} className="rpage" style={pageSizes[k]} eager />
            ))}
          </div>
          {/* keep neighbours decoded for instant turns */}
          <div className="preload" aria-hidden>
            {[spreadIdx + 1, spreadIdx - 1].flatMap((si) => spreads[si] ?? []).map((i) => (
              <PageImg key={pages[i]} src={pages[i]} index={i} crop={s.readerCrop} onRatio={onRatio(i)} eager />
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
          {pages.map((src, i) => (
            <PageImg key={src} src={src} index={i} crop={s.readerCrop} onRatio={onRatio(i)} className="rpage" eager={Math.abs(i - page) <= 2} />
          ))}
          <div className="chapter-end" ref={endRef}>
            <b>End of chapter {number}</b>
            {hasNext ? (
              <>
                <button className="btn primary" onClick={(e) => (e.stopPropagation(), (carryAuto = auto || autoReachedEnd.current), goChapter(1))}>
                  {nextIn != null ? `Moving to ${chapterLabel(props.kind === 'online' ? props.chapters[props.index + 1].number : props.queue[queueIdx + 1].episode)}…` : 'Next chapter'}
                </button>
                {nextIn != null && (
                  <button className="btn sm ghost" onClick={(e) => (e.stopPropagation(), setNextIn(null))}>
                    Stay here
                  </button>
                )}
              </>
            ) : (
              <span className="muted">You're all caught up.</span>
            )}
          </div>
        </div>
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
            <select
              className="ch-select"
              value={(props as Extract<ReaderProps, { kind: 'online' }>).index}
              onChange={(e) => openReader({ ...(props as Extract<ReaderProps, { kind: 'online' }>), index: Number(e.target.value) })}
              title="Go to chapter"
            >
              {chapters.map((c, i) => (
                <option key={c.id} value={i}>
                  Chapter {c.number}
                  {c.title && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(c.title.trim()) ? ` · ${c.title}` : ''}
                </option>
              ))}
            </select>
          ) : (
            <span>
              Chapter {number}
              {chTitle ? ` · ${chTitle}` : ''}
              {task ? ' · Offline' : ''}
            </span>
          )}
        </div>
        <div className="spacer" />
        <button className="icon-btn" onClick={toggleFs} title="Fullscreen (F)">
          <IFull size={20} />
        </button>
        <button className={cx('icon-btn', menu && 'active')} onClick={() => setMenu(!menu)} title="Reader settings">
          <ISettings size={20} />
        </button>
      </div>

      {menu && (
        <div className="reader-menu glass strong" onClick={(e) => e.stopPropagation()}>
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
              <label className="field">
                <span>Auto-scroll speed: {s.readerAutoSpeed ?? 120} px/s</span>
                <input type="range" min={20} max={600} step={10} value={s.readerAutoSpeed ?? 120} onChange={(e) => updateSettings({ readerAutoSpeed: Number(e.target.value) })} />
              </label>
            </>
          )}
          <label className="field">
            <span>Contrast: {Math.round(s.readerContrast * 100)}%</span>
            <input type="range" min={1} max={1.6} step={0.05} value={s.readerContrast} onChange={(e) => updateSettings({ readerContrast: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Night tint: {Math.round(s.readerNight * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={s.readerNight} onChange={(e) => updateSettings({ readerNight: Number(e.target.value) })} />
          </label>
          <div className="field row">
            <span>Crop white margins</span>
            <Toggle checked={s.readerCrop} onChange={(v) => updateSettings({ readerCrop: v })} />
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
          {paged && (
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
          )}
          <div className="field row">
            <span>Page number while reading</span>
            <Toggle checked={s.readerPageNum ?? true} onChange={(v) => updateSettings({ readerPageNum: v })} />
          </div>
          {!paged && (
            <div className="field row">
              <span>Go on to the next chapter by itself</span>
              <Toggle checked={!!s.readerAutoNext} onChange={(v) => updateSettings({ readerAutoNext: v })} />
            </div>
          )}
          <label className="field">
            <span>Pages to preload: {s.readerPrefetch}</span>
            <input type="range" min={1} max={8} value={s.readerPrefetch} onChange={(e) => updateSettings({ readerPrefetch: Number(e.target.value) })} />
          </label>
          <div className="reader-keys small muted">
            <b>Keys</b> {vertical ? '↑ ↓' : '← →'} turn page · M reading mode · G all pages · + − 0 zoom · Ctrl + wheel zoom at cursor · double-click zoom · drag to pan
            {paged ? ' · swipe to turn (touch)' : ' · A auto-scroll'} · N / P chapter · F fullscreen
          </div>
        </div>
      )}

      {pages && (
        <div className="reader-bottom glass strong" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" disabled={!hasPrev} onClick={() => goChapter(-1)} title="Previous chapter (P)">
            <IChevronL size={20} />
          </button>
          <span className="small page-count">{page + 1}</span>
          <input
            className={cx('page-slider', rtl && 'rtl')}
            type="range"
            min={0}
            max={lastIdx}
            value={page}
            onChange={(e) => {
              const i = Number(e.target.value);
              setPage(i);
              if (!paged) scroller.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView();
            }}
            aria-label="Page"
          />
          <span className="small page-count">{pages.length}</span>
          <button className="icon-btn" disabled={!hasNext} onClick={() => goChapter(1)} title="Next chapter (N)">
            <IChevronR size={20} />
          </button>
          <span className="bar-sep" />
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
              <button key={src} className={cx('ov-page', (paged ? spreads[spreadIdx]?.includes(i) : i === page) && 'on')} onClick={() => jumpTo(i)}>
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
