// Runs ahead through an episode's sound, so the voices are known soon after it starts instead of one by one while it
// plays: a second, silent reader of the same stream at its smallest quality. The picture always comes first.
import Hls from 'hls.js';
import { onUnmeteredNetwork } from '../lib/downloads';
import { listenToHls } from '../lib/subSound';
import { SubSync } from '../lib/subSync';
import type { Ears } from './listen';

/** Seconds the picture has in hand before this one loads, and below which it stops. */
const CALM = 15;
const TIGHT = 8;
/** The connection has to have this much (bits a second) to spare. */
const QUICK = 4_000_000;

const ahead = (v: HTMLVideoElement) => {
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.2 && v.buffered.end(i) > v.currentTime) return v.buffered.end(i) - v.currentTime;
  return 0;
};

/** `wanted`: there are voices still to be learnt. */
export function scout(main: Hls, v: HTMLVideoElement, ears: Ears, wanted: () => boolean): () => void {
  let hls: Hls | null = null;
  let copy: HTMLVideoElement | null = null;
  let unlisten = () => {};
  let loading = false;
  let over = false;
  const stop = () => {
    over = true;
    clearInterval(timer);
    unlisten();
    hls?.destroy();
    hls = null;
    copy?.removeAttribute('src');
    copy = null;
  };
  const begin = () => {
    copy = document.createElement('video');
    copy.muted = true;
    const h = (hls = new Hls({ ...main.userConfig, autoStartLoad: false, startPosition: v.currentTime, maxBufferLength: 90, maxMaxBufferLength: 120, backBufferLength: 5, capLevelToPlayerSize: false, testBandwidth: false }));
    unlisten = listenToHls(h, new SubSync(), () => false, ears);
    h.on(Hls.Events.MANIFEST_PARSED, () => {
      const small = h.levels.map((l, i) => ({ i, b: l.bitrate || l.height || 0 })).sort((a, b) => a.b - b.b)[0];
      if (small) h.startLevel = h.loadLevel = small.i;
      if (main.audioTrack >= 0 && h.audioTracks[main.audioTrack]) h.audioTrack = main.audioTrack;
      h.startLoad(v.currentTime);
      loading = true;
    });
    // Nobody watches this one: it moves on to the end of what it has, which also makes room.
    h.on(Hls.Events.FRAG_BUFFERED, () => {
      if (!copy) return;
      const has = ahead(copy);
      if (has > 40) copy.currentTime += has - 15;
      const end = v.duration;
      if (end && copy.currentTime + ahead(copy) >= end - 2) stop();
    });
    h.on(Hls.Events.ERROR, (_e, d) => d.fatal && stop());
    h.loadSource(main.url!);
    h.attachMedia(copy);
  };
  const timer = setInterval(() => {
    if (over) return;
    if (!wanted()) return void (hls && stop());
    const left = Math.min(ahead(v), v.duration ? v.duration - v.currentTime : 0);
    const calm = left >= CALM || (!!v.duration && v.currentTime + left >= v.duration - 1);
    if (!hls) {
      if (calm && main.url && !v.seeking && (main.bandwidthEstimate || 0) >= QUICK && onUnmeteredNetwork() && !(navigator as { connection?: { saveData?: boolean } }).connection?.saveData && (main.levels.length || 0) > 0) begin();
    } else if (loading && left < TIGHT && !calm) {
      hls.stopLoad();
      loading = false;
    } else if (!loading && calm && hls.levels.length) {
      hls.startLoad();
      loading = true;
    }
  }, 1000);
  return stop;
}
