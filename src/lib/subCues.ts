// Reads any subtitle file (WebVTT, SRT, ASS / SSA) and tells speech from signs: translated menus, letters, shop names and
// song lyrics. Speech is drawn by SubLines; signs keep their place, size and colours (Signs.tsx). They used to be thrown
// together as plain text, and a menu in the picture became up to 90 rows over all of it.
//
// Sites often turn ASS into WebVTT themselves and lose what was a sign: `untangle` finds them again by how they behave.
import { cueToText } from './subtitles';
import { captionName, tidyName } from './speakers';

export interface SubCue {
  start: number;
  end: number;
  text: string;
  /** Text in the picture, not speech. */
  sign?: boolean;
  /** Speech the file puts at the top, out of the way of something. */
  top?: boolean;
  /** Who says it, as the file writes it (lib/speakers.ts). */
  who?: string;
  /** The name stood in the line itself ("EREN: …"), as captions write it. */
  cap?: boolean;
}
export interface SubFile {
  cues: SubCue[];
  /** The signs of an ASS file as an ASS file of their own, to be drawn where they belong. */
  ass?: string;
}

const time = (t: string): number => {
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,:](\d{1,3}))?$/.exec(t.trim());
  return m ? Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(`0.${m[4] ?? 0}`) : NaN;
};

// ───── ASS / SSA ─────
interface Event {
  line: string;
  start: number;
  end: number;
  style: string;
  body: string;
  text: string;
  who: string;
}
/** Names fansubbers and studios give the styles of what isn't speech. */
const SIGN_STYLE = /sign|typeset|\bts\b|^ts|title|logo|eye ?catch|screen|card|note|credit|staff|letter|phone|board/i;
const SONG_STYLE = /song|lyric|kara|romaji|kanji|insert|(^|[^a-z])(op|ed)(\d|[^a-z]|$)|opening|ending/i;
const SPEECH_STYLE = /default|main|dialog|italic|flash|thought|narrat|alt\b|\btop\b|overlap|internal/i;
/** Codes that put text at a spot or bend it into the picture. */
const PLACED = /\\(?:pos|move|org|i?clip|fr[xyz]?-?[\d.]|fa[xy])/;

function readAss(text: string): SubFile {
  const at = text.search(/^\[Events\]/im);
  const head = text.slice(0, at < 0 ? 0 : at);
  const events = at < 0 ? text : text.slice(at);
  const format = /^Format:\s*(.*)$/m.exec(events)?.[1]?.split(',').map((s) => s.trim().toLowerCase()) ?? ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  const [iS, iE, iY, iT] = ['start', 'end', 'style', 'text'].map((k) => format.indexOf(k));
  const iN = Math.max(format.indexOf('name'), format.indexOf('actor'));
  const old = /^\[V4 Styles\]/im.test(head);
  const align = new Map<string, number>();
  const styleFormat = /^Format:\s*(.*)$/m.exec(head)?.[1]?.split(',').map((s) => s.trim().toLowerCase()) ?? [];
  const iA = styleFormat.indexOf('alignment');
  for (const m of head.matchAll(/^Style:\s*(.*)$/gm)) {
    const p = m[1].split(',');
    let a = Number(p[iA]) || 2;
    // The old numbering: 1-3 at the bottom, +4 at the top, +8 in the middle.
    if (old) a = (a & 3) + (a & 4 ? 6 : a & 8 ? 3 : 0);
    align.set(p[0].trim(), a);
  }

  const all: Event[] = [];
  for (const line of events.split('\n')) {
    if (!line.startsWith('Dialogue:')) continue;
    const p = line.slice(9).split(',');
    const body = p.slice(iT).join(',');
    const start = time(p[iS]);
    const end = time(p[iE]);
    if (!(end > start)) continue;
    const drawing = /\{[^}]*\\p[1-9]/.test(body);
    all.push({ line, start, end, style: (p[iY] ?? '').trim().replace(/^\*/, ''), who: iN >= 0 ? tidyName(p[iN]) : '', body, text: drawing ? '' : cueToText(body.replace(/\{[^}]*\}/g, '')).replace(/\n\s*\n/g, '\n') });
  }
  // The style most sentences are in is speech, whatever its name. Some files place even that line by line (made from
  // pictures or from TV captions): then a place says nothing.
  const count = new Map<string, { n: number; placed: number }>();
  for (const e of all) {
    if (!/[a-z\p{L}][.?!,…]["”']?$/imu.test(e.text) || e.end - e.start < 0.4) continue;
    const c = count.get(e.style) ?? { n: 0, placed: 0 };
    c.n++;
    if (PLACED.test(e.body)) c.placed++;
    count.set(e.style, c);
  }
  const main = [...count].filter(([s]) => !SONG_STYLE.test(s) && !/sign|typeset|logo/i.test(s)).sort((a, b) => b[1].n - a[1].n)[0];
  const always = !!main && main[1].n > 30 && main[1].placed > main[1].n * 0.7 ? main[0] : null;

  const cues: SubCue[] = [];
  const signs: Event[] = [];
  for (const e of all) {
    const an = Number(/\\an(\d)/.exec(e.body)?.[1]) || (align.get(e.style) ?? 2);
    const named = e.style !== main?.[0] && !SPEECH_STYLE.test(e.style);
    const song = named && SONG_STYLE.test(e.style);
    const speech = !!e.text && !song && (e.style === always || (!PLACED.test(e.body) && !(named && SIGN_STYLE.test(e.style)) && !/\\k[of]?\d/i.test(e.body) && (an < 4 || an === 8)));
    if (speech) cues.push({ start: e.start, end: e.end, text: e.text, ...(an === 8 ? { top: true } : {}), ...(e.who ? { who: e.who } : {}) });
    else {
      signs.push(e);
      if (e.text && !song) cues.push({ start: e.start, end: e.end, text: e.text, sign: true });
    }
  }
  const out: SubFile = { cues: untangle(cues, true) };
  if (signs.length) {
    // Embedded fonts and pictures aren't needed for this and can be many MB.
    const styles = head.replace(/^\[(Fonts|Graphics|Aegisub[^\]]*)\][\s\S]*?(?=^\[|$(?![\s\S]))/gim, '');
    out.ass = `${styles.trimEnd()}\n\n[Events]\nFormat: ${format.join(', ')}\n${lighten(signs).map((e) => e.line).join('\n')}\n`;
  }
  return out;
}

/**
 * Colour gradients are made of the same text dozens of times, each copy cut to a thin strip (92 at once in one real
 * file). One whole copy looks nearly the same and is no work at all.
 */
function lighten(signs: Event[]): Event[] {
  const groups = new Map<string, Event[]>();
  for (const e of signs) {
    if (!/\\clip\(/.test(e.body)) continue;
    const k = `${e.start}|${e.end}|${e.style}|${e.text || e.body.replace(/\{[^}]*\}/g, '')}`;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const gone = new Set<Event>();
  const whole = new Set<Event>();
  for (const g of groups.values()) {
    if (g.length < 6) continue;
    g.forEach((e) => gone.add(e));
    whole.add(g[Math.floor(g.length / 2)]);
  }
  return signs.filter((e) => !gone.has(e) || whole.has(e)).map((e) => (whole.has(e) ? { ...e, line: e.line.replace(/\\clip\([^)]*\)/g, '') } : e));
}

// ───── WebVTT / SRT ─────
function readVtt(text: string): SubFile {
  const cues: SubCue[] = [];
  // STYLE and NOTE blocks have no time line and fall out by themselves.
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*([\d:.,]+)\s*-->\s*([\d:.,]+)(.*)$/.exec(lines[i]);
    if (!m) continue;
    const start = time(m[1]);
    const end = time(m[2]);
    const rows: string[] = [];
    for (let k = i + 1; k < lines.length && lines[k].trim() && !lines[k].includes('-->'); k++) rows.push(lines[k]);
    const raw = rows.join('\n');
    const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(raw)?.[1];
    const body = /(^|\})\s*m\s+-?\d+(\.\d+)?\s+-?\d+(\.\d+)?\s+[lbn]\s/.test(raw) ? '' : cueToText(raw); // a drawing left as text
    if (!(end > start) || !body) continue;
    const row = /\bline:(-?[\d.]+)(%?)/.exec(m[3]);
    const top = /\{\\an[789]\}/.test(raw) || (!!row && (row[2] ? Number(row[1]) < 40 : Number(row[1]) >= 0 && Number(row[1]) < 6));
    const said = voice ? { who: tidyName(cueToText(voice)), text: body } : captionName(body);
    cues.push({ start, end, text: said.text || body, ...(top ? { top: true } : {}), ...(said.who ? { who: said.who, ...(voice ? {} : { cap: true }) } : {}) });
  }
  return { cues: untangle(cues, false) };
}

// ───── Speech or sign? ─────
const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
/** Written like something on a screen: no sentence, just words with capitals. */
function looksLikeSign(t: string): boolean {
  const s = flat(t);
  if (/[.?!,…~♪][")”'’\]]*$/.test(s) && !/^[A-Z\d\s\p{P}]+$/u.test(s)) return false;
  if (/^[-–—"“'‘]/.test(s) || /["”—–-]$/.test(s)) return false;
  const words = s.split(' ').filter((w) => /\p{L}/u.test(w));
  if (!words.length) return true;
  const big = words.filter((w) => /^[^\p{L}]*\p{Lu}/u.test(w)).length;
  return big / words.length >= 0.6 || s === s.toUpperCase();
}
/** A menu may be this many short rows at the most when it can't be drawn in its place. */
export const SIGN_ROWS = 3;

/**
 * Joins what was cut into frames, drops copies, and (`known` = false: a file that doesn't say) finds the signs: text
 * that lies over other lines and isn't written like speech, or many lines that come and go together.
 */
function untangle(list: SubCue[], known: boolean): SubCue[] {
  const sorted = [...list].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: SubCue[] = [];
  // Moving text is one cue per frame; layers (glow, outline) are copies at the same moment.
  const open = new Map<string, SubCue>();
  for (const c of sorted) {
    const k = `${c.sign ? 1 : 0}${c.who ?? ''}${flat(c.text).toLowerCase()}`;
    const o = open.get(k);
    if (o && c.start <= o.end + 0.09) {
      o.end = Math.max(o.end, c.end);
      continue;
    }
    const n = { ...c };
    open.set(k, n);
    out.push(n);
  }
  const cues = out.filter((c) => c.end - c.start >= 0.12);
  if (known) return settle(cues);
  const longest = cues.reduce((m, c) => Math.max(m, Math.min(60, c.end - c.start)), 0);
  cues.forEach((c, i) => {
    let over = 0;
    let twins = 0;
    let spoken = 0;
    const look = (o: SubCue) => {
      const both = Math.min(c.end, o.end) - Math.max(c.start, o.start);
      if (both < 0.25 && both < (c.end - c.start) * 0.5) return;
      over++;
      if (Math.abs(o.start - c.start) < 0.12 && Math.abs(o.end - c.end) < 0.12) twins++;
      if (!looksLikeSign(o.text)) spoken++;
    };
    for (let k = i - 1; k >= 0 && cues[k].start > c.start - longest; k--) look(cues[k]);
    for (let k = i + 1; k < cues.length && cues[k].start < c.end; k++) look(cues[k]);
    const rows = c.text.split('\n').length;
    const written = looksLikeSign(c.text);
    if ((over && written) || rows > 4 || (twins >= 3 && over >= 3) || (over && spoken && c.end - c.start > 9)) c.sign = true;
  });
  return settle(cues);
}

/**
 * Lines that follow each other, made to follow cleanly: many files let one line run a moment into the next, or leave a
 * gap of a few frames, and then two lines flash up together or the text blinks. People who really talk at once keep
 * their time. Captions that roll ("a", then "a b") show the newer one alone.
 */
function settle(cues: SubCue[]): SubCue[] {
  for (const top of [false, true]) {
    const lane = cues.filter((c) => !c.sign && !!c.top === top);
    lane.forEach((a, i) => {
      const said = flat(a.text).toLowerCase();
      for (let k = i + 1; k < lane.length; k++) {
        const b = lane[k];
        const over = a.end - b.start;
        if (over < -0.16) break;
        if (b.start - a.start < 0.3 || b.end <= a.end) continue;
        const rolls = said.length > 3 && flat(b.text).toLowerCase().startsWith(said);
        if (rolls || over <= Math.min(0.4, (b.end - b.start) * 0.35)) {
          a.end = b.start;
          break;
        }
      }
    });
  }
  return cues;
}

/** The ASS file a download was made from travels inside its WebVTT, packed (subToVtt in electron/hls.ts and Hls.java). */
const INSIDE = /^NOTE lumina-ass\s+([A-Za-z0-9+/=]+)\s*$/m;

export async function readSubs(raw: string): Promise<SubFile> {
  let text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const packed = INSIDE.exec(text)?.[1];
  if (packed) {
    try {
      const bytes = Uint8Array.from(atob(packed), (c) => c.charCodeAt(0));
      text = (await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text()).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    } catch {
      /* the plain lines are still there */
    }
  }
  if (!text.trimStart().startsWith('WEBVTT') && (/^\[Script Info\]/im.test(text) || /^Dialogue:/m.test(text))) return readAss(text);
  return readVtt(text);
}

/** Lines that come inside the video stream, already read by hls.js. */
export const fromStream = (list: { start: number; end: number; text: string }[]): SubCue[] =>
  untangle(
    list.flatMap((c) => {
      const voice = /<v(?:\.[^\s>]*)?\s+([^>]+)>/i.exec(c.text)?.[1];
      const text = cueToText(c.text);
      if (!text) return [];
      const said = voice ? { who: tidyName(cueToText(voice)), text } : captionName(text);
      return [{ start: c.start, end: c.end, text: said.text || text, ...(said.who ? { who: said.who, ...(voice ? {} : { cap: true }) } : {}) }];
    }),
    false,
  );

/** What to show at `t`: speech at the bottom, speech at the top, and signs as short text. */
export function subsAt(cues: SubCue[], t: number): { text: string; top: string; signs: string; who?: SubCue[]; topWho?: SubCue[] } {
  const bottom: SubCue[] = [];
  const top: SubCue[] = [];
  const signs: SubCue[] = [];
  for (const c of cues) {
    if (c.start > t) break;
    if (c.end > t) (c.sign ? signs : c.top ? top : bottom).push(c);
  }
  /** More than five rows of text would cover the picture: the newest lines count. */
  const fit = (l: SubCue[], max: number) => {
    let n = Math.min(max, l.length);
    while (n > 1 && l.slice(-n).reduce((s, c) => s + c.text.split('\n').length, 0) > 5) n--;
    return n ? l.slice(-n) : [];
  };
  const low = fit(bottom, 3);
  const high = fit(top, 2);
  const rows = (l: SubCue[]) => l.map((c) => c.text).join('\n');
  const short = signs.map((c) => flat(c.text)).filter((x) => x.length > 1 && x.length < 90);
  return {
    // More than three people at once can't be read either: the newest lines count.
    text: rows(low),
    top: rows(high),
    who: low,
    topWho: high,
    signs: short.length > SIGN_ROWS ? `${short.slice(0, SIGN_ROWS).join('\n')} …` : short.join('\n'),
  };
}
