// Manga / comic reader: vertical webtoon scroll, single pages (LTR / RTL) and two-page spreads.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { closeReader, openReader, type ReaderProps } from '../nav';
import { playableUrl, sourcePages } from '../lib/extensions';
import { syncProgress } from '../lib/anilist';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { addHistory, getState, setState, updateSettings, useAppState, type ReaderMode } from '../state';
import { Segmented, Spinner, Toggle } from '../components/ui';
import { IBack, IChevronL, IChevronR, IFull, ISettings } from '../components/icons';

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
}: {
  src: string;
  crop: boolean;
  onRatio: (r: number) => void;
  className?: string;
  eager?: boolean;
  index: number;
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
      <div className={cx('page-error', className)} data-index={index}>
        Page {index + 1} failed to load.
        <button className="btn sm glass" onClick={() => setFailed(0)}>Retry</button>
      </div>
    );
  if (!url) return <div className={cx('page-loading', className)} data-index={index}><Spinner /></div>;
  return (
    <img
      key={`${url}#${failed}`}
      className={className}
      data-index={index}
      src={failed ? `${url}${url.includes('?') ? '&' : '?'}retry=${failed}` : url}
      loading={eager ? 'eager' : 'lazy'}
      draggable={false}
      alt={`Page ${index + 1}`}
      onLoad={(e) => onRatio(e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight))}
      onError={() => setFailed((f) => f + 1)}
    />
  );
}

export function Reader(props: ReaderProps) {
  const s = useAppState((st) => st.settings);
  const online = props.kind === 'online';
  const ch = online ? props.chapters[props.index] : null;
  const task = online ? null : props.task;
  const mediaId = online ? props.mediaId : props.task.mediaId;
  const title = online ? props.title : props.task.title;
  const cover = online ? props.cover : props.task.cover;
  const total = online ? props.totalChapters : props.task.totalEpisodes;
  const number = online ? ch!.number : props.task.episode;
  const rawTitle = online ? ch!.title : props.task.episodeTitle;
  const chTitle = rawTitle && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(rawTitle.trim()) ? rawTitle : undefined;
  const queueIdx = online ? -1 : props.queue.findIndex((t) => t.id === props.task.id);
  const hasPrev = online ? props.index > 0 : queueIdx > 0;
  const hasNext = online ? props.index < props.chapters.length - 1 : queueIdx >= 0 && queueIdx < props.queue.length - 1;
  const posKey = `${mediaId}:c${number}`;

  const [pages, setPages] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [ui, setUi] = useState(true);
  const [menu, setMenu] = useState(false);
  const [fitWidth, setFitWidth] = useState(false);
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const scroller = useRef<HTMLDivElement>(null);
  const markedRead = useRef(false);
  const restored = useRef(false);
  const mode: ReaderMode = s.readerMode;
  const paged = mode !== 'webtoon';
  const rtl = mode === 'rtl';

  // Load page list
  useEffect(() => {
    let alive = true;
    setPages(null);
    setError('');
    markedRead.current = false;
    restored.current = false;
    (async () => {
      if (task) return (task.pages ?? []).map((f) => `${window.lumina.dlBase}${task.id}/${f}`);
      const list = await sourcePages((props as Extract<ReaderProps, { kind: 'online' }>).extId, ch!.id);
      if (!list?.length) throw new Error('This chapter has no pages.');
      return Promise.all(list.map((p) => playableUrl(p.url, p.headers)));
    })()
      .then((urls) => {
        if (!alive) return;
        setPages(urls);
        const pos = getState().readPos[posKey];
        setPage(pos && pos.page < urls.length - 1 ? pos.page : 0);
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

  // Save position + mark read at the end
  useEffect(() => {
    if (!pages) return;
    setState('readPos', { ...getState().readPos, [posKey]: { page, total: pages.length, at: Date.now() } });
    if (atEnd && !markedRead.current) {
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
  }, [page, pages, atEnd]);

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

  const goChapter = useCallback(
    (delta: number) => {
      if (props.kind === 'online') {
        const index = props.index + delta;
        if (index >= 0 && index < props.chapters.length) openReader({ ...props, index });
      } else {
        const next = props.queue[queueIdx + delta];
        if (next) openReader({ ...props, task: next });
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
      const ni = spreadIdx + dir;
      if (ni < 0) return hasPrev && goChapter(-1);
      if (ni >= spreads.length) return hasNext ? goChapter(1) : toast('Last chapter');
      setPage(spreads[ni][0]);
    },
    [pages, paged, spreadIdx, spreads, hasPrev, hasNext, goChapter],
  );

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
      setPage(cur);
    };
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(update);
    };
    root.addEventListener('scroll', onScroll, { passive: true });
    if (!restored.current) {
      restored.current = true;
      const target = page;
      if (target > 0) setTimeout(() => root.querySelector(`[data-index="${target}"]`)?.scrollIntoView(), 60);
    }
    return () => {
      root.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paged, pages]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      const fwd = rtl ? 'ArrowLeft' : 'ArrowRight';
      const back = rtl ? 'ArrowRight' : 'ArrowLeft';
      if (e.key === fwd || e.key === 'PageDown' || (e.key === ' ' && paged) || (paged && e.key === 'ArrowDown')) {
        e.preventDefault();
        step(1);
      } else if (e.key === back || e.key === 'PageUp' || (paged && e.key === 'ArrowUp')) {
        e.preventDefault();
        step(-1);
      } else if (e.key === 'Escape') close();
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
    if (menu) return setMenu(false);
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (!paged || (x > 0.33 && x < 0.67)) return setUi((v) => !v);
    const forward = x >= 0.67 ? !rtl : rtl;
    step(forward ? 1 : -1);
  };

  const onRatio = (i: number) => (r: number) => setRatios((prev) => (prev[i] === r ? prev : { ...prev, [i]: r }));
  const filter = `contrast(${s.readerContrast}) ${s.readerNight ? `sepia(${s.readerNight * 0.55}) brightness(${1 - s.readerNight * 0.2})` : ''}`;

  return (
    <div className={cx('reader', `mode-${mode}`, !ui && 'hide-ui', fitWidth && 'fit-width')} style={{ ['--page-gap' as any]: `${s.readerGap}px`, ['--page-filter' as any]: filter }}>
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
        <div className="reader-stage" onClick={onTap} onDoubleClick={() => setFitWidth((v) => !v)}>
          <div className={cx('spread', rtl && 'rtl', spreads[spreadIdx]?.length === 2 && 'two')}>
            {(spreads[spreadIdx] ?? []).map((i) => (
              <PageImg key={pages[i]} src={pages[i]} index={i} crop={s.readerCrop} onRatio={onRatio(i)} className="rpage" eager />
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
        <div className="reader-scroll" ref={scroller} onClick={onTap}>
          {pages.map((src, i) => (
            <PageImg key={src} src={src} index={i} crop={s.readerCrop} onRatio={onRatio(i)} className="rpage" eager={Math.abs(i - page) <= 2} />
          ))}
          <div className="chapter-end">
            <b>End of chapter {number}</b>
            {hasNext ? (
              <button className="btn primary" onClick={(e) => (e.stopPropagation(), goChapter(1))}>
                Next chapter
              </button>
            ) : (
              <span className="muted">You're all caught up.</span>
            )}
          </div>
        </div>
      )}
      {s.readerNight > 0 && <div className="night-tint" style={{ opacity: s.readerNight * 0.35 }} />}

      <div className="reader-top glass strong">
        <button className="icon-btn" onClick={close} aria-label="Close reader">
          <IBack size={20} />
        </button>
        <div className="player-title">
          <b>{title}</b>
          <span>
            Chapter {number}
            {chTitle ? ` · ${chTitle}` : ''}
            {task ? ' · Offline' : ''}
          </span>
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
            <span>Layout</span>
            <Segmented<ReaderMode>
              size="sm"
              value={mode}
              onChange={(v) => updateSettings({ readerMode: v })}
              options={[
                { value: 'webtoon', label: 'Webtoon' },
                { value: 'ltr', label: 'L → R' },
                { value: 'rtl', label: 'R → L' },
                { value: 'double', label: 'Two pages' },
              ]}
            />
          </div>
          {mode === 'webtoon' && (
            <label className="field">
              <span>Gap between pages: {s.readerGap}px</span>
              <input type="range" min={0} max={40} value={s.readerGap} onChange={(e) => updateSettings({ readerGap: Number(e.target.value) })} />
            </label>
          )}
          <label className="field">
            <span>Contrast: {Math.round(s.readerContrast * 100)}%</span>
            <input type="range" min={1} max={1.6} step={0.05} value={s.readerContrast} onChange={(e) => updateSettings({ readerContrast: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Night tint: {Math.round(s.readerNight * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={s.readerNight} onChange={(e) => updateSettings({ readerNight: Number(e.target.value) })} />
          </label>
          <label className="field">
            <span>Pages to preload: {s.readerPrefetch}</span>
            <input type="range" min={1} max={8} value={s.readerPrefetch} onChange={(e) => updateSettings({ readerPrefetch: Number(e.target.value) })} />
          </label>
          <div className="field row">
            <span>Crop white margins</span>
            <Toggle checked={s.readerCrop} onChange={(v) => updateSettings({ readerCrop: v })} />
          </div>
          {paged && (
            <div className="field row">
              <span>Fit to width (double-click)</span>
              <Toggle checked={fitWidth} onChange={setFitWidth} />
            </div>
          )}
        </div>
      )}

      {pages && (
        <div className="reader-bottom glass strong" onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn" disabled={!hasPrev} onClick={() => goChapter(-1)} title="Previous chapter (P)">
            <IChevronL size={20} />
          </button>
          <span className="small">{page + 1}</span>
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
          <span className="small">{pages.length}</span>
          <button className="icon-btn" disabled={!hasNext} onClick={() => goChapter(1)} title="Next chapter (N)">
            <IChevronR size={20} />
          </button>
        </div>
      )}
    </div>
  );
}
