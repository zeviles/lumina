// Who says a line. Many subtitle files know it: ASS files name the actor of each line, WebVTT has <v Name>, captions
// for the hard of hearing write "EREN:" or "[Eren]" in front. A track without names borrows them from another track of
// the same video that has them, by the moment a line is spoken. When no file says it, src/voice/voices.ts recognises
// the voices.
import { fetchCast, type Person } from './people';
import type { SubCue } from './subCues';

export interface Speaker {
  /** As the file writes it: short, and what they are called in the show. */
  name: string;
  /** The whole name, when AniList knows who this is. */
  full?: string;
  color: string;
  face?: string;
  /** Recognised by the voice (src/voice/voices.ts): which voice, and whether there is some doubt. */
  teller?: number;
  maybe?: boolean;
}
export const COLORS = ['#ffd166', '#7ad7ff', '#ff9ec4', '#9cf0a8', '#c9b1ff', '#ffb38a', '#7ff0dc', '#f4a3ff', '#e6f07a', '#ff9b9b', '#a5c4ff', '#ffe0b0'];
const key = (t: string) => t.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** What stands in a file's actor column without being anybody. */
const NOBODY = /^(?:main|default|dialogue?|text|subs?|subtitles?|signs?|songs?|title|note|tl|ts|op|ed|top|italics?|alt|flashback|overlap|actor|name|ntp|unknown|none|caption|episode title|next ep(?:isode)?|lyrics?|karaoke|on ?screen|preview|music|warning|notice|today|tomorrow|yesterday|later|now|location|time|date|place|part|chapter|episode|vol(?:ume)?|to be continued|\d+|[a-z])(?: \d+)?$/i;
/** Heard, not a name: "[Sighs] Fine." */
const NOISE = /^(?:\S+ing|(?:.*\s)?(?:sighs?|laugh(?:s|ter)?|gasps?|screams?|cries|cry|sobs?|sniff(?:s|les?)?|groans?|grunts?|moans?|coughs?|yells?|shouts?|whispers?|chuckles?|giggles?|snickers?|scoffs?|gulps?|panting|pants|breathes?|exhales?|inhales?|yawns?|snores?|hums?|sings?|claps?|applause|cheers?|clears throat|bell|bells?|door|knocks?|thuds?|crash|explosion|phone|beeps?|silence|song|theme|japanese|english|french|german|chinese|spanish|korean|flashback|mutters?|stammers?|tuts?|howls?|roars?|growls?|barks?|meows?|purrs?|wails?|whimpers?|winces?|both|all|crowd noise|narration|on (?:tv|radio|phone)|quietly|loudly|angrily|softly|sarcastically))$/i;
/** A name as a file writes it, tidied; '' when it isn't one. */
export function tidyName(raw?: string): string {
  let t = (raw ?? '').replace(/[_]+/g, ' ').replace(/\s*[([](?:v\.?o\.?|os|off ?screen|thinking|thoughts?|narrat\w*|on phone|tv|radio|inner|mono(?:logue)?|cont\.?|flashback|whisper\w*|shout\w*)[^)\]]*[)\]]?/gi, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[-–—:\s]+|[-–—:\s]+$/g, '');
  if (!t || t.length > 32 || t.split(' ').length > 4 || NOBODY.test(t) || !/\p{L}{2}/u.test(t) || /[.!?,;=\\/<>{}]/.test(t.replace(/\b(?:Mr|Mrs|Ms|Dr|St|Jr)\./gi, ''))) return '';
  // "EREN" and "eren" read better as "Eren".
  if (t === t.toUpperCase() || t === t.toLowerCase()) t = t.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  return t;
}

/** Captions: "EREN: Run!", "[Eren] Run!", "(Eren) Run!". Sounds ("[door slams]") stay as they are. */
export function captionName(text: string): { who?: string; text: string } {
  const caps = /^\s*[-–]?\s*(\p{Lu}[\p{Lu}\p{N} .'’-]{1,28})(?:\s*\([^)]*\))?:\s+(?=\S)/u.exec(text);
  const box = /^\s*[-–]?\s*[[(](\p{Lu}[\p{L}\p{N} .'’-]{1,28})[\])]:?\s+(?=[\p{L}"“¿¡.…-])/u.exec(text);
  const m = caps ?? box;
  // "[Door slams] Run!": two words or more in a box are only a name when each has a capital.
  if (!m || (!caps && !m[1].trim().split(/\s+/).every((w) => /^\p{Lu}/u.test(w)))) return { text };
  const who = NOISE.test(m[1].trim()) && !/^(?:both|all)$/i.test(m[1].trim()) ? '' : tidyName(m[1]);
  return who ? { who, text: text.slice(m[0].length).trim() } : { text };
}

/** In a file a name counts when at least two people have one and they aren't a handful of notes to the translator. */
export function namesHold(cues: SubCue[]): boolean {
  const speech = cues.filter((c) => !c.sign);
  const named = speech.filter((c) => c.who);
  return named.length >= 6 && named.length >= speech.length * 0.12 && new Set(named.map((c) => key(c.who!))).size >= 2;
}

/** Tracks without names get them from the best track that has some, when both were timed to the same video. */
export function lendNames<T extends { cues?: SubCue[] }>(tracks: T[]): T[] {
  const giver = tracks.filter((t) => t.cues && namesHold(t.cues)).sort((a, b) => b.cues!.filter((c) => c.who).length - a.cues!.filter((c) => c.who).length)[0];
  // Too few names to go by: captions get back what stood in front of the line.
  if (!giver) return tracks.map((t) => (t.cues?.some((c) => c.who) ? { ...t, cues: t.cues.map(({ who, cap, ...c }) => (cap ? { ...c, text: `${who}: ${c.text}` } : c)) } : t));
  const from = giver.cues!.filter((c) => !c.sign);
  return tracks.map((t) => {
    if (!t.cues || t === giver || namesHold(t.cues)) return t;
    const speech = t.cues.filter((c) => !c.sign);
    const near = (c: SubCue) => from.filter((g) => g.start < c.end && g.end > c.start).map((g) => ({ g, share: (Math.min(c.end, g.end) - Math.max(c.start, g.start)) / Math.max(c.end - c.start, g.end - g.start) }));
    const fits = new Map<SubCue, string | undefined>();
    let same = 0;
    for (const c of speech) {
      const good = near(c).filter((x) => x.share >= 0.7);
      if (good.length) same++;
      // Two people at that moment: whose line this is can't be told.
      if (new Set(good.map((x) => x.g.who)).size === 1) fits.set(c, good[0].g.who);
    }
    if (speech.length < 10 || same < speech.length * 0.6) return t;
    return { ...t, cues: t.cues.map((c) => (fits.get(c) ? { ...c, who: fits.get(c) } : c)) };
  });
}

/** Everybody in the show, as AniList lists them. */
export async function wholeCast(mediaId: number): Promise<Person[]> {
  const pages = [await fetchCast(mediaId)];
  if (pages[0].characters.pageInfo.hasNextPage) pages.push(await fetchCast(mediaId, 2).catch(() => pages[0]));
  return [...new Map(pages.flatMap((p) => p.characters.edges).map((e) => [e.node.id, e.node])).values()];
}
export const faceOf = (p: Person) => (p.image?.large && !/default\.(?:jpg|png)/.test(p.image.large) ? p.image.large : undefined);
/** What others call somebody: every part of the name, and nicknames of one word. */
export function callsOf(p: Person): string[] {
  const parts = p.name.full.split(/[\s.]+/);
  const more = (p.name.alternative ?? []).filter((a): a is string => !!a && !/\s/.test(a.trim()) && /^\p{Lu}[\p{L}'’-]+$/u.test(a.trim()));
  return [...new Set([...parts, ...more].map((w) => w.replace(/[^\p{L}\p{N}'’-]/gu, '')))].filter((w) => w.length > 2 || (w.length === 2 && parts.length === 1)).filter((w) => !/^(?:the|von|van|del?|of|and|san|kun|chan|sama|sensei|senpai|narrator|mother|father|girl|boy|man|woman|captain|king|queen|doctor|teacher)$/i.test(w));
}

/** Everyone a file names, with a colour each (who speaks most first) and the character AniList has for them. */
export async function meetSpeakers(cues: SubCue[], mediaId: number): Promise<Map<string, Speaker>> {
  const out = plainSpeakers(cues);
  if (mediaId <= 0 || !out.size) return out;
  const cast = await wholeCast(mediaId);
  for (const [k, s] of out) {
    const who = key(s.name);
    const words = (n: string) => key(n).split(' ');
    const whole = cast.filter((c) => key(c.name.full) === who || words(c.name.full).slice().sort().join(' ') === who.split(' ').sort().join(' '));
    // A first or last name alone, when only one of them has it.
    const part = whole.length ? whole : cast.filter((c) => who.split(' ').every((w) => w.length > 1 && words(c.name.full).includes(w)));
    if (part.length !== 1) continue;
    out.set(k, { ...s, full: part[0].name.full, face: faceOf(part[0]) });
  }
  return out;
}
export function plainSpeakers(cues: SubCue[]): Map<string, Speaker> {
  const n = new Map<string, { name: string; n: number }>();
  for (const c of cues) if (c.who && !c.sign) n.set(key(c.who), { name: c.who, n: (n.get(key(c.who))?.n ?? 0) + 1 });
  return new Map([...n].sort((a, b) => b[1].n - a[1].n).map(([k, x], i) => [k, { name: x.name, color: COLORS[i % COLORS.length] }]));
}
export const speakerKey = key;
/** "[door slams]", "(gasps)", "♪": heard, not said. */
export const isSound = (t: string) => /^\s*(?:[-–]\s*)?(?:\[[^\]]*\]|\([^)]*\)|[♪♫].*)\s*$/su.test(t);
