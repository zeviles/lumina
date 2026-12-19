// Subtitles that come as a playlist (.m3u8) of small WebVTT files, as streaming sites cut them up: put back together
// into one file. Used by the player and by downloads on the desktop; Hls.java does the same on Android.

export interface SubPiece {
  url: string;
  /** Where the piece begins, and how long it is, by the playlist. */
  start: number;
  secs: number;
}

export const isPlaylist = (text: string) => /^\uFEFF?\s*#EXTM3U/.test(text);

export function subPieces(text: string, base: string): SubPiece[] {
  const out: SubPiece[] = [];
  let start = 0;
  let secs = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXTINF:')) secs = parseFloat(line.slice(8)) || 0;
    else if (line && !line.startsWith('#')) {
      out.push({ url: new URL(line, base).href, start, secs });
      start += secs;
      secs = 0;
    }
  }
  return out;
}

const seconds = (t: string) => t.split(':').reduce((a, b) => a * 60 + (Number(b.replace(',', '.')) || 0), 0);
const stamp = (s: number) => {
  const ms = Math.max(0, Math.round(s * 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(Math.floor(ms / 3_600_000))}:${two(Math.floor(ms / 60_000) % 60)}:${two(Math.floor(ms / 1000) % 60)}.${String(ms % 1000).padStart(3, '0')}`;
};

/** One WebVTT file out of the pieces. Their lines count from the start of the video, of the piece, or of a clock of their own. */
export function joinVtt(pieces: { text: string; start: number; secs: number }[]): string {
  const parsed = pieces.map((p) => {
    const text = p.text.replace(/^\uFEFF/, '').replace(/\r/g, '');
    const map = /X-TIMESTAMP-MAP=([^\n]*)/.exec(text)?.[1];
    const ticks = /MPEGTS:(\d+)/.exec(map ?? '')?.[1];
    const local = /LOCAL:([\d:.]+)/.exec(map ?? '')?.[1];
    const cues = text.split(/\n{2,}/).flatMap((block) => {
      const lines = block.split('\n');
      const at = lines.findIndex((l) => l.includes('-->'));
      const m = at < 0 ? null : /([\d:.,]+)\s*-->\s*([\d:.,]+)(.*)/.exec(lines[at]);
      return m ? [{ from: seconds(m[1]), to: seconds(m[2]), rest: m[3], body: lines.slice(at + 1).join('\n') }] : [];
    });
    return { ...p, clock: ticks && local ? Number(ticks) / 90000 - seconds(local) : null, cues };
  });
  const mapped = parsed.length > 0 && parsed.every((p) => p.clock !== null);
  const moving = mapped && parsed.some((p) => Math.abs(p.clock! - parsed[0].clock!) > 0.5);
  // Lines of a later piece that all lie within its own length can't be counted from the start of the video.
  const ownTime = !moving && parsed.some((p) => p.cues.length > 0 && p.start > p.secs + 2 && p.cues.every((c) => c.to <= p.secs + 1));
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parsed) {
    const by = moving ? p.clock! - parsed[0].clock! : ownTime ? p.start : 0;
    for (const c of p.cues) {
      const cue = `${stamp(c.from + by)} --> ${stamp(c.to + by)}${c.rest}\n${c.body}`;
      // A line that runs over the edge of a piece is in both.
      if (c.body.trim() && !seen.has(cue)) seen.add(cue), out.push(cue);
    }
  }
  return `WEBVTT\n\n${out.join('\n\n')}\n`;
}

/** The whole file behind a subtitle playlist. */
export async function readSubPlaylist(text: string, base: string, read: (url: string) => Promise<string>): Promise<string> {
  const pieces = subPieces(text, base).slice(0, 3000);
  const texts: string[] = [];
  let next = 0;
  const worker = async () => {
    while (next < pieces.length) {
      const i = next++;
      texts[i] = await read(pieces[i].url).catch(() => read(pieces[i].url));
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return joinVtt(pieces.map((p, i) => ({ ...p, text: texts[i] })));
}
