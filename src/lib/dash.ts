// DASH videos (.mpd): rewritten as the HLS playlists the player, its read-ahead and the speed checks already know. The
// video pieces themselves are the same kind of file in both.

interface Piece {
  url: string;
  secs: number;
  range?: string;
}
interface Track {
  kind: 'video' | 'audio';
  codecs: string;
  bandwidth: number;
  width: number;
  height: number;
  lang: string;
  label: string;
  init?: { url: string; range?: string };
  pieces: Piece[];
  /** Where each period after the first begins (the players need to be told). */
  breaks: Set<number>;
}

const num = (v: string | null | undefined) => Number(v) || 0;
/** "PT24M3.5S" → seconds. */
function duration(v: string | null): number {
  const m = /^P(?:0+Y)?(?:0+M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(v ?? '');
  return m ? num(m[1]) * 86400 + num(m[2]) * 3600 + num(m[3]) * 60 + num(m[4]) : 0;
}
const kids = (e: Element, name: string) => [...e.children].filter((c) => c.localName === name);
/** The nearest of these up the tree: a template on the set counts for each quality in it. */
const inherited = (chain: Element[], name: string) => chain.map((e) => kids(e, name)[0]).filter(Boolean);

/** The index at the start of a single-file video: which bytes hold which seconds. */
function readSidx(buf: ArrayBuffer, offset: number): { range: string; secs: number }[] {
  const v = new DataView(buf);
  let at = 0;
  while (at + 12 < v.byteLength) {
    const size = v.getUint32(at);
    if (v.getUint32(at + 4) === 0x73696478) {
      const version = v.getUint8(at + 8);
      const scale = v.getUint32(at + 16);
      let p = at + 20 + (version ? 8 : 4);
      let pos = offset + at + size + (version ? Number(v.getBigUint64(p)) : v.getUint32(p));
      p += version ? 8 : 4;
      const n = v.getUint16(p + 2);
      p += 4;
      const out: { range: string; secs: number }[] = [];
      for (let i = 0; i < n && p + 12 <= v.byteLength; i++, p += 12) {
        const bytes = v.getUint32(p) & 0x7fffffff;
        out.push({ range: `${bytes}@${pos}`, secs: v.getUint32(p + 4) / scale });
        pos += bytes;
      }
      return out;
    }
    if (size < 8) break;
    at += size;
  }
  return [];
}
/** "0-811" → "812@0" */
const asRange = (r: string) => {
  const [a, b] = r.split('-').map(Number);
  return `${b - a + 1}@${a}`;
};

async function tracksOf(xml: string, at: string, bytes: (url: string, range: string) => Promise<ArrayBuffer>): Promise<Track[]> {
  const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
  if (root.localName !== 'MPD') throw new Error('not a video list');
  if (root.getAttribute('type') === 'dynamic') throw new Error('Live streams of this kind can’t be played.');
  if (root.getElementsByTagNameNS('*', 'ContentProtection').length) throw new Error('This video is copy-protected (DRM), so it can’t be played.');
  const total = duration(root.getAttribute('mediaPresentationDuration'));
  const base = (from: string, e: Element) => {
    const b = kids(e, 'BaseURL')[0]?.textContent?.trim();
    return b ? new URL(b, from).href : from;
  };
  const out = new Map<string, Track>();
  const periods = kids(root, 'Period');
  const rootBase = base(at, root);
  for (const [pi, period] of periods.entries()) {
    const start = duration(period.getAttribute('start'));
    const length = duration(period.getAttribute('duration')) || (periods[pi + 1] ? duration(periods[pi + 1].getAttribute('start')) - start : total - start) || total;
    const pBase = base(rootBase, period);
    for (const [si, set] of kids(period, 'AdaptationSet').entries()) {
      const sBase = base(pBase, set);
      for (const [ri, rep] of kids(set, 'Representation').entries()) {
        const attr = (n: string) => rep.getAttribute(n) ?? set.getAttribute(n) ?? '';
        const mime = attr('mimeType') || attr('contentType');
        const codecs = attr('codecs');
        const kind = /^video/.test(mime) || (!mime && /avc|hev|hvc|vp0?9|av01/.test(codecs)) ? 'video' : /^audio/.test(mime) || /mp4a|opus|ac-3|ec-3|flac/.test(codecs) ? 'audio' : null;
        if (!kind) continue;
        const file = base(sBase, rep);
        const key = `${si}/${rep.getAttribute('id') || ri}`;
        const track: Track =
          out.get(key) ??
          { kind, codecs, bandwidth: num(attr('bandwidth')), width: num(attr('width')), height: num(attr('height')), lang: set.getAttribute('lang') ?? '', label: kids(set, 'Label')[0]?.textContent?.trim() ?? '', pieces: [], breaks: new Set() };
        if (track.pieces.length) track.breaks.add(track.pieces.length);
        out.set(key, track);
        const chain = [rep, set, period];
        const fill = (t: string, n = 0, time = 0) =>
          new URL(
            t.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (_, name, pad) => {
              if (!name) return '$';
              const v = name === 'Number' ? n : name === 'Time' ? time : name === 'RepresentationID' ? (rep.getAttribute('id') ?? '') : name === 'Bandwidth' ? track.bandwidth : '';
              return String(v).padStart(Number(pad) || 0, '0');
            }),
            file,
          ).href;
        const templates = inherited(chain, 'SegmentTemplate');
        const lists = inherited(chain, 'SegmentList');
        if (templates.length) {
          const get = (n: string) => templates.map((t) => t.getAttribute(n)).find((x) => x != null);
          const scale = num(get('timescale')) || 1;
          const media = get('media') ?? '';
          const first = get('startNumber') == null ? 1 : num(get('startNumber'));
          if (get('initialization')) track.init ??= { url: fill(get('initialization')!) };
          const line = templates.flatMap((t) => kids(t, 'SegmentTimeline'))[0];
          if (line) {
            let time = 0;
            let n = first;
            const marks = kids(line, 'S');
            for (const [i, s] of marks.entries()) {
              if (s.getAttribute('t') != null) time = num(s.getAttribute('t'));
              const d = num(s.getAttribute('d'));
              let again = num(s.getAttribute('r'));
              if (!d) continue;
              // -1: until the next one starts, or the period ends.
              if (again < 0) again = Math.max(0, Math.ceil(((marks[i + 1] ? num(marks[i + 1].getAttribute('t')) : length * scale + num(get('presentationTimeOffset'))) - time) / d) - 1);
              for (let k = 0; k <= again; k++, n++, time += d) track.pieces.push({ url: fill(media, n, time), secs: d / scale });
            }
          } else {
            const each = num(get('duration')) / scale;
            if (!each || !length) throw new Error('its pieces aren’t listed');
            const count = Math.ceil(length / each - 0.001);
            for (let i = 0; i < count; i++) track.pieces.push({ url: fill(media, first + i, i * num(get('duration'))), secs: Math.min(each, length - i * each) });
          }
        } else if (lists.length) {
          const l = lists[0];
          const init = kids(l, 'Initialization')[0];
          const range = init?.getAttribute('range');
          if (init) track.init ??= { url: new URL(init.getAttribute('sourceURL') ?? '', file).href, range: range ? asRange(range) : undefined };
          const secs = num(l.getAttribute('duration')) / (num(l.getAttribute('timescale')) || 1);
          for (const s of kids(l, 'SegmentURL')) {
            const r = s.getAttribute('mediaRange');
            track.pieces.push({ url: new URL(s.getAttribute('media') ?? '', file).href, secs, range: r ? asRange(r) : undefined });
          }
        } else {
          // One file for the whole quality: its own index says where each few seconds are.
          const sb = inherited(chain, 'SegmentBase')[0];
          const index = sb?.getAttribute('indexRange') ?? '';
          const initRange = (sb && kids(sb, 'Initialization')[0]?.getAttribute('range')) || (index ? `0-${num(index.split('-')[0]) - 1}` : '');
          const [from, to] = index ? index.split('-').map(Number) : [0, 199_999];
          const marks = readSidx(await bytes(file, `bytes=${from}-${to}`), from);
          if (!marks.length) throw new Error('its index can’t be read');
          track.init ??= { url: file, range: initRange ? asRange(initRange) : `${num(marks[0].range.split('@')[1])}@0` };
          for (const m of marks) track.pieces.push({ url: file, secs: m.secs, range: m.range });
        }
      }
    }
  }
  return [...out.values()].filter((t) => t.pieces.length);
}

function playlist(t: Track, via: (url: string) => string): string {
  const out = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-PLAYLIST-TYPE:VOD', `#EXT-X-TARGETDURATION:${Math.ceil(Math.max(...t.pieces.map((p) => p.secs)))}`];
  const ranged = (r?: string) => (r ? `,BYTERANGE="${r}"` : '');
  if (t.init) out.push(`#EXT-X-MAP:URI="${via(t.init.url)}"${ranged(t.init.range)}`);
  t.pieces.forEach((p, i) => {
    if (t.breaks.has(i)) out.push('#EXT-X-DISCONTINUITY');
    out.push(`#EXTINF:${p.secs.toFixed(5)},`);
    if (p.range) out.push(`#EXT-X-BYTERANGE:${p.range}`);
    out.push(via(p.url));
  });
  out.push('#EXT-X-ENDLIST');
  return out.join('\n');
}

/** The same video as HLS: a main playlist to play, made of addresses that only exist in this window. */
export async function dashToHls(xml: string, at: string, via: (url: string) => string, bytes: (url: string, range: string) => Promise<ArrayBuffer>): Promise<string> {
  const tracks = await tracksOf(xml, at, bytes);
  const video = tracks.filter((t) => t.kind === 'video').sort((a, b) => b.bandwidth - a.bandwidth);
  const audio = tracks.filter((t) => t.kind === 'audio').sort((a, b) => b.bandwidth - a.bandwidth);
  if (!video.length) throw new Error('it has no picture');
  const blob = (text: string) => URL.createObjectURL(new Blob([text], { type: 'application/vnd.apple.mpegurl' }));
  const out = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  // One per language: the best one.
  const voices = audio.filter((a, i) => audio.findIndex((b) => b.lang === a.lang && b.label === a.label) === i);
  voices.forEach((a, i) => out.push(`#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="${(a.label || a.lang || `Audio ${i + 1}`).replace(/"/g, '')}",${a.lang ? `LANGUAGE="${a.lang}",` : ''}DEFAULT=${i ? 'NO' : 'YES'},AUTOSELECT=YES,URI="${blob(playlist(a, via))}"`));
  const sound = voices[0];
  for (const v of video) {
    const codecs = [v.codecs, sound?.codecs].filter(Boolean).join(',');
    out.push(`#EXT-X-STREAM-INF:BANDWIDTH=${(v.bandwidth || 1_500_000) + (sound?.bandwidth ?? 0)}${v.height ? `,RESOLUTION=${v.width || Math.round((v.height * 16) / 9)}x${v.height}` : ''}${codecs ? `,CODECS="${codecs}"` : ''}${sound ? ',AUDIO="a"' : ''}`, blob(playlist(v, via)));
  }
  return blob(out.join('\n'));
}
