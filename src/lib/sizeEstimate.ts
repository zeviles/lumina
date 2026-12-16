// How much room a download will take, before it starts. Best first: measured on the video (or pages) your source
// really sends, then what your own downloads took, then usual sizes.
import type { Audio, DownloadTask, ExtStream } from '../types';
import { bestVariant } from '../../electron/hls';
import { playableUrl, readText, sourcePages, sourceStreams } from './extensions';
import { splitAudio } from './audio';
import { getDownloadTasks, kindOf, streamUnder } from './downloads';
import { getState, type MediaKind } from '../state';

/** Bytes per second of video, by height, as anime sites usually send it. */
const USUAL: [number, number][] = [
  [1080, 300_000],
  [720, 160_000],
  [480, 90_000],
  [0, 60_000],
];
const usual = (height: number) => USUAL.find(([h]) => (height || 1080) >= h)![1];
/** An average chapter: pages as the source sends them, or as smaller JPEGs. */
const CHAPTER = { original: 14_000_000, small: 9_000_000 };
const EPISODE_MIN = 24;

/** The size of a file from its headers alone. 0 = it doesn't say. */
async function sizeOfUrl(url: string, signal: AbortSignal): Promise<number> {
  const res = await fetch(url, { signal, headers: { Range: 'bytes=0-0' } });
  void res.body?.cancel().catch(() => {});
  if (!res.ok || /text\/html|application\/json/i.test(res.headers.get('content-type') ?? '')) return 0;
  return Number(/\/(\d+)\s*$/.exec(res.headers.get('content-range') ?? '')?.[1] ?? 0) || (res.status === 200 ? Number(res.headers.get('content-length') ?? 0) : 0);
}
/** A few spread over the list, not the first and last (an opening card or credits say little). */
const spread = <T,>(list: T[], n: number) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor(((i + 1) * list.length) / (n + 1))]));
async function average(urls: string[], signal: AbortSignal): Promise<number> {
  const sizes = (await Promise.all(urls.map((u) => sizeOfUrl(u, signal).catch(() => 0)))).filter((n) => n > 0);
  return sizes.length ? sizes.reduce((a, b) => a + b, 0) / sizes.length : 0;
}

/** Bytes a second of this stream takes. 0 when it can't be told. `seconds`: how long the episode is. */
async function streamRate(s: ExtStream, maxHeight: number, seconds: number, signal: AbortSignal): Promise<number> {
  let at = await playableUrl(s.url, s.headers);
  if (s.type !== 'hls') return (await sizeOfUrl(at, signal)) / seconds;
  let text = await readText(at, signal);
  const variant = bestVariant(text, at, maxHeight);
  let bits = 0;
  if (variant) {
    const lines = text.split(/\r?\n/);
    const i = lines.findIndex((l) => l.trim() && !l.startsWith('#') && new URL(l.trim(), at).href === variant);
    const info = lines.slice(0, i).reverse().find((l) => l.startsWith('#EXT-X-STREAM-INF')) ?? '';
    bits = Number(/AVERAGE-BANDWIDTH=(\d+)/.exec(info)?.[1] ?? 0) || Number(/BANDWIDTH=(\d+)/.exec(info)?.[1] ?? 0) * 0.8;
    at = variant;
    text = await readText(at, signal);
  }
  // Pieces that share one file say nothing about their own size.
  if (!text.includes('#EXT-X-BYTERANGE')) {
    const parts: { secs: number; url: string }[] = [];
    let secs = 0;
    for (const line of text.split(/\r?\n/)) {
      const d = /^#EXTINF:([\d.]+)/.exec(line);
      if (d) secs = Number(d[1]);
      else if (line.trim() && !line.startsWith('#') && secs) {
        parts.push({ secs, url: new URL(line.trim(), at).href });
        secs = 0;
      }
    }
    const some = spread(parts, 5);
    const bytes = await average(some.map((p) => p.url), signal);
    if (bytes) return bytes / (some.reduce((n, p) => n + p.secs, 0) / some.length);
  }
  return bits / 8;
}

export interface Sample {
  /** Anime: bytes per second of video. Manga: bytes per chapter. */
  rate: number;
}
const samples = new Map<string, Promise<Sample | null>>();
/** Looks at one episode or chapter of this source (its headers only, a few KB) to learn how big they are. */
export function sampleUnit(kind: MediaKind, extId: string, unit: { id: string; title?: string; audio?: Audio[] }, opt: { audio: Audio; maxHeight: number; minutes: number; itemTitle?: string }): Promise<Sample | null> {
  const key = [kind, extId, unit.id, opt.audio, opt.maxHeight].join('|');
  let p = samples.get(key);
  if (!p) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 20_000);
    const work = async (): Promise<Sample | null> => {
      if (kind === 'manga') {
        const pages = await sourcePages(extId, unit.id);
        if (!pages?.length) return null;
        const urls = await Promise.all(spread(pages, 5).map((x) => playableUrl(x.url, x.headers)));
        const page = await average(urls, ctl.signal);
        return page ? { rate: page * pages.length } : null;
      }
      const all = (await sourceStreams(extId, unit.id, opt.audio)) ?? [];
      const { ok } = splitAudio(all, opt.audio, [opt.itemTitle, unit.title], unit.audio);
      const s = streamUnder(ok, opt.audio, opt.maxHeight);
      const rate = s ? await streamRate(s, opt.maxHeight, (opt.minutes || EPISODE_MIN) * 60, ctl.signal) : 0;
      // Less than 80 kbit/s or more than 80 Mbit/s isn't a video's real size.
      return rate > 10_000 && rate < 10_000_000 ? { rate } : null;
    };
    p = Promise.race([work(), new Promise<null>((r) => setTimeout(() => r(null), 20_000))])
      .catch(() => null)
      .finally(() => clearTimeout(timer));
    samples.set(key, p);
    void p.then((r) => r || samples.delete(key));
  }
  return p;
}

export type Basis = 'measured' | 'yours' | 'usual';
export interface Estimate {
  bytes: number;
  basis: Basis;
}
const mean = (list: DownloadTask[]) => list.reduce((n, t) => n + t.bytes, 0) / list.length;

/** Expected bytes of `count` episodes (or chapters) of a title. */
export function estimate(x: { mediaId: number; kind: MediaKind; count: number; minutes?: number | null; maxHeight: number }, sample?: Sample | null): Estimate {
  const minutes = x.minutes || EPISODE_MIN;
  const seconds = minutes * 60;
  if (sample) return { bytes: x.count * (x.kind === 'manga' ? sample.rate : sample.rate * seconds), basis: 'measured' };
  const done = getDownloadTasks().filter((t) => t.status === 'done' && t.bytes > 0 && kindOf(t) === x.kind && (x.kind === 'manga' || (t.maxHeight ?? 0) === x.maxHeight));
  const same = done.filter((t) => t.mediaId === x.mediaId);
  if (same.length) return { bytes: x.count * mean(same), basis: 'yours' };
  // Other titles: enough of them to mean something. Their length isn't known, so an ordinary episode is assumed.
  if (done.length >= 3) return { bytes: x.count * mean(done) * (x.kind === 'manga' ? 1 : minutes / EPISODE_MIN), basis: 'yours' };
  if (x.kind === 'manga') return { bytes: x.count * (getState().settings.dlOriginalPages ? CHAPTER.original : CHAPTER.small), basis: 'usual' };
  return { bytes: x.count * usual(x.maxHeight) * seconds, basis: 'usual' };
}
