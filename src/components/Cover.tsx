import { useEffect, useMemo, useRef, useState, type ImgHTMLAttributes, type ReactNode } from 'react';
import type { Media } from '../lib/anilist';
import { coverSteps, coverUrl, firstLoad, sharpen, tinyCover, wasShown, whenNear } from '../lib/images';
import { useCover } from '../lib/mangaCovers';
import { headerKey } from '../lib/extensions';

type Img = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'loading'>;

/** One pixel of nothing: keeps an <img> in place (and quiet) until it's its turn. */
const EMPTY = 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==';

/** Loads `steps` one after the other into one picture: the first when it's near the screen, sharper ones behind it. */
function Steps({ steps, full, headers = '0', onGone, ...img }: { steps: string[]; full: string; headers?: string; onGone?: () => void } & Img) {
  // The sharpest one that was on screen before shows at once.
  const best = () => {
    for (let i = steps.length - 1; i >= 0; i--) if (wasShown(steps[i])) return i;
    return -1;
  };
  const el = useRef<HTMLImageElement>(null);
  const [st, setSt] = useState(() => ({ steps, i: best(), direct: false }));
  // Another title in the same place: starts over (while rendering, so the old picture never flashes).
  let cur = st;
  if (st.steps !== steps) setSt((cur = { steps, i: best(), direct: false }));
  const { i, direct } = cur;
  const src = steps[i];
  const loaded = useRef('');
  const [ready, setReady] = useState('');
  const timer = useRef<{ src: string; done: (ok: boolean) => void } | null>(null);

  useEffect(() => {
    if (i >= 0 || !steps.length || !el.current) return;
    return whenNear(el.current, () => setSt((x) => (x.steps === steps && x.i < 0 ? { ...x, i: 0 } : x)));
  }, [i, steps]);
  useEffect(() => {
    if (!src || wasShown(src)) return;
    const done = firstLoad(src);
    timer.current = { src, done };
    return () => done(false);
  }, [src]);
  // The line got slower than it was: the small version stands in while this one is still arriving.
  const [standIn, setStandIn] = useState('');
  useEffect(() => {
    const tiny = src && !wasShown(src) ? tinyCover(src) : '';
    if (!tiny) return;
    const t = setTimeout(() => loaded.current !== src && setStandIn(src), 450);
    return () => clearTimeout(t);
  }, [src]);
  const waiting = !!src && standIn === src && ready !== src;
  // Sharper: fetched behind the picture and only swapped in once it's complete.
  useEffect(() => {
    const next = steps[i + 1];
    if (i < 0 || !next || ready !== src) return;
    const job = sharpen(next);
    let alive = true;
    void job.ready.then((ok) => alive && ok && setSt((x) => (x.steps === steps ? { ...x, i: i + 1 } : x)));
    return () => {
      alive = false;
      job.stop();
    };
  }, [ready, src, i, steps]);

  return (
    <img
      alt=""
      decoding="async"
      draggable={false}
      referrerPolicy="no-referrer"
      {...img}
      ref={el}
      src={src ? (direct ? full : coverUrl(src, headers)) : EMPTY}
      style={waiting ? { ...img.style, background: `center / cover no-repeat url("${coverUrl(tinyCover(src), headers)}")` } : img.style}
      data-wait={src ? undefined : ''}
      onLoad={(e) => {
        if (!src) return;
        loaded.current = src;
        if (timer.current?.src === src) timer.current.done(true);
        setReady(src);
        img.onLoad?.(e);
      }}
      onError={(e) => {
        if (!src || loaded.current === src) return;
        timer.current?.done(false);
        if (navigator.onLine === false) return; // tried again when the connection is back
        // This size is missing: the next one may be there. Then the title's own link, without the store.
        if (i < steps.length - 1) setSt((x) => ({ ...x, i: i + 1 }));
        else if (!direct) setSt((x) => ({ ...x, direct: true }));
        else onGone?.();
        img.onError?.(e);
      }}
    />
  );
}

/**
 * A title's cover: the English edition's for manga while the language switch is on English. Shows a small version
 * first and sharpens it when the space (`wide`, in CSS pixels) and the connection ask for it.
 */
export function Cover({ media, wide = 170, ...img }: { media: Media; wide?: number } & Img) {
  const [seen, setSeen] = useState(0);
  const want = useCover(media, seen === media.id);
  // The English cover, found later: it takes over once it's here, the one on screen stays until then.
  const [now, setNow] = useState({ id: media.id, url: want });
  let url = now.url;
  if (now.id !== media.id || (now.url !== want && seen !== media.id)) setNow({ id: media.id, url: (url = want) });
  useEffect(() => {
    if (want === url) return;
    const first = coverSteps(want, wide)[0];
    if (!first) return;
    const job = sharpen(first);
    let alive = true;
    void job.ready.then((ok) => alive && ok && setNow({ id: media.id, url: want }));
    return () => {
      alive = false;
      job.stop();
    };
  }, [want, url, wide, media.id]);
  const steps = useMemo(() => coverSteps(url, wide), [url, wide]);
  return <Steps steps={steps} full={url} {...img} onLoad={(e) => (setSeen(media.id), img.onLoad?.(e))} />;
}

/** Any other cover: by its link, with the headers its source asks for. `none` shows when there isn't one. */
export function SourceImg({ src, headers, className, wide = 170, none, ...img }: { src?: string | null; headers?: Record<string, string>; className?: string; wide?: number; none?: ReactNode } & Img) {
  const hk = headers && Object.keys(headers).length ? JSON.stringify(headers) : '';
  const [key, setKey] = useState(hk ? '' : '0');
  const [gone, setGone] = useState('');
  const missed = useRef(0);
  useEffect(() => {
    missed.current = 0;
    if (!gone) return;
    const again = () => setGone('');
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [gone, src]);
  useEffect(() => {
    if (!hk) return setKey('0');
    let alive = true;
    setKey('');
    void headerKey(JSON.parse(hk)).then((k) => alive && setKey(k), () => alive && setKey('0'));
    return () => {
      alive = false;
    };
  }, [hk]);
  const steps = useMemo(() => coverSteps(src ?? '', wide), [src, wide]);
  if (!src || gone === src) return none !== undefined ? <>{none}</> : <div className={`${className ?? ''} img-ph`} />;
  if (!key) return <div className={`${className ?? ''} img-ph`} />;
  return <Steps steps={steps} full={src} headers={key} className={className} onGone={() => ++missed.current >= 3 && setGone(src)} {...img} />;
}

/**
 * The wide art behind a title. The cover, blurred, is there at once; the banner comes over it when it has one and it
 * loads (from Lumina's own store the next time), and nothing is ever left empty when it doesn't.
 */
export function Banner({ src, cover, headers }: { src?: string | null; cover?: string | null; headers?: Record<string, string> }) {
  /** The box takes the banner's own shape where there's little room, so all of it is seen (--art in styles.css). */
  const shape = (el: HTMLImageElement) => {
    if (el.naturalWidth > 1 && el.naturalHeight > 1) el.parentElement?.style.setProperty('--art', (el.naturalWidth / el.naturalHeight).toFixed(3));
  };
  return (
    <>
      <SourceImg className="art-blur" src={cover} headers={headers} wide={100} none={null} />
      {src && <SourceImg key={src} className={wasShown(src) ? 'art-banner on now' : 'art-banner'} src={src} headers={headers} wide={1600} none={null} fetchPriority="high" onLoad={(e) => (shape(e.currentTarget), e.currentTarget.classList.add('on'))} />}
    </>
  );
}

/** Someone's profile picture: from Lumina's own store when it was here before, `none` when it can't be shown. */
export const Avatar = ({ src, wide = 64, none = null }: { src?: string | null; wide?: number; none?: ReactNode }) => <SourceImg src={src} wide={wide} none={none} />;
