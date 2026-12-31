import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cleanDescription, formatLabel, isManga, titleOf, unitCount, type Media } from '../lib/anilist';
import { quiet, slowLine } from '../lib/images';
import { addToLibrary, alKey } from '../lib/library';
import { toast } from '../lib/toast';
import { cap, cx } from '../lib/util';
import { carryOn, navigate, usePlayer, useReader } from '../nav';
import { useAppState } from '../state';
import { Banner, Cover, SourceImg } from './Cover';
import { IBook, ICheck, IPlay, IPlus, IStar } from './icons';

const SHOW_MS = 9000;
const phone = window.matchMedia('(max-width: 600px)');
const usePhone = () =>
  useSyncExternalStore(
    (l) => (phone.addEventListener('change', l), () => phone.removeEventListener('change', l)),
    () => phone.matches,
  );

/**
 * What's trending, one title at a time. On a wide window the banner art with the cover next to it; on a phone the cover
 * itself fills the card (a banner is five times as wide as it's high: only a blurry strip of it would fit there). Titles
 * without a banner, more than half of all manga, look the same as the others.
 */
export function Spotlight({ items }: { items: Media[] }) {
  const small = usePhone();
  const [at, setAt] = useState(0);
  const i = at % items.length;
  const [paused, setPaused] = useState(false);
  /** The player or the reader is open: nobody sees this, and its pictures would take the line away from them. */
  const watching = usePlayer();
  const reading = useReader();
  const behind = !!watching || !!reading;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => {
    if (paused || still || behind || items.length < 2) return;
    const t = setTimeout(() => setAt((x) => x + 1), SHOW_MS);
    return () => clearTimeout(t);
  }, [at, paused, still, behind, items.length]);

  // Only the art on screen and the next one are loaded, after the covers when the line is slow.
  const [reach, setReach] = useState(0);
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => void quiet().then(() => alive && !slowLine() && setReach((r) => Math.max(r, i + 1))), 3000);
    setReach((r) => Math.max(r, i));
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [i]);

  const go = (d: number) => setAt((x) => (x + d + items.length) % items.length);
  const from = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);

  const m = items[i];
  const manga = isManga(m);
  const saved = useAppState((s) => !!s.localLibrary[alKey(m.id)]) || !!m.mediaListEntry;
  const open = () => navigate({ name: 'anime', id: m.id });
  const save = () => {
    if (saved) return open();
    addToLibrary({ key: alKey(m.id), kind: manga ? 'manga' : 'anime', title: titleOf(m), cover: m.coverImage.large ?? undefined, mediaId: m.id, status: m.status ?? undefined, nsfw: m.isAdult });
    toast('Added to library', 'success');
  };
  const n = unitCount(m);

  return (
    <section
      className={cx('spot', small && 'tall')}
      aria-roledescription="carousel"
      aria-label="Trending"
      style={{ ['--accent' as any]: m.coverImage.color ?? undefined }}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setPaused(true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && setPaused(false)}
      onTouchStart={(e) => {
        from.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
        swiped.current = false;
      }}
      onTouchEnd={(e) => {
        const f = from.current;
        from.current = null;
        if (!f) return;
        const dx = e.changedTouches[0].clientX - f.x;
        if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(e.changedTouches[0].clientY - f.y) * 1.2) return;
        swiped.current = true;
        go(dx < 0 ? 1 : -1);
      }}
    >
      {items.map((it, j) => (
        <div key={it.id} className={cx('spot-art', j === i && 'on')} aria-hidden>
          {j > reach ? null : small ? (
            <SourceImg className="spot-cover" src={it.coverImage.extraLarge ?? it.coverImage.large} wide={400} none={null} />
          ) : (
            <Banner src={it.bannerImage} cover={it.coverImage.large ?? it.coverImage.extraLarge} />
          )}
        </div>
      ))}
      <div className="spot-shade" onClick={() => !swiped.current && open()} />
      <div className="spot-body" key={m.id}>
        <div className="spot-kicker">#{i + 1} trending {manga ? 'manga' : 'anime'}</div>
        <h1 onClick={open}>{titleOf(m)}</h1>
        <div className="hero-meta">
          {m.averageScore ? (
            <span className="score-text">
              <IStar size={13} /> {m.averageScore}%
            </span>
          ) : null}
          <span>{formatLabel(m.format)}</span>
          {n ? <span>{n} {manga ? 'chapter' : 'episode'}{n === 1 ? '' : 's'}</span> : null}
          {m.season ? <span>{cap(m.season)} {m.seasonYear}</span> : <span>{cap(m.status)}</span>}
          {small ? null : <span>{m.genres.slice(0, 3).join(' · ')}</span>}
        </div>
        {!small && <p>{cleanDescription(m.description)}</p>}
        <div className="spot-acts">
          <button className="btn primary" onClick={() => (m.status === 'NOT_YET_RELEASED' ? open() : carryOn(m.id))}>
            {manga ? <IBook size={16} /> : <IPlay size={16} />} {m.status === 'NOT_YET_RELEASED' ? 'See more' : manga ? 'Read now' : 'Watch now'}
          </button>
          <button className="btn glass" onClick={save}>
            {saved ? <ICheck size={16} /> : <IPlus size={16} />} {saved ? 'In library' : small ? 'Library' : 'Add to library'}
          </button>
        </div>
      </div>
      {!small && (
        <button className="spot-poster" onClick={open} aria-label={`Open ${titleOf(m)}`} key={`p${m.id}`}>
          <Cover media={m} wide={220} />
        </button>
      )}
      <div className="spot-dots">
        {items.map((it, j) => (
          <button key={it.id} className={cx(j === i && 'on', j === i && !paused && !still && 'run')} onClick={() => setAt(j)} aria-label={`Show ${titleOf(it)}`} aria-current={j === i} />
        ))}
      </div>
    </section>
  );
}
