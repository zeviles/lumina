import { useEffect, useMemo, useState, type ImgHTMLAttributes } from 'react';
import type { Media } from '../lib/anilist';
import { coverSteps } from '../lib/images';
import { useCover } from '../lib/mangaCovers';

/**
 * A title's cover: the English edition's for manga while the language switch is on English. Shows a small version
 * first and sharpens it when the space (`wide`, in CSS pixels) and the connection ask for it.
 */
export function Cover({ media, wide = 170, onLoad, onError, ...img }: { media: Media; wide?: number } & ImgHTMLAttributes<HTMLImageElement>) {
  const url = useCover(media);
  const steps = useMemo(() => coverSteps(url, wide), [url, wide]);
  const [at, setAt] = useState({ steps, i: 0 });
  const i = at.steps === steps ? at.i : 0;
  const [next, setNext] = useState<string | null>(null);
  // The sharper one is fetched behind the picture and only swapped in once it's complete.
  useEffect(() => {
    if (!next) return;
    let alive = true;
    const pic = new Image();
    pic.decoding = 'async';
    pic.onload = () => alive && setAt({ steps, i: steps.indexOf(next) });
    pic.src = next;
    return () => {
      alive = false;
      pic.onload = null;
    };
  }, [next, steps]);
  return (
    <img
      alt=""
      {...img}
      src={steps[i] || undefined}
      onLoad={(e) => {
        if (i < steps.length - 1) setNext(steps[i + 1]);
        onLoad?.(e);
      }}
      onError={(e) => {
        // This size is missing: the next one may be there.
        if (i < steps.length - 1 && navigator.onLine !== false) setAt({ steps, i: i + 1 });
        onError?.(e);
      }}
    />
  );
}
