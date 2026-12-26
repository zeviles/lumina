// The beginning of an episode, fetched before you press play: its playlists and the first piece of video the player will
// ask for wait in the local proxy (electron/main.ts, MediaServer.java), so it starts from memory. Not on mobile data.
import { streamUrl } from './extensions';
import { roomy, slowLine } from './images';
import type { ExtStream } from '../types';

/** The quality an episode starts in: one whose first piece is here in a moment. It climbs from the second piece on. */
export function startLevel(bitrates: number[], estimate: number): number {
  let first = 0;
  bitrates.forEach((b, i) => b <= estimate * 0.35 && (first = i));
  return first;
}
/** This connection's speed when last measured by the player, in bits per second (0: never). */
export const knownSpeed = () => Number(localStorage.getItem('lumina.bw')) || 0;

const done = new Map<string, number>();
const attr = (line: string, name: string) => new RegExp(`[:,]${name}=(?:"([^"]*)"|([^,\\s]*))`).exec(line)?.slice(1).find((x) => x !== undefined);

/** The playlist's piece at a time. */
function pieceAt(text: string, at: number): string | undefined {
  let t = 0;
  let secs = 0;
  let last: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('#EXTINF:')) secs = parseFloat(line.slice(8)) || 0;
    else if (line.trim() && !line.startsWith('#')) {
      last = line.trim();
      if (t + secs > at) return last;
      t += secs;
    }
  }
  return last;
}

/** `at`: where it will start, in seconds. */
export async function warmVideo(s: ExtStream | undefined, at = 0): Promise<void> {
  if (!s || s.type !== 'hls' || s.dash || !roomy() || slowLine()) return;
  const url = await streamUrl(s);
  const tag = `${url}@${Math.round(at)}`;
  // Kept by the proxy for three minutes.
  if (!url.startsWith(window.lumina.proxyBase) || Date.now() - (done.get(tag) ?? 0) < 170_000) return;
  done.set(tag, Date.now());
  if (done.size > 60) done.delete(done.keys().next().value!);
  const read = async (u: string) => {
    const r = await fetch(`${new URL(u, url).href}&keep=1`, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };
  const piece = async (list: string) => {
    if (list.includes('#EXT-X-BYTERANGE')) return;
    const p = pieceAt(list, at);
    if (p) await fetch(`${new URL(p, url).href}&warm=1`);
  };
  const main = await read(url);
  if (!main.includes('#EXT-X-STREAM-INF')) return piece(main);
  const lines = main.split(/\r?\n/);
  const levels = lines
    .flatMap((l, i) => (l.startsWith('#EXT-X-STREAM-INF') ? [{ bits: Number(attr(l, 'BANDWIDTH')) || 0, audio: attr(l, 'AUDIO'), uri: lines.slice(i + 1).find((x) => x.trim() && !x.startsWith('#'))?.trim() ?? '' }] : []))
    .filter((l) => l.uri)
    .sort((a, b) => a.bits - b.bits);
  const speed = knownSpeed();
  // Speed not known yet: which quality it will be isn't either.
  if (!levels.length || (levels.length > 1 && !speed)) return;
  const level = levels[startLevel(levels.map((l) => l.bits), speed)];
  const sounds = lines.filter((l) => l.startsWith('#EXT-X-MEDIA:') && attr(l, 'TYPE') === 'AUDIO' && attr(l, 'GROUP-ID') === level.audio && attr(l, 'URI'));
  const sound = sounds.find((l) => attr(l, 'DEFAULT') === 'YES') ?? sounds[0];
  await Promise.all([level.uri, sound && attr(sound, 'URI')].filter((u): u is string => !!u).map((u) => read(u).then(piece)));
}
