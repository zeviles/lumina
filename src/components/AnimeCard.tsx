import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanDescription, FORMAT_LABEL, STATUS_LABEL, titleOf, type Media } from '../lib/anilist';
import { navigate } from '../nav';
import { useAppState } from '../state';
import { cap, timeUntil } from '../lib/util';
import { IStar } from './icons';

const HOVER_DELAY = 450;
const TRAILER_DELAY = 1100;

export function AnimeCard({ media, progress, badge }: { media: Media; progress?: number; badge?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [touchPreview, setTouchPreview] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pressTimer = useRef<number | undefined>(undefined);
  const longPressed = useRef(false);
  useAppState((s) => s.settings.titleLang); // re-render on title language change

  const enter = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (ref.current) setRect(ref.current.getBoundingClientRect());
    }, HOVER_DELAY);
  };
  const leave = () => {
    clearTimeout(timer.current);
    setRect(null);
  };
  useEffect(() => () => (clearTimeout(timer.current), clearTimeout(pressTimer.current)), []);

  // Touch: long-press shows the preview, a normal tap opens the anime.
  const pressStart = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    longPressed.current = false;
    clearTimeout(pressTimer.current);
    pressTimer.current = window.setTimeout(() => {
      longPressed.current = true;
      navigator.vibrate?.(12);
      setTouchPreview(true);
    }, 450);
  };
  const pressEnd = () => clearTimeout(pressTimer.current);

  const total = media.episodes;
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
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        if (longPressed.current) {
          longPressed.current = false;
          return;
        }
        leave();
        navigate({ name: 'anime', id: media.id });
      }}
    >
      <div className="card-img">
        <img src={media.coverImage.extraLarge ?? media.coverImage.large ?? ''} alt="" loading="lazy" draggable={false} />
        <div className="card-shine" />
        {media.averageScore ? (
          <span className="chip score">
            <IStar size={12} /> {media.averageScore}%
          </span>
        ) : null}
        {media.isAdult && <span className="chip adult">18+</span>}
        {badge && <span className="chip badge">{badge}</span>}
        {progress !== undefined && (
          <div className="card-progress">
            <span style={{ width: `${total ? Math.min(100, (progress / total) * 100) : 0}%` }} />
          </div>
        )}
      </div>
      <div className="card-title">{titleOf(media)}</div>
      <div className="card-sub">
        {[FORMAT_LABEL[media.format ?? ''] ?? media.format, media.seasonYear, progress !== undefined ? `${progress}/${total ?? '?'}` : total ? `${total} eps` : null]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {rect && createPortal(<HoverPreview media={media} rect={rect} />, document.body)}
      {touchPreview &&
        createPortal(
          <div className="preview-sheet" onClick={(e) => (e.stopPropagation(), setTouchPreview(false))}>
            <HoverPreview media={media} rect={null} onOpen={() => (setTouchPreview(false), navigate({ name: 'anime', id: media.id }))} />
          </div>,
          document.body,
        )}
    </div>
  );
}

function HoverPreview({ media, rect, onOpen }: { media: Media; rect: DOMRect | null; onOpen?: () => void }) {
  const trailersOn = useAppState((s) => s.settings.trailerPreviews);
  const [showTrailer, setShowTrailer] = useState(false);
  const yt = media.trailer?.site === 'youtube' ? media.trailer.id : null;

  useEffect(() => {
    if (!trailersOn || !yt) return;
    const t = setTimeout(() => setShowTrailer(true), TRAILER_DELAY);
    return () => clearTimeout(t);
  }, [trailersOn, yt]);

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
        {showTrailer && yt ? (
          <iframe
            title="Trailer"
            src={`https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&mute=1&controls=0&modestbranding=1&playsinline=1&rel=0&loop=1&playlist=${yt}&start=4`}
            allow="autoplay; encrypted-media"
          />
        ) : (
          <img src={media.bannerImage ?? media.coverImage.extraLarge ?? ''} alt="" />
        )}
        <div className="hp-fade" />
        {yt && trailersOn && !showTrailer && <span className="hp-trailer-hint">Trailer loading…</span>}
      </div>
      <div className="hp-body">
        <h4>{titleOf(media)}</h4>
        <div className="hp-meta">
          {media.averageScore ? (
            <span className="score-text">
              <IStar size={12} /> {media.averageScore}%
            </span>
          ) : null}
          <span>{FORMAT_LABEL[media.format ?? ''] ?? media.format}</span>
          {media.episodes ? <span>{media.episodes} eps</span> : null}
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
            {STATUS_LABEL[entry.status]} · {entry.progress}/{media.episodes ?? '?'}
          </div>
        )}
        <p className="hp-desc">{desc || 'No description available.'}</p>
        <div className="hp-genres">
          {media.genres.slice(0, 4).map((g) => (
            <span key={g} className="pill">
              {g}
            </span>
          ))}
        </div>
        {media.studios?.nodes?.[0] && <div className="hp-studio">{media.studios.nodes[0].name}</div>}
        {onOpen && (
          <button className="btn primary" onClick={onOpen}>
            Open
          </button>
        )}
      </div>
    </div>
  );
}
