// Sub or Dub: what a video is, whatever the extension calls it. Every stream list from every extension goes
// through here, so new extensions need nothing special.
import type { Audio, ExtStream, StreamAudio } from '../types';

const DUAL = /(?<![a-z])(?:dual|multi)[ ._-]?audio(?![a-z])|(?<![a-z])sub(?:bed)? ?[&+/] ?dub(?:bed)?(?![a-z])|(?<![a-z])dub(?:bed)? ?[&+/] ?sub(?:bed)?(?![a-z])/;
const DUB = /(?<![a-z])(?:eng(?:lish)?[ ._-]?)?dub(?:s|bed)?(?![a-z])|(?<![a-z])english audio(?![a-z])/;
const SUB = /(?<![a-z])(?:hard|soft|h|s|v)?[ ._-]?sub(?:s|bed|title[sd]?)?(?![a-z])|(?<![a-z])(?:raw|japanese audio)(?![a-z])/;

/** The audio a label names ("HD-1 - Dub - 1080p", "HardSub 720p", "Dual Audio"), or undefined when it doesn't say. */
export function labelAudio(text?: string | null): StreamAudio | undefined {
  const q = (text ?? '').toLowerCase();
  if (DUAL.test(q)) return 'dual';
  if (DUB.test(q)) return 'dub';
  if (SUB.test(q)) return 'sub';
  return undefined;
}

/** A title that is the dubbed entry: "… (Dub)", "… - Dub", "… English Dubbed". */
export const isDubTitle = (t?: string | null) => /[([]\s*(eng(lish)?\s*)?dub(bed)?\s*[)\]]|\bdub(bed)?\b/i.test(t ?? '');

/** Fills in and tidies the audio of every stream. */
export function labelStreams(list: ExtStream[] | null | undefined): ExtStream[] {
  return (list ?? []).filter((s) => s && typeof s.url === 'string' && s.url).map((s) => {
    const given = String(s.audio ?? '').toLowerCase();
    const audio = given === 'sub' || given === 'dub' || given === 'dual' ? (given as StreamAudio) : (labelAudio(given) ?? labelAudio(s.quality));
    return audio === s.audio ? s : { ...s, audio };
  });
}

export const matchesAudio = (s: ExtStream, audio: Audio) => s.audio === audio || s.audio === 'dual';

export interface AudioSplit {
  /** Streams in the audio asked for. */
  ok: ExtStream[];
  /** Streams that don't say which audio they have (only possible for Dub: an unlabelled stream counts as Sub). */
  unknown: ExtStream[];
}
/**
 * Splits a stream list by the audio asked for. `titles` are the names of the entry and the episode it came from:
 * a stream without a label from a "(Dub)" entry is a dub, and any other unlabelled stream is taken for a sub.
 */
export function splitAudio(list: ExtStream[], audio: Audio, titles: (string | null | undefined)[] = [], epAudio?: Audio[]): AudioSplit {
  const dubEntry = titles.some(isDubTitle) || (!!epAudio?.length && epAudio.every((a) => a === 'dub'));
  const ok: ExtStream[] = [];
  const unknown: ExtStream[] = [];
  for (const s of list) {
    if (s.audio) {
      if (matchesAudio(s, audio)) ok.push(s);
    } else if (dubEntry) {
      if (audio === 'dub') ok.push(s);
    } else if (audio === 'sub') ok.push(s);
    else unknown.push(s);
  }
  return { ok, unknown };
}

/** The height a quality label names: "HD-1 - Dub - 1080p" → 1080, "4K" → 2160, "1920x1080" → 1080; 0 = not said. */
export function qualityNum(q?: string): number {
  const s = (q ?? '').toLowerCase();
  const p = /(?<!\d)(\d{3,4})\s?p(?![a-z])/.exec(s) ?? /\d{3,4}\s?[x×]\s?(\d{3,4})(?!\d)/.exec(s) ?? /(?<!\d)(2160|1440|1080|720|576|540|480|360|240)(?!\d)/.exec(s);
  if (p) return Number(p[1]);
  if (/(?<![a-z0-9])(4k|uhd)(?![a-z0-9])/.test(s)) return 2160;
  if (/(?<![a-z0-9])(2k|qhd)(?![a-z0-9])/.test(s)) return 1440;
  if (/(?<![a-z0-9])(fhd|full ?hd)(?![a-z0-9])/.test(s)) return 1080;
  // "HD-1" and "HD 2" are server names, not a quality.
  if (/(?<![a-z0-9])hd(?![a-z0-9]|[ -]?\d)/.test(s)) return 720;
  if (/(?<![a-z0-9])sd(?![a-z0-9]|[ -]?\d)/.test(s)) return 480;
  return 0;
}
