/** Rewrite every URI in an HLS playlist (segment lines and URI="..." attributes). */
export function rewritePlaylist(text: string, base: string, map: (absUrl: string, kind: 'seg' | 'key' | 'init' | 'media') => string): string {
  return text
    .split(/\r?\n/)
    .map((line) => {
      const t = line.trim();
      if (!t) return line;
      if (t.startsWith('#')) {
        const kind = t.startsWith('#EXT-X-KEY') ? 'key' : t.startsWith('#EXT-X-MAP') ? 'init' : 'media';
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${map(new URL(uri, base).href, kind)}"`);
      }
      return map(new URL(t, base).href, 'seg');
    })
    .join('\n');
}

/**
 * Pick the highest-bandwidth variant from a master playlist, no taller than `maxHeight` when one is given (the
 * smallest there is if all are taller). Returns null for media playlists.
 */
export function bestVariant(text: string, base: string, maxHeight = 0): string | null {
  if (!/#EXT-X-STREAM-INF/.test(text)) return null;
  const lines = text.split(/\r?\n/);
  let best = { over: Infinity, bw: -1, uri: '' };
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const bw = Number(/BANDWIDTH=(\d+)/.exec(lines[i])?.[1] ?? 0);
    let j = i + 1;
    while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
    if (j >= lines.length) continue;
    const size = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
    // A wide film is 1920x800: its width says it's 1080p.
    const height = size ? Math.max(Number(size[2]), Math.round((Number(size[1]) * 9) / 16)) : 0;
    const over = maxHeight && height > maxHeight * 1.05 ? height : 0;
    if (over < best.over || (over === best.over && bw > best.bw)) best = { over, bw, uri: lines[j].trim() };
  }
  return best.uri ? new URL(best.uri, base).href : null;
}

/** The #EXT-X-STREAM-INF line of a variant. */
function variantLine(text: string, base: string, variant: string): string {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    let j = i + 1;
    while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
    if (j < lines.length && new URL(lines[j].trim(), base).href === variant) return lines[i];
  }
  return '';
}
/** "1920x1080" of a variant, when the playlist says. */
export const variantSize = (text: string, base: string, variant: string | null) => (variant && /RESOLUTION=(\d+x\d+)/.exec(variantLine(text, base, variant))?.[1]) || '';

/** The sound that goes with a variant when it has its own playlist: the language asked for, else the default. Null when it's in the video. */
export function soundOf(text: string, base: string, variant: string, audio?: 'sub' | 'dub'): string | null {
  const group = /AUDIO="([^"]+)"/.exec(variantLine(text, base, variant))?.[1];
  if (!group) return null;
  const all = text.split(/\r?\n/).filter((l) => l.startsWith('#EXT-X-MEDIA:') && /TYPE=AUDIO/.test(l) && l.includes(`GROUP-ID="${group}"`));
  const want = audio === 'dub' ? /LANGUAGE="en|NAME="[^"]*(eng|dub)/i : /LANGUAGE="(ja|jp)|NAME="[^"]*(jap|jpn|日本)/i;
  const pick = (audio && all.find((l) => want.test(l))) || all.find((l) => /DEFAULT=YES/.test(l)) || all[0];
  const uri = pick && /URI="([^"]+)"/.exec(pick)?.[1];
  return uri ? new URL(uri, base).href : null;
}
/** A small main playlist for a saved episode whose sound is a separate playlist. */
export function withSound(text: string, base: string, variant: string): string {
  const line = variantLine(text, base, variant).replace(/AUDIO="[^"]*"/, 'AUDIO="a"').replace(/,(SUBTITLES|CLOSED-CAPTIONS|VIDEO)=("[^"]*"|NONE)/g, '');
  return `#EXTM3U\n#EXT-X-VERSION:6\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="Audio",DEFAULT=YES,AUTOSELECT=YES,URI="sound.m3u8"\n${line}\nvideo.m3u8\n`;
}

export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/\r/g, '')
    .replace(/^\uFEFF/, '')
    .replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
  return 'WEBVTT\n\n' + body;
}
