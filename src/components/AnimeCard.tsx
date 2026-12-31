import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanDescription, formatLabel, fullMedia, isManga, statusLabel, titleOf, unitCount, type Media } from '../lib/anilist';
import { aboutToOpen } from '../lib/ahead';
import { roomy, warm } from '../lib/images';
import { navigate } from '../nav';
import { getState, useAppState } from '../state';
import { cap, timeUntil } from '../lib/util';
import { IMore, IStar } from './icons';
import { alKey } from '../lib/library';
import { TitleMenu } from './TitleMenu';
import { Banner, Cover, SourceImg } from './Cover';
import { useTrailers } from '../lib/trailers';
import type { ExtSearchItem } from '../types';

const HOVER_DELAY = 260;
/** The trailer starts loading (hidden) as soon as the preview opens and fades in once YouTube is playing. */
const TRAILER_REVEAL = 450;
/** A clean embed: no controls, captions, annotations, related videos or keyboard; plays muted in a loop. */
const trailerSrc = (id: string, opts: { muted?: boolean; controls?: boolean; start?: number } = {}) =>
  `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&mute=${opts.muted ? 1 : 0}&controls=${opts.controls ? 1 : 0}&modestbranding=1&playsinline=1&rel=0&iv_load_policy=3&cc_load_policy=0&disablekb=${opts.controls ? 0 : 1}&fs=${opts.controls ? 1 : 0}&loop=1&playlist=${id}${opts.start ? `&start=${opts.start}` : ''}`;

// Warm up the connections to YouTube once, so the first trailer doesn't wait for DNS + TLS.
let ytWarm = false;
function warmYouTube() {
  if (ytWarm) return;
  ytWarm = true;
  for (const href of ['https://www.youtube-nocookie.com', 'https://www.youtube.com', 'https://i.ytimg.com', 'https://www.google.com', 'https://jnn-pa.googleapis.com']) {
    const l = document.createElement('link');
    l.rel = 'preconnect';
    l.href = href;
    l.crossOrigin = '';
    document.head.appendChild(l);
  }
}

const trailersOn = () => getState().settings.trailerPreviews;

/** Phones show cards about 165 px wide (see coverSteps for the size that gets loaded). */
const SMALL_SCREEN = typeof window !== 'undefined' && Math.min(window.screen?.width ?? 9999, window.innerWidth) < 600;

export function AnimeCard({ media, progress, badge, typeTag }: { media: Media; progress?: number; badge?: string; typeTag?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [touchPreview, setTouchPreview] = useState(false);
  const [menu, setMenu] = useState(false);
  const openMenu = () => (leave(), setTouchPreview(false), setMenu(true));
  const timer = useRef<number | undefined>(undefined);
  const soon = useRef<number | undefined>(undefined);
  const pressTimer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  useAppState((s) => s.settings.titleLang); // re-render on title language change
  const blur = useAppState((s) => s.settings.blurAdult) && media.isAdult;

  const enter = () => {
    if (trailersOn()) warmYouTube();
    clearTimeout(soon.current);
    soon.current = window.setTimeout(() => (aboutToOpen(media), roomy() && void warm(media.bannerImage, true)), 80);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (ref.current) setRect(ref.current.getBoundingClientRect());
    }, HOVER_DELAY);
  };
  const leave = () => {
    clearTimeout(soon.current);
    clearTimeout(timer.current);
    setRect(null);
  };
  useEffect(() => () => (clearTimeout(soon.current), clearTimeout(timer.current), clearTimeout(pressTimer.current)), []);

  // Touch: long-press shows the preview, a normal tap opens the anime.
  const pressStart = (e: React.PointerEvent) => {
    // A finger or button went down on it: its banner is on the way before the page is.
    void warm(media.bannerImage, true);
    if (e.pointerType === 'mouse') return void aboutToOpen(media);
    longPressed.current = false;
    clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      navigator.vibrate?.(12);
      setTouchPreview(true);
    }, 450);
  };
  const pressEnd = () => clearTimeout(pressTimer.current);

  const total = unitCount(media);
  const unit = isManga(media) ? 'ch' : total === 1 ? 'ep' : 'eps';
  const accent = media.coverImage.color ?? '#8b7bff';

  return (
    <div
      ref={ref}
      className="card"
      style={{ ['--accent' as any]: accent }}
      onPointerEnter={(e) => e.pointerType === 'mouse' && enter()}
      onPointerLeave={(e) => e.pointerType === 'mouse' && leave()}
      onPointerDown={pressStart}
      onPointerUp={pressEnd}
      onPointerCancel={pressEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        // A long press sends this too: that one shows the preview, with the same menu in it.
        if ((e.nativeEvent as PointerEvent).pointerType !== 'touch' && !longPressed.current) openMenu();
      }}
      onClick={() => {
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        leave();
        navigate({ name: 'anime', id: media.id });
      }}
    >
      <div className={blur ? 'card-img blur-adult' : 'card-img'}>
        <Cover media={media} wide={SMALL_SCREEN ? 165 : 205} />
        <div className="card-shine" />
        <button
          className="card-more"
          aria-label={`More for ${titleOf(media)}`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => (e.stopPropagation(), openMenu())}
        >
          <IMore size={16} />
        </button>
        {media.averageScore ? (
          <span className="chip score">
            <IStar size={12} /> {media.averageScore}%
          </span>
        ) : null}
        {media.isAdult && <span className="chip adult">18+</span>}
        {badge && <span className="chip badge">{badge}</span>}
        {typeTag && <span className={isManga(media) ? 'chip type manga' : 'chip type'}>{isManga(media) ? formatLabel(media.format) || 'Manga' : 'Anime'}</span>}
        {progress !== undefined && (
          <div className="card-progress">
            <span style={{ width: `${total ? Math.min(100, (progress / total) * 100) : 0}%` }} />
          </div>
        )}
      </div>
      <div className="card-title">{titleOf(media)}</div>
      <div className="card-sub">
        {[formatLabel(media.format), media.seasonYear, progress !== undefined ? `${progress}/${total ?? '?'}` : total ? `${total} ${unit}` : null]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {rect && createPortal(<HoverPreview media={media} rect={rect} />, document.body)}
      {touchPreview &&
        createPortal(
          <div className="preview-sheet" onClick={(e) => (e.stopPropagation(), setTouchPreview(false))}>
            <HoverPreview media={media} rect={null} onOpen={() => (setTouchPreview(false), navigate({ name: 'anime', id: media.id }))} onMenu={openMenu} />
          </div>,
          document.body,
        )}
      {menu &&
        createPortal(
          <div onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
            <TitleMenu
              t={{ key: alKey(media.id), kind: isManga(media) ? 'manga' : 'anime', mediaId: media.id, title: titleOf(media), cover: media.coverImage.large ?? undefined, status: media.status ?? undefined, nsfw: media.isAdult, total, listed: !!media.mediaListEntry }}
              onClose={() => setMenu(false)}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}

function HoverPreview({ media: card, rect, onOpen, onMenu }: { media: Media; rect: DOMRect | null; onOpen?: () => void; onMenu?: () => void }) {
  // Lists only carry what a card shows; the rest is fetched when the preview opens.
  const [full, setFull] = useState<Media | null>(null);
  useEffect(() => {
    let alive = true;
    setFull(null);
    fullMedia(card).then((m) => alive && setFull(m), () => alive && setFull({ ...card, description: null }));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [card.id]);
  const media = full ?? card;
  const trailersOn = useAppState((s) => s.settings.trailerPreviews);
  const [showTrailer, setShowTrailer] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const yt = useTrailers(full, trailersOn, false)[0]?.id ?? null;

  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => setShowTrailer(true), TRAILER_REVEAL);
    return () => clearTimeout(t);
  }, [loaded, yt]);
  useEffect(() => (setLoaded(false), setShowTrailer(false)), [yt]);

  const W = 360;
  const margin = 14;
  let pos: React.CSSProperties = {};
  if (rect) {
    const rightSpace = window.innerWidth - rect.right;
    const left = rightSpace > W + margin * 2 ? rect.right + margin : Math.max(margin, rect.left - W - margin);
    const top = Math.min(Math.max(56, rect.top - 20), window.innerHeight - 470);
    pos = { left, top, width: W };
  }
  const desc = cleanDescription(media.description);
  const entry = media.mediaListEntry;

  return (
    <div
      className={rect ? 'hover-preview glass strong' : 'hover-preview touch glass strong'}
      style={{ ...pos, ['--accent' as any]: media.coverImage.color ?? '#8b7bff' }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="hp-media">
        <Banner src={media.bannerImage} cover={media.coverImage.large ?? media.coverImage.extraLarge} />
        {trailersOn && yt && (
          <iframe
            key={yt}
            title="Trailer"
            className={showTrailer ? 'on' : ''}
            src={trailerSrc(yt, { muted: true, start: 4 })}
            allow="autoplay; encrypted-media"
            referrerPolicy="strict-origin-when-cross-origin"
            tabIndex={-1}
            onLoad={() => setLoaded(true)}
          />
        )}
        <div className="hp-fade" />
        {yt && trailersOn && !showTrailer && <span className="hp-trailer-bar" aria-hidden />}
      </div>
      <div className="hp-body">
        <h4>{titleOf(media)}</h4>
        <div className="hp-meta">
          {media.averageScore ? (
            <span className="score-text">
              <IStar size={12} /> {media.averageScore}%
            </span>
          ) : null}
          <span>{formatLabel(media.format)}</span>
          {unitCount(media) ? <span>{unitCount(media)} {isManga(media) ? 'ch' : 'ep'}{!isManga(media) && unitCount(media) !== 1 ? 's' : ''}</span> : null}
          {media.season && <span>{cap(media.season)} {media.seasonYear}</span>}
          {media.isAdult && <span className="chip adult inline">18+</span>}
        </div>
        {media.nextAiringEpisode && (
          <div className="hp-airing">
            Ep {media.nextAiringEpisode.episode} airs in {timeUntil(media.nextAiringEpisode.airingAt)}
          </div>
        )}
        {entry && (
          <div className="hp-entry">
            {statusLabel(entry.status, isManga(media) ? 'manga' : 'anime')} · {entry.progress}/{unitCount(media) ?? '?'}
          </div>
        )}
        <p className="hp-desc">{desc || (full ? 'No description available.' : ' ')}</p>
        <div className="hp-genres">
          {media.genres.slice(0, 4).map((g) => (
            <span key={g} className="pill">
              {g}
            </span>
          ))}
        </div>
        {media.studios?.nodes?.[0] && <div className="hp-studio">{media.studios.nodes[0].name}</div>}
        {onOpen && (
          <div className="hp-acts">
            <button className="btn primary" onClick={onOpen}>
              Open
            </button>
            <button className="btn glass" onClick={onMenu}>
              <IMore size={16} /> More
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** A title from a source (Browse → source catalog). */
export function SourceCard({ item, extId, subtitle }: { item: ExtSearchItem; extId: string; subtitle?: string }) {
  const blur = useAppState((s) => s.settings.blurAdult) && !!item.nsfw;
  return (
    <div
      className="card"
      onClick={() => navigate({ name: 'sourceItem', extId, itemId: item.id, title: item.title, cover: item.cover })}
    >
      <div className={blur ? 'card-img blur-adult' : 'card-img'}>
        <SourceImg src={item.cover} headers={item.coverHeaders} />
        <div className="card-shine" />
        {item.nsfw && <span className="chip adult">18+</span>}
      </div>
      <div className="card-title">{item.title}</div>
      <div className="card-sub">{[item.year, subtitle].filter(Boolean).join(' · ')}</div>
    </div>
  );
}
