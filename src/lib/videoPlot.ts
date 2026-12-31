// What a video says its anime is about, when nothing says what it is called: "he forgets her every Monday", "reborn as the
// villainess". AniList keeps the themes of every show with how strongly each applies; the ones with all of them come first.
// These are guesses, never more (lib/videoTitles.ts shows them as such).
import type { MediaKind } from '../state';
import { CARD_FIELDS, gqlSoon, kindToType, type Media } from './anilist';
import { mainTitle, showName } from './titleMatch';

/** A theme as AniList calls it, and how people say it. */
const THEMES: [string, RegExp][] = [
  ['Assassins', /\bassassins?\b|\bhit ?m[ae]n\b/i],
  ['Reincarnation', /\bre-?incarnat\w*|\breborn\b|\bre-?birth\b/i],
  ['Isekai', /\bisekai\b|\b(?:another|different|other|new) world\b|\bsummoned\b/i],
  ['Villainess', /\bvillainess(?:es)?\b/i],
  ['Vampire', /\bvampires?\b/i],
  ['Demons', /\bdemons?\b|\bdevils?\b/i],
  ['Zombie', /\bzombies?\b|\bundead\b/i],
  ['Ghost', /\bghosts?\b|\bspirits?\b/i],
  ['Witch', /\bwitch(?:es)?\b/i],
  ['Dragons', /\bdragons?\b/i],
  ['Elf', /\bel(?:f|ves)\b/i],
  ['Gods', /\bgods?(?:dess(?:es)?)?\b(?! ?(?:tier|damn|bless|level|mode))/i],
  ['Ninja', /\bninjas?\b|\bshinobi\b/i],
  ['Samurai', /\bsamurai\b|\bronin\b/i],
  ['Pirates', /\bpirates?\b/i],
  ['Vikings', /\bvikings?\b/i],
  ['Mafia', /\bmafia\b/i],
  ['Yakuza', /\byakuza\b/i],
  ['Espionage', /\bsp(?:y|ies)\b|\bsecret agents?\b/i],
  ['Detective', /\bdetectives?\b/i],
  ['Delinquents', /\bdelinquents?\b/i],
  ['Death Game', /\bdeath ?games?\b|\b(?:deadly|survival|killing) games?\b/i],
  ['Battle Royale', /\bbattle royale\b/i],
  ['Gambling', /\bgambl\w+|\bbetting\b/i],
  ['Time Loop', /\btime ?loops?\b|\bsame day\b.*\b(?:again|over)\b|\bdies? (?:again|over)\b/i],
  ['Time Manipulation', /\btime ?travel\w*|\b(?:back|goes|went|going|sent) in(?:to)? (?:time|the past)\b|\bto the past\b/i],
  ['Post-Apocalyptic', /\b(?:post-?)?apocaly\w+|\bend of the world\b|\bworld (?:has )?ended\b/i],
  ['Dystopian', /\bdystopia\w*/i],
  ['Virtual World', /\bvrmmo\w*|\bvirtual (?:world|reality)\b|\b(?:trapped|stuck) in (?:a|the) (?:video ?)?game\b/i],
  ['Dungeon', /\bdungeons?\b/i],
  ['Artificial Intelligence', /\bA\.?I\.? (?:girl|robot|idol|singer)\b|\bandroids?\b(?! ?(?:phone|app))|\bartificial intelligence\b/i],
  ['Aliens', /\baliens?\b/i],
  ['Idol', /\bidols?\b/i],
  ['Band', /\b(?:rock |girl |music )?bands?\b/i],
  ['Classical Music', /\bpian(?:o|ist)\b|\bviolin(?:ist)?\b|\borchestra\b/i],
  ['Amnesia', /\bamnesia\b|\b(?:loses?|lost|losing|no|her|his) memor(?:y|ies)\b|\bforgets?\b.*\b(?:every|him|her|you)\b/i],
  ['Fake Relationship', /\bfake (?:dating|couple|relationship|marriage|girlfriend|boyfriend|family|lovers?)\b|\bpretend(?:s|ing)? to (?:date|be (?:a couple|dating|lovers|married))\b/i],
  ['Marriage', /\bmarri(?:ed|age|es)\b|\bhusband\b|\bwife\b/i],
  ['Love Triangle', /\blove triangle\b/i],
  ['Female Harem', /\bharem\b/i],
  ['Tsundere', /\btsundere\b/i],
  ['Yandere', /\byandere\b/i],
  ['Gyaru', /\bgyaru\b|\bgal\b/i],
  ['Maids', /\bmaids?\b/i],
  ['Revenge', /\brevenge\b|\baveng\w+|\bvengeance\b/i],
  ['Bullying', /\bbull(?:y|ied|ying|ies)\b/i],
  ['Suicide', /\bsuicid\w+/i],
  ['Cooking', /\bcook(?:s|ing)?\b|\bchefs?\b/i],
  ['Food', /\bfood\b|\brestaurant\b/i],
  ['Medicine', /\bdoctors?\b|\bpoisons?\b|\bapothecary\b|\bmedicines?\b/i],
  ['Volleyball', /\bvolley ?ball\b/i],
  ['Basketball', /\bbasket ?ball\b/i],
  ['Football', /\bsoccer\b|\bfootball\b|\bstriker\b/i],
  ['Baseball', /\bbase ?ball\b/i],
  ['Boxing', /\bbox(?:er|ing)\b/i],
  ['Swimming', /\bswim\w*/i],
  ['Cycling', /\bcycl(?:ing|ist)\b/i],
  ['Table Tennis', /\bping ?pong\b|\btable tennis\b/i],
  ['Cars', /\bstreet rac\w+|\bdrift(?:ing)?\b/i],
  ['Military', /\bmilitary\b|\bsoldiers?\b|\barmy\b/i],
  ['Police', /\bpolice\b|\bcops?\b/i],
  ['Body Swapping', /\b(?:swap|switch)\w* bodies\b|\bbody ?swap\w*/i],
  ['Exorcism', /\bexorcis\w+/i],
  ['Kaiju', /\bkaiju\b/i],
  ['Super Power', /\bsuper ?powers?\b|\bquirks?\b/i],
  ['Superhero', /\bsuper ?hero(?:es)?\b/i],
  ['Exiled', /\b(?:kicked|thrown) out\b|\bexiled\b|\bbanished\b/i],
  ['Anti-Hero', /\bevil\b.*\b(?:mc|protagonist|main character)\b|\b(?:mc|protagonist|main character)\b.*\b(?:evil|villain|manipulat\w+)\b|\banti-?hero\b/i],
  ['Cohabitation', /\bliv(?:e|es|ing) (?:together|with (?:a|his|her))\b|\broom ?mates?\b/i],
  ['Parenthood', /\bsingle (?:dad|father|mom|mother)\b|\badopt\w*\b/i],
  ['Office', /\boffice\b|\bco-?workers?\b|\bsalary ?m[ae]n\b/i],
  ['Prison', /\bprison(?:ers?)?\b|\bjail\b/i],
  ['Cyberpunk', /\bcyberpunk\b/i],
  ['Yuri', /\byuri\b|\bgirls'? love\b/i],
  ["Boys' Love", /\bboys'? love\b|\byaoi\b/i],
];
// (Cooking is "Food" there.)
const CALLED: Record<string, string> = { Cooking: 'Food' };

/** The themes a text names, those named first first. */
export function themesIn(text: string): string[] {
  const t = text.replace(/#(?=\p{L})/gu, ' ');
  return [...new Set(THEMES.map(([n, re]) => [CALLED[n] ?? n, t.search(re)] as const).filter(([, at]) => at >= 0).sort((a, b) => a[1] - b[1]).map(([n]) => n))].slice(0, 5);
}

type Tagged = Media & { tags?: { name: string; rank?: number }[] };
/** The shows these themes fit best; one question, and only for two themes or more (one alone fits hundreds). */
export async function byThemes(themes: string[], kind: MediaKind): Promise<{ media: Media; fits: string[] }[]> {
  if (themes.length < 2) return [];
  const [a, ...rest] = themes;
  const q = `query ($a: String, $rest: [String]) { Page(perPage: 40) { media(type: ${kindToType(kind)}, tag: $a, tag_in: $rest, minimumTagRank: 40, format_not: NOVEL, isAdult: false, sort: POPULARITY_DESC) { ${CARD_FIELDS} } } }`;
  const got = ((await gqlSoon<{ Page: { media: Tagged[] } }>(q, { a, rest })).Page.media ?? []).map((m) => {
    const has = themes.map((t) => ({ t, rank: m.tags?.find((x) => x.name === t)?.rank ?? 0 })).filter((x) => x.rank >= 40);
    return { media: m as Media, fits: has.map((x) => x.t), w: has.reduce((s, x) => s + x.rank / 100, 0) + Math.log10((m.popularity ?? 0) + 1) * 0.12 };
  });
  // One of each show, its first season.
  const best = new Map<string, (typeof got)[number]>();
  for (const x of got.filter((x) => x.fits.length >= 2).sort((x, y) => y.w - x.w)) {
    const k = showName(mainTitle(x.media.title.romaji ?? x.media.title.english ?? '')).toLowerCase();
    const had = best.get(k);
    if (!had) best.set(k, x);
    else if ((x.media.seasonYear ?? 9999) < (had.media.seasonYear ?? 9999) && x.media.format === 'TV') best.set(k, { ...x, w: had.w });
  }
  return [...best.values()].sort((x, y) => y.w - x.w).slice(0, 5);
}
