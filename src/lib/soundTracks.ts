// Some sources give the picture and the sound as two playlists. Played on its own the picture is silent, so both go
// into one small main playlist, the way streaming sites do it themselves. Hls.java does the same for downloads.
import type { ExtStream } from '../types';

/** `url` turns an address into the one to load it from. Null when there's no separate sound (that can be joined). */
export function withSoundTracks(s: ExtStream, url: (u: string) => string): string | null {
  const tracks = (s.audioTracks ?? []).filter((t, i, all) => /^https?:/i.test(t.url) && !/\.(m4a|aac|mp3|mp4|opus|ogg|flac)(?:$|[?#])/i.test(t.url) && all.findIndex((o) => o.url === t.url) === i);
  if (s.type !== 'hls' || s.dash || !tracks.length) return null;
  const plain = (v: string) => v.replace(/["\r\n]/g, '').trim();
  const size = /(\d{3,4})x(\d{3,4})/.exec(s.quality ?? '');
  const mbps = /([\d.]+)\s*mbps/i.exec(s.quality ?? '')?.[1];
  return [
    '#EXTM3U',
    '#EXT-X-VERSION:6',
    ...tracks.map((t, i) => `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="${plain(t.label ?? '') || `Audio ${i + 1}`}",${t.lang ? `LANGUAGE="${plain(t.lang)}",` : ''}DEFAULT=${i ? 'NO' : 'YES'},AUTOSELECT=YES,URI="${url(t.url)}"`),
    `#EXT-X-STREAM-INF:BANDWIDTH=${Math.round((Number(mbps) || 2.5) * 1e6)}${size ? `,RESOLUTION=${size[0]}` : ''},AUDIO="a"`,
    url(s.url),
    '',
  ].join('\n');
}
