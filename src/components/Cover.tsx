import type { ImgHTMLAttributes } from 'react';
import type { Media } from '../lib/anilist';
import { useCover } from '../lib/mangaCovers';

/** A title's cover: the English edition's for manga while the language switch is on English. */
export function Cover({ media, size = 'extraLarge', ...img }: { media: Media; size?: 'extraLarge' | 'large' } & ImgHTMLAttributes<HTMLImageElement>) {
  const src = useCover(media, size);
  return <img alt="" {...img} src={src} />;
}
