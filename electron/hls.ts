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

/** Pick the highest-bandwidth variant from a master playlist. Returns null for media playlists. */
export function bestVariant(text: string, base: string): string | null {
  if (!/#EXT-X-STREAM-INF/.test(text)) return null;
  const lines = text.split(/\r?\n/);
  let best = { bw: -1, uri: '' };
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF')) continue;
    const bw = Number(/BANDWIDTH=(\d+)/.exec(lines[i])?.[1] ?? 0);
    let j = i + 1;
    while (j < lines.length && (!lines[j].trim() || lines[j].trim().startsWith('#'))) j++;
    if (j < lines.length && bw > best.bw) best = { bw, uri: lines[j].trim() };
  }
  return best.uri ? new URL(best.uri, base).href : null;
}

export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/\r/g, '')
    .replace(/^\uFEFF/, '')
    .replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
  return 'WEBVTT\n\n' + body;
}
