// Subtitle tracks with honest names: the language (read from the source's code or label, and checked against
// the subtitle text itself, since sources mislabel tracks), plus what kind of track it is (Signs & Songs, SDH…),
// without site tags, file names or "Subtitle 1". Two tracks of one language get numbered.

/** Language codes Lumina recognises in labels and URLs: ISO 639-1, 639-2 and common names. */
const ALIASES: Record<string, string> = {
  english: 'en', eng: 'en', en: 'en',
  spanish: 'es', español: 'es', espanol: 'es', spa: 'es', es: 'es', castellano: 'es', latino: 'es-419',
  portuguese: 'pt', português: 'pt', portugues: 'pt', por: 'pt', pt: 'pt', brazilian: 'pt-BR', brasil: 'pt-BR', brazil: 'pt-BR',
  french: 'fr', français: 'fr', francais: 'fr', fre: 'fr', fra: 'fr', fr: 'fr',
  german: 'de', deutsch: 'de', ger: 'de', deu: 'de', de: 'de',
  italian: 'it', italiano: 'it', ita: 'it', it: 'it',
  russian: 'ru', русский: 'ru', rus: 'ru', ru: 'ru',
  arabic: 'ar', العربية: 'ar', ara: 'ar', ar: 'ar',
  japanese: 'ja', 日本語: 'ja', jpn: 'ja', ja: 'ja', jp: 'ja',
  chinese: 'zh', 中文: 'zh', chi: 'zh', zho: 'zh', zh: 'zh', 简体中文: 'zh-Hans', 繁體中文: 'zh-Hant',
  korean: 'ko', 한국어: 'ko', kor: 'ko', ko: 'ko',
  indonesian: 'id', indonesia: 'id', ind: 'id', id: 'id',
  malay: 'ms', melayu: 'ms', may: 'ms', msa: 'ms', ms: 'ms',
  thai: 'th', ไทย: 'th', tha: 'th', th: 'th',
  vietnamese: 'vi', 'tiếng việt': 'vi', vie: 'vi', vi: 'vi',
  turkish: 'tr', türkçe: 'tr', turkce: 'tr', tur: 'tr', tr: 'tr',
  polish: 'pl', polski: 'pl', pol: 'pl', pl: 'pl',
  dutch: 'nl', nederlands: 'nl', dut: 'nl', nld: 'nl', nl: 'nl',
  hindi: 'hi', हिन्दी: 'hi', hin: 'hi', hi: 'hi',
  hebrew: 'he', heb: 'he', he: 'he',
  greek: 'el', gre: 'el', ell: 'el', el: 'el',
  swedish: 'sv', swe: 'sv', sv: 'sv',
  norwegian: 'no', nor: 'no', no: 'no', nb: 'no',
  danish: 'da', dan: 'da', da: 'da',
  finnish: 'fi', fin: 'fi', fi: 'fi',
  czech: 'cs', cze: 'cs', ces: 'cs', cs: 'cs',
  hungarian: 'hu', hun: 'hu', hu: 'hu',
  romanian: 'ro', rum: 'ro', ron: 'ro', ro: 'ro',
  ukrainian: 'uk', ukr: 'uk', uk: 'uk',
  bulgarian: 'bg', bul: 'bg', bg: 'bg',
  persian: 'fa', farsi: 'fa', per: 'fa', fas: 'fa', fa: 'fa',
  tagalog: 'tl', filipino: 'tl', fil: 'tl', tl: 'tl',
  bengali: 'bn', ben: 'bn', bn: 'bn',
  tamil: 'ta', tam: 'ta', ta: 'ta',
  telugu: 'te', tel: 'te', te: 'te',
  urdu: 'ur', urd: 'ur', ur: 'ur',
};

/** Words that describe the kind of track, kept in the name. */
const KINDS: [RegExp, string][] = [
  [/\b(signs?\s*(&|and|\/)?\s*songs?|s\s*&\s*s)\b/i, 'Signs & Songs'],
  [/\bsigns?\b/i, 'Signs'],
  [/\bsongs?\b/i, 'Songs'],
  [/\bforced\b/i, 'Forced'],
  [/\b(sdh|cc|closed captions?|hearing impaired|hi)\b/i, 'SDH'],
  [/\bdub(bed|titles?|s)?\b/i, 'Dub'],
  [/\b(full|dialogue)\b/i, 'Full'],
  [/\b(latin america|latam|latino|es-419)\b/i, 'Latin America'],
  [/\b(brazil(ian)?|brasil|pt-br)\b/i, 'Brazil'],
  [/\b(european|portugal|pt-pt)\b/i, 'Portugal'],
  [/\b(spain|españa|castellano|es-es)\b/i, 'Spain'],
  [/\b(simplified|zh-hans|zh-cn)\b/i, 'Simplified'],
  [/\b(traditional|zh-hant|zh-tw|zh-hk)\b/i, 'Traditional'],
  [/\b(machine|auto(-|\s)?generated|ai)\b/i, 'Auto'],
];

const names = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    return null;
  }
})();
const nameOf = (code: string) => {
  const base = code.split('-')[0];
  try {
    return names?.of(base) ?? base;
  } catch {
    return base;
  }
};

/** Regions that change what a reader gets: Brazilian vs European Portuguese, Latin American Spanish, Chinese scripts. */
function withRegion(code: string, region?: string) {
  const r = (region ?? '').toLowerCase();
  if (!r || code.includes('-')) return code;
  if (code === 'pt' && r === 'br') return 'pt-BR';
  if (code === 'es' && /^(419|mx|la|lat|ar|co|cl|us)$/.test(r)) return 'es-419';
  if (code === 'zh' && /^(cn|sg|hans|chs)$/.test(r)) return 'zh-Hans';
  if (code === 'zh' && /^(tw|hk|mo|hant|cht)$/.test(r)) return 'zh-Hant';
  return code;
}

/** The language code a source's `lang` / label / URL stands for, if any. */
export function langCode(...hints: (string | undefined)[]): string | undefined {
  for (const h of hints) {
    if (!h) continue;
    const t = h.toLowerCase().normalize('NFKC');
    const tag = /^([a-z]{2,3})(?:[-_]([a-z0-9]{2,4}))?$/i.exec(t.trim());
    if (tag && ALIASES[tag[1]]) return withRegion(ALIASES[tag[1]], tag[2]);
    const words = t.split(/[^\p{L}]+/u).filter(Boolean);
    // Full names anywhere ("English [CR]"); short codes only in short hints ("eng-2", "pt br"), where "it" or
    // "no" can't be ordinary words.
    for (const word of words) if (word.length > 3 && ALIASES[word]) return ALIASES[word];
    if (words.length <= 2) for (const word of words) if (ALIASES[word]) return withRegion(ALIASES[word], words[1]);
  }
  return undefined;
}

// ───── Which language is this text in? A quick check on common words and scripts, to catch mislabelled tracks.
const STOP: Record<string, string[]> = {
  en: ['the', 'you', 'and', 'what', 'is', 'to', 'it', 'that', 'this', 'are', 'have', "don't", 'i', 'we', 'my'],
  es: ['que', 'el', 'de', 'no', 'la', 'es', 'y', 'qué', 'en', 'lo', 'los', 'por', 'pero', 'está', 'eso'],
  pt: ['que', 'não', 'você', 'de', 'é', 'o', 'a', 'eu', 'um', 'uma', 'isso', 'está', 'para', 'com', 'mas'],
  fr: ['le', 'la', 'je', 'de', 'est', 'pas', 'vous', 'que', 'tu', 'les', 'et', 'un', "c'est", 'ce', 'il'],
  de: ['ich', 'die', 'der', 'und', 'nicht', 'du', 'das', 'ist', 'es', 'sie', 'wir', 'zu', 'was', 'ein', 'mit'],
  it: ['che', 'non', 'di', 'il', 'è', 'la', 'un', 'io', 'per', 'sono', 'mi', 'ma', 'cosa', 'questo', 'ti'],
  id: ['yang', 'aku', 'kau', 'ini', 'itu', 'tidak', 'apa', 'dan', 'kita', 'kamu', 'akan', 'ada', 'di', 'dia', 'saya'],
  tr: ['bir', 've', 'bu', 'ne', 'ben', 'sen', 'değil', 'mi', 'için', 'çok', 'da', 'de', 'o', 'var', 'şey'],
  vi: ['không', 'là', 'của', 'tôi', 'có', 'và', 'được', 'một', 'này', 'cậu', 'người', 'đi', 'gì', 'với', 'anh'],
  pl: ['nie', 'to', 'się', 'jest', 'że', 'co', 'na', 'w', 'jak', 'ja', 'tak', 'ale', 'mnie', 'czy', 'ty'],
  nl: ['de', 'het', 'een', 'ik', 'niet', 'je', 'is', 'dat', 'en', 'wat', 'van', 'we', 'zijn', 'maar', 'hij'],
};
const SCRIPTS: [RegExp, string][] = [
  [/[぀-ヿ]/g, 'ja'],
  [/[가-힯]/g, 'ko'],
  [/[一-鿿]/g, 'zh'],
  [/[؀-ۿ]/g, 'ar'],
  [/[Ѐ-ӿ]/g, 'ru'],
  [/[฀-๿]/g, 'th'],
  [/[֐-׿]/g, 'he'],
  [/[ऀ-ॿ]/g, 'hi'],
  [/[Ͱ-Ͽ]/g, 'el'],
];

/** Languages that share a script, told apart by letters only one of them uses. Undefined when none stands out. */
function withinScript(code: string, text: string, letters: number): string | undefined {
  const share = (re: RegExp) => (text.match(re) ?? []).length / letters;
  if (code === 'ru') {
    if (share(/[іїєґ]/gi) > 0.01) return share(/[ыэёў]/gi) > 0.01 ? undefined : 'uk'; // both: Belarusian
    return share(/[ыэё]/gi) > 0.005 && share(/[әғқңөұүһ]/gi) < 0.005 ? 'ru' : undefined;
  }
  if (code === 'ar') {
    if (share(/[ٹڈڑںےہ]/g) > 0.02) return 'ur';
    return share(/[پچژگی]/g) > 0.02 ? 'fa' : 'ar';
  }
  return code;
}

/** The language of this subtitle text, when the text makes it clear; else undefined. */
export function detectLang(vtt: string): string | undefined {
  const text = vtt
    .replace(/^WEBVTT.*$/m, '')
    .replace(/^\d+$/gm, '')
    .replace(/^.*-->.*$/gm, '')
    .replace(/<[^>]+>|\{[^}]*\}/g, '')
    .slice(0, 20_000);
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (letters < 200) return undefined;
  // Japanese has kana; Chinese has Han without kana.
  let best: [string, number] = ['', 0];
  for (const [re, code] of SCRIPTS) {
    const n = (text.match(re) ?? []).length;
    if (n > best[1]) best = [code, n];
  }
  if (best[1] > letters * 0.3) return best[0] === 'zh' && (text.match(/[぀-ヿ]/g) ?? []).length > best[1] * 0.05 ? 'ja' : withinScript(best[0], text, letters);
  const words = text.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean);
  if (words.length < 60) return undefined;
  const counts = new Map<string, number>();
  for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
  const scores = Object.entries(STOP)
    .map(([code, list]) => [code, list.reduce((n, w) => n + (counts.get(w) ?? 0), 0) / words.length] as const)
    .sort((a, b) => b[1] - a[1]);
  const [top, second] = scores;
  // Clear winner only: a fifth of the words are its common ones, well ahead of the next language.
  return top[1] > 0.12 && top[1] > second[1] * 1.6 ? top[0] : undefined;
}

export interface NamedSub {
  label: string;
  lang?: string;
}

/**
 * Clean names for a list of tracks. `detected` is the language read from each track's text (when known): it
 * wins over the source's label when they disagree.
 */
export function nameTracks<T extends { label?: string; lang?: string; url?: string }>(list: T[], detected: (string | undefined)[] = []): (T & NamedSub)[] {
  const named = list.map((s, i) => {
    const raw = `${s.label ?? ''}`.trim();
    const claimed = langCode(s.lang, raw, s.url?.split(/[?#]/)[0].split('/').pop()?.replace(/\.[a-z0-9]+$/i, ''));
    // Malay and Indonesian share their common words: the text can't correct a track that says it's Malay.
    const seen = detected[i] === 'id' && claimed === 'ms' ? undefined : detected[i];
    // Same base language: keep the source's (it may carry a region). Different: the text is right.
    const code = seen && (!claimed || claimed.split('-')[0] !== seen) ? seen : claimed;
    const extras: string[] = [];
    const all = `${raw} ${s.lang ?? ''} ${code ?? ''}`;
    // "hi" is hearing impaired in a label, but also the code for Hindi.
    const info = claimed === 'hi' || code === 'hi' ? all.replace(/\bhi\b/gi, ' ') : all;
    for (const [re, word] of KINDS) {
      if (!re.test(info) || extras.includes(word)) continue;
      if (word === 'Signs' || word === 'Songs') if (extras.includes('Signs & Songs')) continue;
      extras.push(word);
    }
    let label: string;
    if (code) label = nameOf(code) + (extras.length ? ` · ${extras.join(', ')}` : '');
    else {
      // Unknown language: the source's own words, without site tags and numbering.
      const clean = raw
        .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
        .replace(/\b(subtitles?|subs?|track|default|caption)\b\s*\d*/gi, ' ')
        .replace(/\.(vtt|srt|ass|ssa)$/i, '')
        .replace(/[\s\-_:|]+/g, ' ')
        .trim();
      label = clean && !/^\d+$/.test(clean) && !/^https?:/i.test(clean) ? clean : 'Unknown language';
    }
    return { ...s, label, lang: code ?? s.lang };
  });
  // English first, then by name; numbered when two read the same.
  const order = named.map((s, i) => ({ s, i })).sort((a, b) => Number(b.s.lang?.startsWith('en') ?? false) - Number(a.s.lang?.startsWith('en') ?? false) || a.s.label.localeCompare(b.s.label) || a.i - b.i);
  const total = new Map<string, number>();
  for (const { s } of order) total.set(s.label, (total.get(s.label) ?? 0) + 1);
  const seenCount = new Map<string, number>();
  return order.map(({ s }) => {
    if ((total.get(s.label) ?? 0) < 2) return s;
    const n = (seenCount.get(s.label) ?? 0) + 1;
    seenCount.set(s.label, n);
    return { ...s, label: `${s.label} ${n}` };
  });
}

/** Subtitle cue text as plain text: tags and ASS codes removed, HTML entities turned back into characters. */
export function cueToText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/\\N/gi, '\n')
    .replace(/\\h/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|lrm|rlm);/gi, (_, e: string) => {
      const k = e.toLowerCase();
      if (k[0] === '#') {
        const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
      }
      return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '' } as Record<string, string>)[k] ?? '';
    })
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}
