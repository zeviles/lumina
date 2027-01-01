import { type RefObject, useEffect, useState } from 'react';

/** Where the picture is inside the player: black bars don't count. `sx`, `sy`: how far it is zoomed or stretched. */
export interface PictureBox {
  w: number;
  h: number;
  sx: number;
  sy: number;
}
export function usePicture(video: RefObject<HTMLVideoElement | null>, fit: 'contain' | 'cover' | 'fill'): PictureBox | null {
  const [box, setBox] = useState<PictureBox | null>(null);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    const measure = () => {
      const [cw, ch, vw, vh] = [v.clientWidth, v.clientHeight, v.videoWidth, v.videoHeight];
      if (!cw || !ch || !vw || !vh) return;
      const s = Math.min(cw / vw, ch / vh);
      const [w, h] = [vw * s, vh * s];
      const grow = Math.max(cw / w, ch / h);
      setBox({ w, h, sx: fit === 'fill' ? cw / w : fit === 'cover' ? grow : 1, sy: fit === 'fill' ? ch / h : fit === 'cover' ? grow : 1 });
    };
    measure();
    const o = new ResizeObserver(measure);
    o.observe(v);
    v.addEventListener('loadedmetadata', measure);
    v.addEventListener('resize', measure);
    return () => {
      o.disconnect();
      v.removeEventListener('loadedmetadata', measure);
      v.removeEventListener('resize', measure);
    };
  }, [video, fit]);
  return box;
}
