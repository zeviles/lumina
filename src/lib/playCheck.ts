// Proof that a stream can be watched: a hidden, silent player opens it, and it only counts once the picture moves.
// Measuring a server's speed isn't enough: a video can download fine and still be in a form that can't be shown.
import Hls from 'hls.js';
import type { ExtStream } from '../types';
import { streamUrl } from './extensions';

export async function reallyPlays(s: ExtStream, limitMs = 20_000): Promise<boolean> {
  const url = await streamUrl(s);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  let hls: Hls | undefined;
  return new Promise<boolean>((resolve) => {
    let over = false;
    const done = (ok: boolean) => {
      if (over) return;
      over = true;
      clearTimeout(late);
      clearInterval(look);
      hls?.destroy();
      v.removeAttribute('src');
      v.load();
      resolve(ok);
    };
    const late = setTimeout(() => done(false), limitMs);
    const look = setInterval(() => v.videoWidth > 0 && v.currentTime > 0.3 && done(true), 150);
    v.addEventListener('error', () => done(false));
    if (s.type === 'hls' && Hls.isSupported()) {
      // The smallest quality and a few seconds are enough to know.
      hls = new Hls({ startLevel: 0, maxBufferLength: 4, maxMaxBufferLength: 6 });
      hls.on(Hls.Events.ERROR, (_e, d) => d.fatal && done(false));
      hls.loadSource(url);
      hls.attachMedia(v);
    } else v.src = url;
    v.play().catch(() => {});
  });
}
