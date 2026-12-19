// Loads video pieces for hls.js, and says while doing so how much has arrived. Its own fetch loader only tells at
// the end: neither the player nor hls.js could tell "nothing comes" from "nearly there", so pieces that were about
// to arrive got cancelled and started again.
import Hls, { FetchLoader } from 'hls.js';
import type { HlsConfig, LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js';

export class PieceLoader extends (FetchLoader as unknown as new (config: HlsConfig) => InstanceType<typeof Hls.DefaultConfig.loader>) {
  load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
    if (context.responseType !== 'arraybuffer' || callbacks.onProgress) return super.load(context, config, callbacks);
    let parts: Uint8Array[] = [];
    let size = 0;
    super.load(
      context,
      { ...config, highWaterMark: 0 },
      {
        ...callbacks,
        onProgress: (stats, _context, data, response) => {
          const bytes = new Uint8Array(data as ArrayBuffer);
          if (stats.loaded <= bytes.length) {
            // The first bytes (of a retry, too).
            parts = [];
            size = 0;
            // Part of it was already here, fetched ahead: count from when that began, or the connection looks
            // endlessly fast and a quality is picked that it can't carry.
            const ms = Number((response as Response | null)?.headers?.get('x-lumina-ms')) || 0;
            stats.loading.start -= ms;
            stats.loading.first -= ms;
          }
          parts.push(bytes);
          size += bytes.length;
        },
        onSuccess: (response, stats, ctx, details) => {
          const all = new Uint8Array(size);
          let at = 0;
          for (const p of parts) all.set(p, at), (at += p.length);
          parts = [];
          stats.loaded = stats.total = size;
          callbacks.onSuccess({ ...response, data: all.buffer }, stats, ctx, details);
        },
      },
    );
  }
}

/** Follows the piece on its way: is it still coming in, and how long until it's here? */
export function followPieces(hls: Hls) {
  let frag: { stats: { loaded: number; total: number; loading: { start: number; end: number }; aborted: boolean } } | null = null;
  let seen = 0;
  let grewAt = 0;
  hls.on(Hls.Events.FRAG_LOADING, (_e, d) => {
    if (d.frag.type !== 'main' || (d.frag.sn as unknown) === 'initSegment') return;
    frag = d.frag;
    seen = 0;
    grewAt = Date.now();
  });
  /** Null when nothing is arriving. `eta`: seconds until the piece is here. `fresh`: bytes came since the last look. */
  return (): { eta: number; fresh: boolean } | null => {
    const s = frag?.stats;
    if (!s || s.aborted || s.loading.end) return null;
    const fresh = s.loaded > seen;
    if (fresh) (seen = s.loaded), (grewAt = Date.now());
    if (!s.loaded || Date.now() - grewAt > 1500) return null;
    const rate = s.loaded / Math.max(1, performance.now() - s.loading.start);
    return { eta: s.total > s.loaded ? (s.total - s.loaded) / rate / 1000 : 2, fresh };
  };
}
