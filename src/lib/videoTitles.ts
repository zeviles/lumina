// Which anime or manga is a TikTok, YouTube or Instagram video about? Read from its caption, hashtags and description.
//
// Hashtags have no spaces ("#vinlandsaga"), which AniList's search can't read. So names are compared with everything
// but letters and digits taken out: against the most popular shows (one request, kept a week), Lumina's list of new
// ones, and Kitsu for the rest. Names written out are looked up on AniList. Every page of a question counts towards
// AniList's 30 a minute, so what this device already knows goes first and each step asks as little as it can.
//
// No false names: a name is only `sure` when the video names it (caption, speech, text on screen), its maker says it,
// several people answer with it in the comments, or several scenes match. One comment, one scene that looks alike, an
// everyday word or a show it is compared with is never enough. Only one sure name, with nothing against it, is saved
// without asking (lib/share.ts).
import type { MediaKind } from '../state';
import { aniReady, CARD_FIELDS, gql, gqlSoon, isManga, kindToType, seenMedia, type Media } from './anilist';
import { kitsuByIds } from './kitsu';
import { kitsuIds } from './smartSearch';
import { titleIndex } from './titleIndex';
import { byThemes, themesIn } from './videoPlot';
import { byCharacters, bySurname, castOf, familiar, namedIn, ranked, readyCast, songIn, type Cast } from './videoCast';
import { mainTitle, namesOf, showName } from './titleMatch';
import { asksName, scenesAgree, standsOut, worthMention, type Comment, type Faces, type Scene } from './videoClues';

export interface VideoText {
  /** What the maker wrote: the title or caption, and anything shared along with the link. */
  caption: string;
  /** Less to go by: a long description, often about the whole channel. (Tags only search engines see are left out: they
   * name whatever is popular.) */
  extra: string;
  /** Text the maker put on the video. */
  shown?: string[];
  /** Its cover picture. */
  cover?: string;
  /** The music in it, as the site says. */
  song?: { title: string; by: string };
}
export interface FoundTitle {
  media: Media;
  sure: boolean;
  /** What speaks for it, in words. */
  why: string[];
  /** Seconds into the video at which a scene of it was recognised. */
  at?: number;
  /** Too little for a "could be": shown under its own heading, only when nothing is certain. Never saved without asking. */
  guess?: boolean;
}

/** Everything found out about a video besides its caption (lib/videoClues.ts). */
export interface Clues {
  comments: Comment[];
  spoken: string;
  screen: string[];
  scenes: Scene[];
  /** What was read in logos over the scenes: fancy letters, so often one or two of them wrong. */
  logos?: string[];
  /** Shows whose characters are in it by the look of them (facesIn). */
  faces?: Faces;
  /** You asked for the scene search: what it calls a match is shown, with how alike it is. */
  asked?: boolean;
}
export const NO_CLUES: Clues = { comments: [], spoken: '', screen: [], scenes: [] };

export const squash = (t: string) => t.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

// ───────────── The page of a video ─────────────
const VIDEO = /^https:\/\/(?:(?:www|m|vm|vt)\.)?(tiktok\.com|youtube\.com|youtu\.be|instagram\.com)\/\S+$/i;
export function videoLink(text: string): string | null {
  for (const raw of text.match(/https?:\/\/[^\s<>"']+/g) ?? []) {
    const u = raw.replace(/^http:/, 'https:').replace(/[).,!]+$/, '');
    if (VIDEO.test(u)) return u;
  }
  return null;
}
export const siteOf = (link: string) => (/tiktok/i.test(link) ? 'TikTok' : /instagram/i.test(link) ? 'Instagram' : 'YouTube');

const https = (u: unknown) => (typeof u === 'string' && u.startsWith('https://') ? u : undefined);
const unquote = (s?: string) => {
  try {
    return s ? (JSON.parse(`"${s}"`) as string) : '';
  } catch {
    return '';
  }
};
const JSTR = '"((?:[^"\\\\]|\\\\.)*)"';

/** What TikTok calls a sound someone recorded with the video, in some of its languages. */
const OWN_SOUND = /original sound|sonido original|som original|son original|originalton|suono originale|オリジナル楽曲|оригинальный звук|nhạc nền|suara asli|orijinal ses|dźwięk oryginalny|เสียงต้นฉบับ/i;
/** The words in a video's page. Exported for tests. */
export function readVideoPage(link: string, html: string): VideoText {
  const site = siteOf(link);
  if (site === 'TikTok') {
    const raw = html.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    try {
      const item = JSON.parse(raw ?? '')?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
      if (typeof item?.desc === 'string') {
        const shown = (item.stickersOnItem ?? []).flatMap((s: { stickerText?: string[] }) => s.stickerText ?? []);
        const song = typeof item.music?.title === 'string' && !item.music.original && !OWN_SOUND.test(item.music.title) ? { title: item.music.title, by: String(item.music.authorName ?? '') } : undefined;
        return { caption: item.desc, extra: '', shown: shown.filter((x: unknown) => typeof x === 'string'), cover: https(item.video?.cover), song };
      }
    } catch {
      /* another kind of page: below */
    }
    return { caption: unquote(html.match(new RegExp(`"itemStruct":\\{[^{}]*?"desc":${JSTR}`))?.[1]), extra: '' };
  }
  if (site === 'YouTube') {
    const at = html.indexOf('"videoDetails":{');
    const part = at < 0 ? '' : html.slice(at, at + 40_000);
    const text = (k: string) => unquote(part.match(new RegExp(`"${k}":${JSTR}`))?.[1]);
    const id = text('videoId');
    const about = text('shortDescription');
    // The chapters YouTube made itself are written nowhere else.
    const chapters = /^\s*\(?\d{1,2}:\d{2}\b/m.test(about) ? [] : [...html.matchAll(new RegExp(`"macroMarkersListItemRenderer":\\{"title":\\{"simpleText":${JSTR}\\},"timeDescription":\\{"simpleText":"([\\d:]+)"`, 'g'))].map((m) => `${m[2]} ${unquote(m[1])}`);
    const music = html.match(new RegExp(`"videoAttributeViewModel":\\{[^{}]*(?:\\{[^]{0,900}?)?"title":${JSTR},"subtitle":${JSTR}`));
    return {
      caption: text('title'),
      extra: [about, ...new Set(chapters)].join('\n').trim(),
      cover: /^[\w-]{6,20}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined,
      song: music ? { title: unquote(music[1]), by: unquote(music[2]) } : undefined,
    };
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const og = (p: string) => doc.querySelector(`meta[property="og:${p}"]`)?.getAttribute('content') ?? '';
  // "name on Instagram: "caption"": without who wrote it, whose name could be a show's.
  const said = (og('title') || og('description')).replace(/^.{0,120}? on Instagram: /, '').replace(/^["“]|["”]$/g, '');
  return { caption: said, extra: '', cover: https(og('image')) };
}

// ───────────── Names we know ─────────────
/** What is known about a title already. AniList takes 30 questions a minute: asking again about the best known shows for
 * every video was most of the waiting. */
const cards = new Map<number, Media>();
const byMal = new Map<string, number>();
/** Numbers AniList has nothing for (removed, or not for everyone). */
const nothing = new Set<string>();
const keepCard = (m: Media) => {
  if (m.isAdult) return;
  cards.set(m.id, m);
  if (m.idMal) byMal.set(`${isManga(m) ? 'manga' : 'anime'} ${m.idMal}`, m.id);
};
/** A card made from the app's own list. Not kept: the real one says more. */
const nameOnly = (t: ReturnType<typeof titleIndex>[number]): Media => ({
  id: t.id,
  type: kindToType(t.kind) as Media['type'],
  title: { english: t.titles[0], romaji: t.titles[1] ?? t.titles[0], native: null, userPreferred: t.titles[0] },
  synonyms: t.titles.slice(2),
  coverImage: {},
  popularity: t.popularity,
  genres: [],
  isAdult: false,
});
/** Titles by id: from memory, the rest as one page (one question). */
async function byIds(kind: MediaKind, al: number[], mal: number[] = []): Promise<Media[]> {
  const fits = (m: Media | undefined): m is Media => !!m && isManga(m) === (kind === 'manga');
  if (al.some((id) => !cards.has(id))) for (const m of seenMedia()) if (!cards.has(m.id)) keepCard(m);
  const have = [...al.map((id) => cards.get(id)), ...mal.map((id) => cards.get(byMal.get(`${kind} ${id}`) ?? 0))].filter(fits);
  const ask = async (arg: string, all: number[], known: (id: number) => boolean) => {
    const ids = [...new Set(all)].filter((id) => !known(id) && !nothing.has(`${kind} ${arg} ${id}`)).slice(0, 50);
    if (!ids.length) return [];
    const got = (await gqlSoon<{ Page: { media: Media[] } }>(`query ($ids: [Int]) { Page(perPage: 50) { media(type: ${kindToType(kind)}, isAdult: false, ${arg}: $ids) { ${CARD_FIELDS} } } }`, { ids }).catch(() => null))?.Page.media;
    // AniList wants a break: Kitsu knows these too. (Its cards aren't kept: AniList's say more.)
    if (!got) return Promise.race([kitsuByIds(kind, arg === 'id_in' ? ids : [], arg === 'id_in' ? [] : ids).catch((): Media[] => []), new Promise<Media[]>((ok) => setTimeout(() => ok([]), 6000))]);
    got.forEach(keepCard);
    for (const id of ids) if (!got.some((m) => (arg === 'id_in' ? m.id : m.idMal) === id)) nothing.add(`${kind} ${arg} ${id}`);
    return got;
  };
  const got = await Promise.all([ask('id_in', al, (id) => cards.has(id)), ask('idMal_in', mal, (id) => byMal.has(`${kind} ${id}`))]);
  const all = new Map([...have, ...got.flat()].map((m) => [m.id, m]));
  // Neither AniList nor Kitsu answered in time for these: the app's own list has at least their names. "DEATH NOTE" was
  // read letter by letter, and then left out because its card didn't come.
  const lost = new Set(al.filter((id) => !all.has(id) && !nothing.has(`${kind} id_in ${id}`)));
  if (lost.size) for (const t of titleIndex()) if (lost.has(t.id) && t.kind === kind && !t.isAdult) all.set(t.id, nameOnly(t));
  return [...all.values()];
}

interface Known {
  id: number;
  /** Its own title or the part before ":", not just another name for it. */
  main: boolean;
  /** Only the part before ":" or the season fits: the show it belongs to, which may start with another one. */
  part?: string;
}
const KEY = 'lumina.popularNames.v3:';
for (const k of ['anime', 'manga', 'more:manga']) localStorage.removeItem(`lumina.popularNames.v2:${k}`);
const WEEK = 7 * 86_400_000;
type Popular = { id: number; names: string[]; other: string[] }[];
const busy = new Map<string, Promise<Popular>>();

async function popular(kind: MediaKind): Promise<Popular> {
  return topNames(kind, [1, 2, 3, 4, 5].map((p) => `p${p}: Page(page: ${p}, perPage: 50) { media(type: ${kindToType(kind)},`));
}
/** More manga, and the manhwa and manhua most read: what the app's own list is for anime. */
const moreManga = () =>
  topNames('manga', [...[1, 2, 3, 4, 5, 6].map((p) => [p, 'KR']), [1, 'CN'], [2, 'CN'], ...[6, 7, 8, 9].map((p) => [p, ''])].map(([p, land]) => `${land || 'p'}${p}: Page(page: ${p}, perPage: 50) { media(type: MANGA,${land && ` countryOfOrigin: ${land},`}`), 'more:');
/** Anime after the best known 250: only so that finding one of them needs no question. */
const moreAnime = () => topNames('anime', [6, 7, 8, 9, 10, 11, 12].map((p) => `p${p}: Page(page: ${p}, perPage: 50) { media(type: ANIME,`), 'more:');
/** Asks for the weekly lists before a video needs them. */
export const readyTitles = () => void Promise.all([popular('anime'), popular('manga'), moreManga(), moreAnime(), offlineNames(), wordCosts(), readyCast()]).catch(() => {});
/** The best known titles, asked for once a week and then kept in memory: reading them back takes a moment each time. */
function topNames(kind: MediaKind, pages: string[], more = ''): Promise<Popular> {
  const had = busy.get(more + kind);
  if (had) return had;
  const all = loadNames(kind, pages, more);
  // A slow answer is waited for once, and is there for the next look; a video goes on without it.
  const p = Promise.race([all, new Promise<Popular>((ok) => setTimeout(() => ok([]), 9000))]);
  busy.set(more + kind, p);
  void all.then((l) => l.length && busy.set(more + kind, all));
  // Nothing (no connection): asked again next time.
  void p.then((l) => l.length || (busy.get(more + kind) === p && busy.delete(more + kind)));
  return p;
}
interface Kept {
  id: number;
  names: string[];
  other: string[];
  /** The rest of its card. */
  m: Partial<Media>;
}
async function loadNames(kind: MediaKind, pages: string[], more: string): Promise<Popular> {
  const shelve = (l: Kept[]): Popular => {
    for (const x of l) if (!cards.has(x.id)) keepCard({ type: kindToType(kind), isAdult: false, synonyms: x.other, genres: [], ...x.m, id: x.id } as unknown as Media);
    return l;
  };
  let old: { at: number; list: Kept[] } | null = null;
  try {
    old = JSON.parse(localStorage.getItem(KEY + more + kind) ?? 'null');
  } catch {
    /* damaged: asked again */
  }
  if (old && Date.now() - old.at < WEEK) return shelve(old.list);
  try {
    const q = `{ ${pages.map((p) => `${p} format_not: NOVEL, isAdult: false, sort: POPULARITY_DESC) { id idMal title { romaji english native userPreferred } synonyms coverImage { large } format status episodes seasonYear popularity averageScore countryOfOrigin genres startDate { year } } }`).join(' ')} }`;
    const d = await gql<Record<string, { media: Media[] }>>(q, {}, { useCache: false, priority: true });
    const list = Object.values(d).flatMap((p) => p.media.map((m) => ({ id: m.id, names: [m.title.english, m.title.romaji].filter((t): t is string => !!t), other: m.synonyms ?? [], m: { ...m, id: undefined, synonyms: undefined } as Partial<Media> })));
    // (What was left out above has to come from the list again.)
    for (const x of list) (delete x.m.id, delete x.m.synonyms);
    try {
      localStorage.setItem(KEY + more + kind, JSON.stringify({ at: Date.now(), list }));
    } catch {
      /* storage full: asked again next time */
    }
    return shelve(list);
  } catch {
    return shelve(old?.list ?? []);
  }
}

/** "Arslan Senki (TV)" is called Arslan Senki. */
const bare = (t: string) => t.replace(/\s*\((?:TV|\d{4})\)$/i, '');

/** There are shows with these names, but in a video they are what it is about. */
const KIND_OF = /^(?:the)?(?:(?:final|first|second|third|new|last|\d+(?:st|nd|rd|th))?(?:season|part|cour|arc)s?\d*|(?:episode|ep|chapter|volume|vol)s?\d+|s\d+(?:e\d+)?|(?:high|middle|elementary)?school(?:romance|life|days)?|anotherworld|anime|manga|manhwa|manhua|webtoon|comic|romance|comedy|action|fantasy|horror|isekai|shou?jo|shou?nen|seinen|josei|intro(?:duction)?|outro|conclusion|honou?rablementions?|summary|subscribe|bonus|opening|ending|recap|(?:dark|high|epic|urban)fantasy|sliceoflife|scifi|sciencefiction|sports|drama|thriller|mystery|(?:reverse)?harem|ecchi|school(?:life)?|timetravel|romcom|romanticcomedy|adventure|supernatural|psychological|historical|cyberpunk|mindgames|martialarts|heavymetal|edit|scene|moment|mainchar(?:acter)?)s?\d*$/;
/** Every known name, squashed. The most popular show keeps a name that several have. */
function nameMap(list: Popular): Map<string, Known> {
  const map = new Map<string, Known>();
  const put = (t: string, id: number, main: boolean, least: number, part?: string) => {
    const k = squash(bare(t));
    if (k.length >= least && !map.has(k) && !KIND_OF.test(k)) map.set(k, { id, main, part });
  };
  for (const m of list) for (const t of m.names) put(t, m.id, true, 3);
  // "Evangelion" is Neon Genesis Evangelion, not the film "Evangelion: 1.0" that hardly as many know. (Best known first.)
  const lastWord = new Map<string, number>();
  for (const m of list) for (const t of m.names) {
    const w = bare(t).trim().split(/\s+/);
    const k = squash(w[w.length - 1]);
    if (w.length > 2 && k.length >= 8 && !lastWord.has(k)) lastWord.set(k, m.id);
    const part = showName(mainTitle(t));
    const whole = lastWord.get(squash(part));
    if (whole && whole !== m.id) put(part, whole, true, 5);
    else put(part, m.id, true, 5, part);
  }
  for (const m of list) for (const t of m.other) put(t, m.id, false, 3);
  // "#kobayashidragonmaid": Miss Kobayashi's Dragon Maid, as people write it.
  for (const m of list) for (const t of [...m.names, ...m.other]) if (/^(?:the|miss|mr|mrs)\b|['’]s\b/i.test(t)) put(t.replace(/^(?:the|miss|mrs?)\.?\s+/i, '').replace(/['’]s\b/g, ''), m.id, false, 10);
  return map;
}

// ───────────── Reading a caption ─────────────
/** Names that are also everyday words: they count, but you are asked. */
const EVERYDAY = new Set('monster another orange given gate charlotte erased gamers overlord free relife air angel beasts blue days eden darling yourname bleach akira nana fate trigger switch bet summer school friends love kids wolf children promise power hero heroes legend samurai ninja world hunter magic music dance game games alice canaan paprika memories metropolis planetes shiki barakamon drifters inuyashiki clannad typhoon working highschool perfectblue mushroom orb idol eightysix major area'.split(' '));
/** Tags about videos, not about a show. */
const NOT_A_SHOW = /^(anime|manga|otaku|weeb|fyp|foryou|viral|trending|shorts?|reels?|edits?|amv|explore|recommend|crunchyroll|netflix|hulu|cosplay|fypシ|tiktok|instagram|youtube)|(anime|manga|edit|edits|amv|fyp|shorts|recommendations?|towatch|viral|moments)$|^(?:japan|japanese|tokyo|osaka|kyoto|korean?|china|chinese|indian?|usa|america)$/;
const LIKE = /(?:\b(?:like|love|loved|liked|enjoyed|than)|similar to|better than|fans? of|feels? of|remind(?:s|ed)? (?:me|you) of|vibes? of|give(?:s)? me(?: the)?)\s*$/i;
/** "3 anime you should watch", "Top 10 …": about several shows, or about none of the ones it names. */
const A_LIST = /\b(?:best|greatest|great|underrated|overlooked|hidden gems?)\b[^\n]*\b(?:animes?|manga|manhwas?)\b[^\n]*\b(?:you (?:need|should|must|have|will|won['’]t|probably|haven)|to (?:watch|read)|worth)\b|\btop\s*\d+\b|\b\d+\s+(?!(?:epi\p{L}*|eps?|seasons?|cours?|minutes?|hours?|years?|months?|days?|chapters?)(?!\p{L}))(?:[\p{L}×&/'-]+\s+){0,5}(?:animes?|shows?|series|movies)\b|(?<!\b(?:chapters?|ch|vol|volumes?|episodes?|ep|season|part)\.?\s*)\b(?!1\s)\d+\s+(?!(?:epi\p{L}*|eps?|seasons?|cours?|minutes?|hours?|years?|months?|days?|chapters?)(?!\p{L}))(?:[\p{L}×&/'-]+\s+){0,5}(?:mangas?|manhwas?|manhuas?|webtoons?)\b|\bif you (?:like|love|liked|loved|enjoy)|(?<!#)\b(?:anime|manga|manhwa)\s+(?:recommendations|recs)\b|\b(?:some|few|these are|more)\s+(?:[\p{L}'-]+\s+){0,4}(?:animes?|manga|manhwas?)\b/iu;
/** A word made of Japanese syllables: "Ichikura", "Dan". */
const ROMAJI = /^(?:(?:ch|sh|ts|[kgnhbpmrj]y|[bdfghjkmnprstwyz])?[aeiou]{1,2}|n(?![aeiou])|(?:kk|pp|ss|tt)(?=[aeiou]|h))+$/i;
/** More than one show is meant, however few are named. */
const MANY = /\banimes\b|\banime (?:where|with|that|like|to)\b|\b(?:best|top|favou?rites?|recommendations?|underrated|to (?:watch|binge)|plot twists|moments|openings|scenes|characters|girls|boys|villains)\b/i;
const LABEL = /(?:^|[\n|•])\s*(?:[^\p{L}\p{N}\n]{0,4})(?:animes?(?:\s+(?:name|title|used|(?:i|we)(?:['’]ve)? used|shown|featured|here|(?:in|of) (?:the|this|my) (?:edit|video|clip|short|scene)))?|name|title|show|sauce|source|series(?=\s*[:：]))\s*[:：>–-]+\s*([^\n#]{2,120})/giu;

const TAG = /#([\p{L}\p{N}_]+)/gu;
export const tagsIn = (text: string) => [...text.matchAll(TAG)].map((m) => squash(m[1])).filter((t) => t.length >= 3 && !NOT_A_SHOW.test(t));

let common: Promise<Map<string, number>> | null = null;
/** How rare a word is, from the list voice control brings along (the most used come first). */
const wordCosts = () =>
  (common ??= fetch(new URL('voice/words.txt', document.baseURI))
    .then((r) => r.text())
    .then((t) => new Map(t.split('\n').flatMap((w, i): [string, number][] => (/^[a-z]+$/.test(w) && (w.length > 1 || w === 'a' || w === 'i') ? [[w, Math.log((i + 2) * 11)]] : [])))));
/**
 * "oneweekfriends" → "one week friends"; nothing when it isn't made of English words. "lizandthebluebird" gives "blue
 * bird" as well as "bluebird": AniList only finds the spelling the title has.
 */
export async function splitTag(tag: string): Promise<string[]> {
  if (!/^[a-z]{7,45}$/.test(tag)) return [];
  const cost = await wordCosts().catch(() => ((common = null), new Map<string, number>()));
  const best: ({ c: number; w: string[] } | null)[] = [{ c: 0, w: [] }];
  for (let i = 1; i <= tag.length; i++) {
    best[i] = null;
    for (let j = Math.max(0, i - 16); j < i; j++) {
      const from = best[j];
      const c = cost.get(tag.slice(j, i));
      if (from && c !== undefined && from.c + c < (best[i]?.c ?? Infinity)) best[i] = { c: from.c + c, w: [...from.w, tag.slice(j, i)] };
    }
  }
  const w = best[tag.length]?.w;
  if (!w) return [];
  const easy = (x: string) => x.length >= 3 && (cost.get(x) ?? 99) < Math.log(66_000);
  const apart = w.map((x) => {
    for (let i = 3; i <= x.length - 3; i++) if (easy(x.slice(0, i)) && easy(x.slice(i))) return `${x.slice(0, i)} ${x.slice(i)}`;
    return x;
  });
  return [...new Set([w.join(' '), apart.join(' ')])].filter((t) => t.includes(' '));
}
/** A tag of everyday words ("#lovestory") is also the name of some show hardly anyone knows: only a known one counts. */
const WELL_KNOWN = 8000;

interface Hit {
  id: number;
  /** Also an everyday word. */
  everyday: boolean;
  /** Only named to compare with: "if you like …". */
  compared: boolean;
  /** What was written. */
  key: string;
  /** The name goes on: "Gundam" in "Gundam Build Fighters". Another show, as a rule. */
  longer: boolean;
}

/** Known names in running text: the longest one at each spot. */
/** After a name: more words with capitals, unless they only say which part of it. */
const GOES_ON = /^(?::|\s*[-–/&×]{1,2}|!*)\s*(?!(?:Season|Part|Episode|Ep|Movie|Film|Opening|Ending|OP|ED|Edit|AMV|Anime|Manga|Manhwa|Is|Was|Has|And|Or|But|For|In|On|If|This|Will|Live|S\d)\b)\p{Lu}(?:[\p{L}\p{N}]|\s\p{L})/u;
/** "Naruto Funniest Moments", "BLEACH BEST FIGHTS": every word with a capital, and still only Naruto and Bleach. */
const OF_VIDEOS = /^\W*(?:the |its |his |her |their )?(?:(?:fun|cut|sad|cool|great|strong|weak|hard|fast|smart|scar|craz)(?:n?iest|nier|e|est|y|ny)?|most|best|worst|top|every|all|live|moments?|scenes?|clips?|fights?|fighting|battles?|deaths?|edits?|amvs?|trailers?|teasers?|pv|openings?|endings?|intros?|outros?|soundtracks?|ost|episodes?|seasons?|chapters?|arcs?|explained|recaps?|summary|reviews?|reactions?|reacts?|rankings?|ranked|theor(?:y|ies)|characters?|power|fandub|dub(?:bed)?|sub(?:bed)?|full|official|compilations?|memes?|facts?|quotes?|epic|badass|wholesome|romantic|emotional|iconic|legendary|insane|underrated|when|why|how|what|who|where|which|after|before|but|vs|versus)(?![\p{L}\p{N}])/iu;
/** "like JJK, Demon Slayer, and AOT": what stands between two names of one row. */
const MORE = /^(?:\s*[,/&]\s*|\s+(?:and|or)\s+|\p{Lu}[\p{L}\p{N}]*)+$/u;
/** "Featuring anime like Deca-Dence": what is in the video, not what it is compared with. */
const SHOWN_LIKE = /\b(?:featur|includ|cover|recommend)\w*\s+(?:[\p{Ll}]+\s+){0,4}(?:like|such as)\s+[^.!?\n]*$|\b(?:gems|classics|picks|masterpieces|titles|hits|bangers|favou?rites) (?:like|such as)\s+[^.!?\n]*$/iu;
/** "Everyone called it a Spy x Family clone" */
const CLONE = /^\s*(?:clones?|rip-?offs?|cop(?:y|ies)|wannabes?|killer|fans?|vibes?|but)\b/i;
/** "You've already watched X", "beyond X and Y", "if you loved X": in the same sentence before it. What the video is not about. */
const AGAINST = /\b(?:already (?:watched|seen|know|heard|finished|familiar)|(?:if|since|because) you(?:['’]?ve)? (?:\p{L}+ )?(?:like|love|liked|loved|enjoy|enjoyed|watched|finished|seen)|beyond|besides|apart from|aside from|other than|instead of|unlike|tired of|(?:only )?hear(?:d|ing)? about|mainstream|not (?:just|only|another)|move over|fans? of|overshadowed by|hidden behind)\b[^.!?\n]*$/iu;
/** The first of the row isn't a name we know. */
const LIKE_ONE = /(?:\blike|\bsuch as)\s+(?:\p{Lu}[\p{L}\p{N}'’]*(?:\s+\p{Lu}[\p{L}\p{N}'’]*){0,3}\s*[,/]\s*(?:and\s+|or\s+)?){1,4}$/u;
function hitsIn(text: string, names: Map<string, Known>, ordinary: (k: string) => boolean, titles?: Map<string, number[]> | null, wellKnown?: (id: number) => boolean): Hit[] {
  const plain = text.replace(/https?:\/\/\S+/g, ' ').replace(TAG, ' ').replace(/@[\w.]+/g, ' ');
  const words = [...plain.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu)].map((m) => ({ w: m[0], at: m.index }));
  const hits: Hit[] = [];
  let end = 0;
  for (let i = 0; i < words.length; ) {
    let used = 0;
    // ("The Reincarnated Elf Left on a Journey to Master His Magic and With His Extra Lifespan …": titles can be that long.)
    for (let n = Math.min(22, words.length - i); n > 0 && !used; n--) {
      const last = words[i + n - 1];
      const said = plain.slice(words[i].at, last.at + last.w.length);
      if (/\n/.test(said)) continue;
      const k = squash(said.replace(/['’]s$/i, ''));
      const known = names.get(k) ?? names.get(squash(said));
      // One word: only a show's own title, and long enough not to be chance ("aot" and the like count as a tag).
      // (Except in capitals, as fans write it: "JJK", "HxH".)
      const short = n === 1 && !!known && /^(?:\p{Lu}{3,5}|\p{Lu}x\p{Lu})$/u.test(said) && !!wellKnown?.(known.id) && !/\p{Lu}{4}/u.test(plain.slice(0, words[i].at).slice(-12)) && !ordinary(k);
      if (!known || (n === 1 && !short && (!known.main || k.length < 5))) continue;
      // "Taisho Otome Fairy Tale" isn't about Fairy Tail: with the words before it, it is another title.
      const within = !!titles && [1, 2, 3, 4].some((b) => i >= b && !/[\n.!?,]/.test(plain.slice(words[i - b].at, words[i].at)) && titles.has(squash(plain.slice(words[i - b].at, last.at + last.w.length))) && !titles.get(squash(plain.slice(words[i - b].at, last.at + last.w.length)))!.includes(known.id));
      // "Bleach Movie 4 - Hell Verse" isn't the first film: with the words after it, it is another title.
      const onward = !!titles && [1, 2, 3, 4].some((b) => {
        const till = words[i + n - 1 + b];
        if (!till || /[\n!?,|]/.test(plain.slice(last.at + last.w.length, till.at))) return false;
        const ids = titles.get(squash(plain.slice(words[i].at, till.at + till.w.length)));
        return !!ids && !ids.includes(known.id);
      });
      hits.push({ key: k, longer: within || onward || (!/['’]s$/i.test(said) && GOES_ON.test(plain.slice(last.at + last.w.length)) && !OF_VIDEOS.test(plain.slice(last.at + last.w.length))), id: known.id, everyday: ordinary(k) || (n > 1 && k.length <= 9 && said.split(/[^\p{L}\p{N}]+/u).every((w) => !w || ordinary(squash(w)))), compared: CLONE.test(plain.slice(last.at + last.w.length)) || AGAINST.test(plain.slice(Math.max(0, words[i].at - 160), words[i].at)) || !SHOWN_LIKE.test(plain.slice(Math.max(0, words[i].at - 90), words[i].at)) && (LIKE.test(plain.slice(Math.max(0, words[i].at - 30), words[i].at)) || (!!hits.length && hits[hits.length - 1].compared && MORE.test(plain.slice(end, words[i].at))) || LIKE_ONE.test(plain.slice(Math.max(0, words[i].at - 60), words[i].at))) });
      end = last.at + last.w.length;
      used = n;
    }
    i += used || 1;
  }
  return hits;
}

/** Long names are often written with an article too many or too few. */
const loose = (t: string) => t.toLowerCase().replace(/\b(?:the|an?)\b/g, ' ');
const isCalled = (m: Media, key: string, said = '') => (!!said && key.length >= 16 && namesOf(m).some((n) => squash(loose(n)) === squash(loose(said)))) || namesOf(m).some((n) => squash(bare(n)) === key || squash(bare(n)) === `the${key}`) || squash(m.title.native ?? '') === key;
const ending = (m: Media, key: string) => (m.popularity ?? 0) >= 50_000 && namesOf(m).some((n) => /: \S+ \S+ \S/.test(n) && squash(n.slice(n.indexOf(': '))) === key);
/** Long titles are written short: "Banished from the Hero's Party". Only the beginning, and only of a show people know. */
const fits = (m: Media, key: string) => isCalled(m, key) || namesOf(m).some((n) => squash(mainTitle(n)) === key || (key.length >= 16 && (m.popularity ?? 0) >= WELL_KNOWN && squash(n).startsWith(key)));

/** What AniList said about a name, both kinds, so that looking again costs nothing. */
const answers = new Map<string, Media[]>();
/** Names written out that aren't in our lists: AniList knows them all. One question for all of them. */
async function askAniList(names: string[], most: number): Promise<void> {
  const list = [...new Map(names.map((n) => [n.trim().toLowerCase(), n.trim()])).values()].map((n) => [squash(n), n]).filter(([k]) => k.length >= 4 && !answers.has(k)).slice(0, most);
  if (!list.length) return;
  const q = `query (${list.map((_, i) => `$s${i}: String`).join(', ')}) { ${list.map((_, i) => `t${i}: Page(perPage: 10) { media(search: $s${i}, format_not: NOVEL, isAdult: false, sort: SEARCH_MATCH) { id type format popularity title { romaji english native userPreferred } synonyms } }`).join(' ')} }`;
  const d = await gqlSoon<Record<string, { media: Media[] }>>(q, Object.fromEntries(list.map(([, n], i) => [`s${i}`, n])));
  if (answers.size > 500) answers.clear();
  list.forEach(([k], i) => answers.set(k, [...(answers.get(k) ?? []), ...(d[`t${i}`]?.media ?? [])]));
}
/** Names already looked up through Kitsu. */
const looked = new Set<string>();
/**
 * The same with far fewer questions to AniList, where every single name counts as one of the 30 a minute: Kitsu says which
 * shows could be meant, all names at once, and one question to AniList brings those. Only what Kitsu doesn't have is
 * asked by name, the likeliest few. Whether a show really is called that is checked in the same way as ever (exactly()).
 */
/** Kitsu gave no answer at all in time: every weighing would wait as long again, so it is left alone for a while. */
let kitsuLate = 0;
async function askNames(names: string[], kind: MediaKind, most: number): Promise<void> {
  const list = [...new Map(names.map((n) => [squash(n), n.trim()])).entries()].filter(([k, n]) => k.length >= 4 && !answers.has(k) && !looked.has(`${kind} ${k}`) && !exactly(n, kind).length).slice(0, most);
  if (!list.length) return;
  const soon = <T,>(p: Promise<T>) => Promise.race([p.catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), 4500))]);
  const ids = Date.now() < kitsuLate ? list.map(() => null) : await Promise.all(list.map(([, n]) => soon(kitsuIds(n, kind))));
  if (Date.now() >= kitsuLate && ids.every((x) => !x)) kitsuLate = Date.now() + 15_000;
  // The first hit of every name before the second of any: one question holds fifty.
  const row = (of: 'al' | 'mal') => [0, 1, 2, 3].flatMap((i) => ids.flatMap((x) => x?.[of][i] ?? []));
  const got = await byIds(kind, row('al'), row('mal')).catch((): Media[] => []);
  const rest: string[] = [];
  list.forEach(([k, n], i) => {
    const x = ids[i];
    const theirs = got.filter((m) => x?.al.includes(m.id) || (m.idMal && x?.mal.includes(m.idMal))).map((m): Media => {
      // Names only Kitsu has: "I Don't Want to Be the Duke's Adopted Daughter-in-Law".
      const more = x?.names?.get(`al ${m.id}`) ?? x?.names?.get(`mal ${m.idMal}`) ?? [];
      return more.length ? { ...m, synonyms: [...new Set([...(m.synonyms ?? []), ...more])] } : m;
    });
    const mine = theirs.filter((m) => fits(m, k) || isCalled(m, k, n) || misread(m, k) || ending(m, k));
    // Kitsu named some, but nobody could say what they are just now: looked up again the next time.
    if (x && (theirs.length || !(x.al.length + x.mal.length))) looked.add(`${kind} ${k}`);
    if (mine.length) answers.set(k, [...(answers.get(k) ?? []), ...mine]);
    else rest.push(n);
  });
  if (looked.size > 2000) looked.clear();
  // Without Kitsu AniList has to know all of them.
  await askAniList(rest, ids.every((x) => !x) ? most : Math.ceil(most / 4));
}
let offline: Promise<Map<string, number[]>> | null = null;
/** "Watch these", "my favourites", "best animes". */
const OWN_LIST = /\b(?:watch|try|check out)\s+(?:them|these|those|this)\b|\bmy\s+(?:top|fav\p{L}*|list|recommendations?)\b|\bbest\b[^.!?\n]{0,40}\banimes?\b|\bi (?:also )?(?:recommend|suggest)\b/iu;
/** What a later season or a film has behind the name of the show. */
const MORE_OF = /^[\s:(-]*(?:(?:the )?(?:final |last )?(?:season|movie|film)|original movie|\d+(?:st|nd|rd|th)|part|cour|II|III|IV|\d)\b/i;
/** "The Movie" is what some list as another name of one film. */
const NO_NAME = /^(?:the)?(?:movie|film|animation|anime|special|specials|ova|series|tvseries|pilotfilm|(?:first|second|third|final)season|season\d+|part\d+|n(?:o|umber)\d+)$/;
/** Titles of anime and their AniList numbers, part of the app (scripts/anime-names.mjs). */
const offlineNames = () =>
  (offline ??= fetch(new URL('names/anime.txt', document.baseURI))
    .then((r) => r.text())
    .then((t) => {
      const map = new Map<string, number[]>();
      for (const l of t.split('\n')) {
        const [id, ...names] = l.split('|');
        for (const n of names) for (const k of new Set([squash(bare(n)), squash(showName(mainTitle(n)))])) if (k.length >= 5 && !NO_NAME.test(k) && !KIND_OF.test(k)) (map.get(k) ?? map.set(k, []).get(k)!).push(Number(id));
      }
      return map;
    }));
/** And with them what came out since that list was made, or is only announced. */
let withNew: { had: Map<string, number[]>; from: unknown; map: Map<string, number[]> } | null = null;
async function animeNames() {
  const had = await offlineNames();
  const from = titleIndex();
  if (withNew?.had === had && withNew.from === from) return withNew.map;
  const map = new Map(had);
  for (const t of from) if (t.kind === 'anime' && !t.isAdult) for (const n of t.titles) if (/^[\x20-\u024f\u2010-\u2027★☆♪♥×△]+$/.test(n)) for (const k of new Set([squash(bare(n)), squash(showName(mainTitle(n)))])) {
    const ids = map.get(k);
    // ("Blue Box" is the show, not its second season.)
    if (ids && k !== squash(bare(n))) continue;
    if (k.length >= 5 && !NO_NAME.test(k) && !KIND_OF.test(k) && !ids?.includes(t.id)) map.set(k, [...(ids ?? []), t.id]);
  }
  withNew = { had, from, map };
  return map;
}
/** The same for manga and manhwa, from the lists asked for once a week. */
let ourManga: { size: number; map: Map<string, number[]> } | null = null;
function mangaNames(list: Popular): Map<string, number[]> {
  // Made once: what was compared with it is remembered along with it (nearly).
  if (ourManga?.size === list.length) return ourManga.map;
  const map = new Map<string, number[]>();
  for (const m of list) for (const n of [...m.names, ...m.other]) if (/^[\x20-\u024f\u2010-\u2027★☆♪♥×△]+$/.test(n)) for (const k of new Set([squash(bare(n)), squash(showName(mainTitle(n)))])) {
    const had = map.get(k);
    if (k.length >= 5 && !NO_NAME.test(k) && !KIND_OF.test(k) && !had?.includes(m.id)) map.set(k, [...(had ?? []), m.id]);
  }
  if (list.length > 300) ourManga = { size: list.length, map };
  return map;
}
/** The one show with something like this in its name, if it is only one: up to a fifth of the letters may be wrong. */
function partOf(k: string, long: [name: string, id: number][]): number | null {
  const a = lookalike(k);
  let best = Math.floor(a.length * 0.2) + 1;
  let tied: [name: string, id: number][] = [];
  for (const [n, id] of long) {
    if (n.length < a.length * 0.8) continue;
    // The usual table of differences, but starting and ending anywhere in the name.
    let row = new Array<number>(n.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      const now = [i];
      for (let j = 1; j <= n.length; j++) now[j] = Math.min(row[j] + 1, now[j - 1] + 1, row[j - 1] + (a[i - 1] === n[j - 1] ? 0 : 1));
      row = now;
    }
    const off = Math.min(...row);
    if (off < best) [best, tied] = [off, [[n, id]]];
    else if (off === best && tied.length) tied.push([n, id]);
  }
  // (A second season is called the same, with more behind it.)
  const first = tied.sort((x, y) => x[0].length - y[0].length)[0];
  return first && tied.every(([n, id]) => id === first[1] || n.startsWith(first[0])) ? first[1] : null;
}
/** The same for names whose letters are easily taken for each other in a picture. */
const lookalike = (k: string) => k.replace(/[il1jt|]/g, 'l').replace(/[eoca0]/g, 'o').replace(/[uv]/g, 'u').replace(/[s5]/g, 's').replace(/[b8]/g, 'b');
/** A long name read from a picture with a few letters wrong: "Pseudo Hare", "Yhe Bangers in My Ieart". The longer, the more. */
function nearly(k: string, map: Map<string, number[]>, start = false): string | undefined {
  let had = nears.get(map);
  if (!had) nears.set(map, (had = new Map()));
  const key = `${start ? '^' : ''}${k}`;
  if (!had.has(key)) {
    if (had.size > 3000) had.clear();
    had.set(key, nearest(k, map, start));
  }
  return had.get(key);
}
const nears = new WeakMap<Map<string, number[]>, Map<string, string | undefined>>();
/** How often each letter is in a name. Two names differ by at least as much as their letters do: that is quick to see, and
 * spares nearly every one of the ten thousand names the real comparison. */
/** Which letters are in it at all: a name with more letters missing than may differ is out at a glance. */
const maskOf = (letters: Uint8Array) => letters.reduce((m, n, i) => (n ? m | (1 << i) : m), 0);
const bitsIn = (x: number) => {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};
const lettersOf = (t: string) => {
  const n = new Uint8Array(32);
  for (let i = 0; i < t.length; i++) n[t.charCodeAt(i) & 31]++;
  return n;
};
function nearest(k: string, map: Map<string, number[]>, start: boolean): string | undefined {
  const far = k.length >= 28 ? 4 : k.length >= 17 ? 3 : k.length >= 12 ? 2 : k.length >= 10 ? 1 : 0;
  if (!far || k.length > 60) return undefined;
  let byLength = lengths.get(map);
  if (!byLength) {
    lengths.set(map, (byLength = new Map()));
    for (const n of map.keys()) if (n.length >= 9) (byLength.get(n.length) ?? byLength.set(n.length, []).get(n.length)!).push(((letters) => ({ n, letters, mask: maskOf(letters) }))(lettersOf(n)));
  }
  const mine = lettersOf(k);
  const mask = maskOf(mine);
  let best: string | undefined;
  let least = far + 1;
  let twice = false;
  for (let d = -far; d <= far; d++)
    for (const { n, letters, mask: his } of byLength.get(k.length + d) ?? []) {
      if (his !== mask && (bitsIn(mask & ~his) > least || bitsIn(his & ~mask) > least)) continue;
      if (start && n[0] !== k[0]) continue;
      let more = 0;
      let less = 0;
      for (let i = 0; i < 32; i++) if (mine[i] > letters[i]) more += mine[i] - letters[i];
        else less += letters[i] - mine[i];
      if (Math.max(more, less) > Math.min(least, far)) continue;
      const e = apart(k, n, least);
      if (e > least || e > far) continue;
      twice = e === least && !!best && map.get(best)?.[0] !== map.get(n)?.[0];
      if (e < least) [best, least] = [n, e];
    }
  // Two shows just as near: it could be either.
  return twice ? undefined : best;
}
const lengths = new WeakMap<Map<string, number[]>, Map<number, { n: string; letters: Uint8Array; mask: number }[]>>();
/** Names of 17 letters and more by their first 16: which ones begin like a long line. */
const starts = new WeakMap<Map<string, number[]>, Map<string, [string, number[]][]>>();
function startingWith(k: string, map: Map<string, number[]>): [string, number[]][] {
  let by = starts.get(map);
  if (!by) {
    starts.set(map, (by = new Map()));
    for (const e of map) if (e[0].length > 16) (by.get(e[0].slice(0, 16)) ?? by.set(e[0].slice(0, 16), []).get(e[0].slice(0, 16))!).push(e);
  }
  return (by.get(k.slice(0, 16)) ?? []).filter(([t]) => t.length > k.length && t.startsWith(k));
}
/** How many letters differ, or more than `most`. */
function apart(a: string, b: string, most: number): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    let low = i;
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (next[j] < low) low = next[j];
    }
    if (low > most) return most + 1;
    row = next;
  }
  return row[b.length];
}
/** What those numbers are, by the name that was looked for. */
const matched: Record<MediaKind, Map<string, Media[]>> = { anime: new Map(), manga: new Map() };
/** Looks names up in the list that comes with the app: one question to AniList for all of them. Gives back the ones it doesn't have. */
async function askOffline(kind: MediaKind, map: Map<string, number[]>, names: string[], read: string[]): Promise<string[]> {
  const had = matched[kind];
  const want = new Map<string, number[]>();
  for (const n of [...names, ...read]) {
    const k = squash(n);
    const both = [...(map.get(k) ?? []), ...(map.get(`the${k}`) ?? [])];
    const ids = both.length ? [...new Set(both)] : (read.includes(n) ? map.get(nearly(k, map) ?? (k.startsWith('the') && k.length >= 15 ? nearly(k.slice(3), map) : undefined) ?? '') : undefined);
    if (ids) want.set(k, ids.slice(0, 12));
  }
  const ids = [...new Set([...want].filter(([k]) => !had.has(k)).flatMap(([, l]) => l))].slice(0, 100);
  if (ids.length) {
    const got = (await Promise.all([byIds(kind, ids.slice(0, 50)), ids.length > 50 ? byIds(kind, ids.slice(50)) : []])).flat();
    if (had.size > 1000) had.clear();
    for (const [k, l] of want) if (!had.has(k)) had.set(k, got.filter((m) => l.includes(m.id)));
  }
  return names.filter((n) => !want.has(squash(n)));
}
/** A long name with one or two letters read wrong, or its first word cut off ("I"). Numbers have to be right: they tell seasons apart. */
const digits = (t: string) => t.replace(/\D/g, '');
const misread = (m: Media, k: string) => k.length >= 17 && namesOf(m).some((n) => {
  const o = squash(bare(n));
  return digits(o) === digits(k) && apart(k, o, 2) <= 2;
});
/** The one with exactly this name. */
const exactly = (name: string, kind: MediaKind): Media[] => {
  if (KIND_OF.test(squash(name)) || /^[a-z]{1,2}$/.test(squash(name))) return [];
  const k = squash(name);
  return [...(matched[kind].get(k) ?? []), ...(answers.get(k) ?? []).filter((m) => isManga(m) === (kind === 'manga') && (fits(m, k) || isCalled(m, k, name) || misread(m, k)))].sort((a, b) => worth(b, k) - worth(a, k)).slice(0, 1);
};
/** The show's own name counts twenty times as much as part of a name, or another name for it: "Demon Slayer" is also what a show hardly anyone knows is called. */
const worth = (m: Media, k: string) => (m.popularity ?? 0) * ([m.title.english, m.title.romaji, m.title.native].some((t) => t && squash(bare(t)).replace(/^the/, '') === k.replace(/^the/, '')) ? 20 : isCalled(m, k) ? 4 : 1);

/** Tags none of our lists know. Kitsu finds candidates; only one whose name is exactly the tag counts. */
async function askKitsu(tags: string[], kind: MediaKind): Promise<Media[]> {
  const got = await Promise.all(tags.map((t) => kitsuIds(t, kind).catch(() => ({ al: [], mal: [] }))));
  const all = await byIds(kind, [...new Set(got.flatMap((g) => g.al.slice(0, 5)))], [...new Set(got.flatMap((g) => g.mal.slice(0, 5)))]);
  return tags.flatMap((t) => all.filter((m) => fits(m, t)).sort((x, y) => (y.popularity ?? 0) - (x.popularity ?? 0)).slice(0, 1));
}

// ───────────── Weighing it ─────────────
const SAYS_MANGA = /manga|manhwa|manhua|webtoon|\bread(?:ing)?\b|\bchapters?\b/i;
const SAYS_ANIME = /anime|\bepisodes?\b|\bamv\b|\bwatch(?:ing)?\b/i;

export interface Found {
  found: FoundTitle[];
  /** The only one the video is surely about: may be saved without asking. */
  one: Media | null;
  /** How many different things speak for the first one. */
  kinds: number;
  /** It recommends several. */
  list: boolean;
  /** The nearest there is when nothing is certain. */
  guesses?: FoundTitle[];
}

/** All that points to one show (its seasons count together). */
interface Case {
  caption: boolean;
  everyday: boolean;
  compared: boolean;
  listed: boolean;
  spoken: boolean;
  screen: boolean;
  /** Said once in passing, or somewhere in a longer line: maybe only mentioned. */
  passing: boolean;
  maker: boolean;
  /** The description says it in so many words: "Anime - Fullmetal Alchemist". */
  labelled: boolean;
  /** People who answered with this name, and people who just talk about it. */
  answers: Set<string>;
  talk: Set<string>;
  /** Characters of it that are named, and by whom. */
  who: { name: string; maker: boolean }[];
  scenes: Scene[];
  /** Only good for a guess: a scene that looks a little like it, a character known by first name alone. */
  faint: Set<string>;
  /** Who is called by name in it fits this show and hardly another. */
  fits?: string;
}
const FLAGS = ['caption', 'everyday', 'compared', 'listed', 'spoken', 'screen', 'passing', 'maker', 'labelled'] as const;
const blank = (): Case => ({ caption: false, everyday: false, compared: false, listed: false, spoken: false, screen: false, passing: false, maker: false, labelled: false, answers: new Set(), talk: new Set(), who: [], scenes: [], faint: new Set() });

/** A scene this alike counts together with others; trace.moe itself calls less than 0.9 a wrong answer. */
export const ALIKE = 0.9;

const OPENER = /^(?:that['’]?s the title:?\s*)?(?:(?:it'?s|its|this is|that'?s|thats|the)\s+)?(?:(?:the\s+)?(?:anime|manga|manhwa|show|series)?\s*(?:name|title)?\s*(?:is|it'?s)?\s*(?:called|from)?)\s*[:\-–>]*\s*/i;
/** "It's not X", but not "I Don't Want to Be Duke's Adopted Daughter-in-Law". */
const DENIES = /^(?:no|nah|nope|not)\b|\b(?:is|its|it['’]s|that['’]?s|this|was) not\b|\b(?:isn|wasn|ain)['’]?t\b|\b(?:don['’]?t|do not|doesn['’]?t|didn['’]?t) (?:think|know|believe|look|say|mean)\b|\bwrong\b/i;
/** "SUMMER", "January": the heads of a list, not what is in it. */
const HEADING = /^(?:winter|spring|summer|fall|autumn|january|february|march|april|may|june|july|august|september|october|november|december|movies?|films?|returning|sequels?|new|tba|tbd|unknown)(?:\d{4})?$/;
/** "Arigato": an answer, but no name (there are shows called that, too). */
const THANKS = /^(?:arigat\w*|thank\w*|thanx|thx|ty|tysm|domo\w*|gomen\w*|sorry|please|plz|pls|welcome|name|anime|idk|same|yes|yeah|okay)$/;
/** The name in "it's called Horimiya 😭": what is left without the wrapping. */
const answered = (t: string) =>
  t.replace(/@[\w.-]+/g, ' ').replace(/[^\p{L}\p{N}\s'’:;.,!?×&/-]/gu, ' ').trim().replace(OPENER, '').replace(/\s+(?:season|s)\s*\d+.*$/i, '').replace(/[\s.,!?]+$/, '').replace(/\s+(?:bro|btw|ur welcome|you'?re welcome|it'?s (?:so )?(?:good|peak)|anime|manga)$/i, '').trim();
const SAYS_NAME = /^(?:it'?s called|its called|(?:the )?(?:anime|manga|show)?\s*(?:name|title)\s*(?:is|:|-)|(?:anime|manga)\s*[:-])/i;
/** "I'm pretty sure the anime is Zom 100 for those who were wondering", "Name anime is : Zom 100". */
const IT_IS = /\b(?:the|this|name(?: of)?(?: the| this)?)\s+(?:anime|manga|manhwa|show)(?:['’]s name)?\s+is\b|\bepisode\s+\d+\b[^.\n]{0,40}\bof\s+(?=\p{Lu})/iu;

/** Whole titles in running text, the longest first: "Featured: The Insipid Prince's Furtive Grab for the Throne Tomb Raider King
 * Black Torch", or in speech "The faraway Paladin, a boy raised by …". What it is compared with is left out. */
function titlesIn(text: string, titles: Map<string, number[]>, close = false): string[] {
  const got: string[] = [];
  for (const line of text.replace(TAG, ' \n').split(/(?<=[.!?])\s+|\n/)) {
    const at = line.search(AGAINST);
    const l = at >= 0 ? line.slice(0, at) : line;
    // After "Featured anime:" one word is a title too.
    const listed = l.search(/\b(?:featur(?:ed|ing)|list|titles?|animes?|manga|shows?|includ(?:es|ing))\b[^:.]{0,20}:/i);
    const words = [...l.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’&!?.-]*/gu)].map((m) => ({ w: m[0], at: m.index }));
    let fuzzy = 30;
    for (let i = 0; i < words.length; ) {
      let used = 0;
      if (/^[\p{Lu}\p{N}]/u.test(words[i].w) && !LIKE.test(l.slice(Math.max(0, words[i].at - 30), words[i].at)) ) {
        for (let n = Math.min(16, words.length - i); n > 0 && !used; n--) {
          const said = l.slice(words[i].at, words[i + n - 1].at + words[i + n - 1].w.length);
          const k = squash(said);
          const enough = listed >= 0 && words[i].at > listed ? k.length >= 4 : n >= 2 && k.length >= 9 && (n >= 3 || k.length >= 12 || /^\p{Lu}/u.test(words[i + n - 1].w));
          if (enough && titles.has(k) && CLONE.test(l.slice(words[i + n - 1].at + words[i + n - 1].w.length))) used = n;
          else if (enough && titles.has(k)) [used] = [n, got.push(said)];
        }
        if (!used && close && fuzzy-- > 0) for (let n = Math.min(9, words.length - i); n >= 3 && !used; n--) {
          const k = squash(l.slice(words[i].at, words[i + n - 1].at + words[i + n - 1].w.length));
          const real = k.length >= 15 && nearly(k, titles, true);
          if (real) [used] = [n, got.push(real)];
        }
      }
      i += used || 1;
    }
  }
  return [...new Set(got)];
}

/** The names of a list written in one go: "1. Ahiru no Sora (2019) Sora is … 2. Buzzer Beater", "sk8 the infinity - Haikyuu - free!". */
function rowsIn(text: string, has: (k: string) => boolean): string[] {
  const plain = text.replace(TAG, '\n');
  const got: string[] = [];
  // Numbered: the name is the beginning, as far as there is a title called that.
  const at = plain.split(/(?:^|\s)#?\d{1,2}\s*[.)]\s+(?=[\p{L}\p{N}"'“.])/u).slice(1);
  if (at.length >= 3)
    for (const l of at) {
      const w = l.split(/\n|\s\(/)[0].trim().split(/\s+/).slice(0, 16);
      for (let n = w.length; n > 0; n--) if (has(squash(w.slice(0, n).join(' ')))) {
        got.push(w.slice(0, n).join(' '));
        break;
      }
    }
  // With dashes, commas or dots between them: only where most of them are titles, or it is a sentence.
  for (const sep of [/\s[-–—•·|/]\s/, /,\s*(?:and\s+|&\s*|y\s+|e\s+)?/, /\n/]) for (const l of sep.source === '\\n' ? [plain] : plain.split('\n')) {
    const parts = l.replace(/^[^:]*:\s*/, sep.source === '\\n' ? '$&' : '').split(sep).map((x) => x.replace(NUMBER, '').replace(/\s*\(.*$/, '').replace(/[\s.!]+$/, '').trim()).filter(Boolean);
    const good = parts.filter((x) => x.split(/\s+/).length <= 12 && has(squash(x)));
    if (good.length >= 3 && good.length * 2 >= parts.length) got.push(...good);
  }
  return [...new Set(got)];
}

/** "Genre: Romance", "Main Characters: Noa and Ibuki": below a title, never one. */
const ABOUT_IT = /^[^\p{L}\p{N}]*(?:genres?|status|volumes?|vols?|chapters?|episodes?|(?:main |side )?characters?|mangaka|authors?|artists?|art|story|writers?|written|illustrat(?:or|ed)|studios?|publish(?:er|ed)|serialized|released?|year|date|rating|score|demographics?|tags?|themes?|music|songs?|bgm|credits?|socials?|contact|e?mail|tropes?|plot|synopsis|summary|where to (?:watch|read)|(?:watch|read|available) (?:it )?(?:on|at))\b[^:\n]{0,24}[:：]/iu;
/** Links to other places and videos, not to a title. */
const ELSEWHERE = /instagram|twitter|tiktok|discord|patreon|facebook|twitch|spotify|goodreads|pinterest|reddit|ko-?fi|paypal|youtu\.?be|playlist|website|subscribe|follow|support|business|music/i;
/** A line of a list: it starts with a number, a time or a sign, or the same words stand in two places. */
const LIST_LINE = /^\s*(?:[^\p{L}\p{N}\s"'“‘(]|\(?\d{1,2}(?:[:.)]|\s*[-–]))/u;

/** "3.", "💗 5.", "•" in front of a name. */
const NUMBER = /^[^\p{L}\p{N}]*(?:\(?\d{1,2}(?::\d{2}){1,2}\)?(?:\s*[-–—|]\s*\d{1,2}(?::\d{2}){1,2})?[^\p{L}\p{N}]*)?(?:#?\d{1,2}\s*[.):-]+\s*|[•*-]\s*)?/u;

/** Names in speech said after a number ("No. 3, Arslan Senki.") or after words that announce one. */
function announcedIn(t: string): string[] {
  const numbered = [...t.matchAll(/(?:\bno\.?|\bnumber|#)\s*(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)[,.:]?\s+([^.,!?]{3,50})/gi)].map((m) => m[1]);
  // Written down without capitals: what comes after the words that announce a name.
  const announced = [...t.matchAll(/\b(?:(?:first|next|second|third|last|lastly|then)(?: up| one)?,? (?:is|we(?:'ve)? (?:got|have))|(?:check out|(?:it's|is|anime|show) called))\s+([^.,!?]{3,50})/gi)].map((m) => m[1]);
  return [...new Set([...numbered, ...announced].map((x) => x.trim()))];
}
/** Several words written with capitals. */
const capitalsIn = (t: string) => [...t.matchAll(/\p{Lu}[\p{L}\p{N}'’-]*(?:[ :]+(?:(?:of|the|to|no|na|and|wa|ga|ni|in|a|x)\s+)*\p{Lu}[\p{L}\p{N}'’-]*)+/gu)].map((m) => m[0].trim());
/** "And Hitori no Shita" starts with a word of the sentence, not of the name. */
const startless = (n: string) => n.replace(/^(?:(?:And|But|So|Then|If|With|For|In|On|From|Also|Next|Watch|First|Second|Third|Finally|Number|Like)\s+)+(?=\p{Lu})/u, '');
const spokenNames = (t: string) => [...new Set([...announcedIn(t), ...capitalsIn(t)])];

/** "… features A, B, and C" → A, B, C. "from A and B to …" → A, B. */
function inARow(s: string): string[] {
  const parts = s.split(/,\s*(?:and\s+|&\s*)?|\s+to\s+(?=\p{Ll})/u).map((p) => p.trim());
  const start = (p?: string) => p?.match(/\b(?:features?|featuring|includes?|including|like|from|with|are|is|:)\s+(?!.*\b(?:features?|featuring|includes?|including|from|with)\s)(.+)$/i)?.[1];
  // "… to add to your list, from A and B to …": the row starts where one of those words is.
  const at = Math.max(0, parts.findIndex((p) => start(p)));
  // "Featuring anime like Deca-Dence"
  const first = start(parts[at])?.replace(/^(?:\p{Ll}+\s+)*(?:like|such as)\s+/u, '');
  const all = [first, ...parts.slice(at + 1)].filter((p): p is string => !!p);
  return all.flatMap((p) => (/\sand\s/.test(p) ? [p, ...p.split(/\s+and\s+/)] : [p])).filter((p) => /^\p{Lu}/u.test(p) && p.split(/\s+/).length <= 9);
}

const GENRES: [RegExp, string][] = [
  [/romance|love ?story|romantic|couple/i, 'Romance'], [/horror|scary|creepy/i, 'Horror'], [/comedy|funny|hilarious/i, 'Comedy'], [/sports?\b/i, 'Sports'], [/slice ?of ?life|wholesome|cozy|healing/i, 'Slice of Life'],
  [/psychological|mind ?(?:games?|bending|fuck)/i, 'Psychological'], [/thriller|suspense/i, 'Thriller'], [/mystery|detective/i, 'Mystery'], [/mecha|robots?\b/i, 'Mecha'], [/sci-?fi|cyberpunk/i, 'Sci-Fi'], [/isekai/i, 'Isekai'], [/(?<!isekai.*)(?:fantasy|magic)/i, 'Fantasy'],
  [/\bsad\b|sadanime|cry|emotional|depress/i, 'Drama'], [/fight|\bbattles?\b|action|badass|sakuga|martial ?arts|\bop mc\b/i, 'Action'], [/adventure/i, 'Adventure'], [/supernatural|demons?\b|vampires?/i, 'Supernatural'],
];
/** Nothing at all to go by but what kind of show it is: the best known of that kind, from memory. */
function ofItsKind(v: VideoText, kind: MediaKind, not: Set<number>): FoundTitle[] {
  const fit = GENRES.filter(([re]) => re.test(v.caption)).map(([, g]) => g).slice(0, 3);
  if (!fit.length) return [];
  const known = [...cards.values()].filter((m) => isManga(m) === (kind === 'manga') && !not.has(m.id) && !/\b(?:season|part|cour)\b|\bII+\b/i.test(`${m.title.english} ${m.title.romaji}`));
  while (fit.length > 1 && known.filter((m) => fit.every((g) => (m.genres?.includes(g) || m.tags?.some((t) => t.name === g)))).length < 3) fit.pop();
  return known.filter((m) => fit.every((g) => (m.genres?.includes(g) || m.tags?.some((t) => t.name === g)))).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 5)
    .map((media) => ({ media, sure: false, guess: true, why: [`A well-known ${fit.join(' and ').toLowerCase()} ${kind}, like the caption says`] }));
}

/**
 * "CLASSROOM" and, a moment later, "OF THE EEIRE": a name in big letters over two lines, read one line at a time and with
 * letters wrong. Two lines close to each other that together are, but for a letter in seven, the name of a well-known show.
 */
function torn(lines: string[], known: [name: string, id: number][]): number[] {
  // How often each letter is in it: compared first, because that costs next to nothing.
  const count = (k: string) => {
    const c = new Int8Array(26);
    for (let i = 0; i < k.length; i++) {
      const at = k.charCodeAt(i) - 97;
      if (at >= 0 && at < 26) c[at]++;
    }
    return c;
  };
  const names = known.filter(([n]) => n.length >= 13 && n.length <= 45 && /^[\x20-\x7f]+$/.test(n)).map(([n, id]) => ({ n, id, most: Math.floor(n.length / 7), c: count(n) }));
  const read = lines.map((l) => l.replace(NUMBER, '').trim()).filter((l) => l.split(/\s+/).length <= 5 && !/\p{Ll}{3}/u.test(l.replace(/\b\p{Lu}\p{Ll}+/gu, ''))).map(squash).filter((k) => k.length >= 3 && k.length <= 40);
  const got = new Set<number>();
  const seen = new Set<string>();
  for (let i = 0; i < read.length; i++) for (let j = i + 1; j < Math.min(read.length, i + 9); j++) for (const k of [read[i] + read[j], read[j] + read[i]]) {
    if (k.length < 13 || seen.has(k)) continue;
    seen.add(k);
    const c = count(k);
    for (const x of names) {
      if (Math.abs(x.n.length - k.length) > x.most || got.has(x.id)) continue;
      let off = 0;
      for (let l = 0; l < 26 && off <= 2 * x.most; l++) off += Math.abs(c[l] - x.c[l]);
      if (off <= 2 * x.most && apart(k, x.n, x.most) <= x.most) got.add(x.id);
    }
  }
  return [...got];
}

/**
 * Titles put together from what could be read of them: "EMINENCE" and "IN SHADOW" in two pictures, "REZERO - STARTING LFE IN
 * ANOTHER". A piece counts only when it is part of the name of one show and no other that people know. `whole`: at least
 * seven tenths of the name were read. `part`: a word only this show has in its name, or a good third of it.
 */
function pieced(lines: string[], shows: Media[], common: (k: string) => boolean, known: Iterable<string> = []): { whole: number[]; part: number[] } {
  // (Single letters around a word are specks.)
  const read = [...new Set(lines.flatMap((l) => {
    const t = l.replace(NUMBER, '').replace(/(?<![\p{L}\p{N}'’])\p{L}(?![\p{L}\p{N}'’])/gu, ' ');
    return /^[^\p{Ll}]*$/u.test(t) || /^\P{L}*\p{Lu}/u.test(t) ? [squash(t)] : [];
  }))].filter((k) => k.length >= 5 && k.length <= 60 && !KIND_OF.test(k));
  const keys = read.filter((k) => k.length >= 6 && !common(k));
  const rootOf = (m: Media) => squash(showName(mainTitle(m.title.romaji ?? m.title.english ?? '')));
  const all = shows.map((m) => ({ m, root: rootOf(m), names: [...new Set([m.title.english, m.title.romaji].filter((t): t is string => !!t).flatMap((t) => [squash(bare(t)), squash(showName(mainTitle(t)))]))].filter((n) => n.length >= 6 && !common(n)) }));
  const got = new Map<string, { m: Media; names: string[]; hits: Set<string> }>();
  const hit = (x: (typeof all)[number], k: string) => {
    const had = got.get(x.root);
    if (!had) got.set(x.root, { m: x.m, names: x.names, hits: new Set([k]) });
    else had.hits.add(k);
  };
  const every = [...known];
  const elsewhere = (k: string, own: string[]) => k.length < 12 && every.some((n) => n.includes(k) && !own.some((o) => n.includes(o) || o.includes(n)));
  for (const k of keys) {
    const inside = all.filter((x) => x.names.some((n) => n.includes(k)));
    const roots = new Set(inside.map((x) => x.root));
    // ("Next Door": the shows at hand have it once, but there are others.)
    if (roots.size === 1 && !elsewhere(k, inside.flatMap((x) => x.names))) hit(inside.sort((a, b) => (b.m.popularity ?? 0) - (a.m.popularity ?? 0))[0], k);
    // The beginning of a long name with a letter or two read wrong.
    else if (!roots.size && k.length >= 15) {
      const near = all.filter((x) => x.names.some((n) => n.length > k.length && n[0] === k[0] && [0, 1, -1].some((d) => apart(k, n.slice(0, k.length + d), 2) <= 2)));
      if (new Set(near.map((x) => x.root)).size === 1) hit(near[0], near[0].names.map((n) => n.slice(0, k.length)).find((n) => apart(k, n, 3) <= 3) ?? k);
    }
  }
  const whole: number[] = [];
  const part: number[] = [];
  // "PARANOIA" and "AGENT": everyday words, but together they are nearly all of a name.
  const both = all.filter((x) => !got.has(x.root) && x.names.some((n) => {
    const in1 = read.filter((k) => k.length < n.length && n.includes(k));
    if (in1.length < 2 || n.length < 11) return false;
    const on = new Uint8Array(n.length);
    for (const k of in1) on.fill(1, n.indexOf(k), n.indexOf(k) + k.length);
    return on.reduce((a, b) => a + b, 0) >= 0.9 * n.length;
  }));
  if (new Set(both.map((x) => x.root)).size <= 3) for (const x of both) if (!whole.includes(x.m.id)) whole.push(x.m.id);
  for (const { m, names, hits } of got.values()) {
    const share = Math.max(...names.map((n) => {
      const on = new Uint8Array(n.length);
      for (const k of hits) {
        const at = n.indexOf(k);
        if (at >= 0) on.fill(1, at, at + k.length);
      }
      const sum = on.reduce((a, b) => a + b, 0);
      return sum >= 9 ? sum / n.length : 0;
    }));
    if (share >= 0.7) whole.push(m.id);
    else if (share >= 0.33) part.push(m.id);
  }
  // "… Cheat Skill in Another World" was read too: "ANOTHER" and "WORLD" are its end, not a show of their own.
  const inLonger = (id: number) => all.some((x) => x.m.id === id && x.names.some((n) => read.some((k) => k.length > n.length + 3 && k.includes(n)) && !read.includes(n)));
  return { whole: whole.filter((id) => !inLonger(id)), part };
}

/**
 * The titles a video names, surest first; when none is certain, the closest guesses after them. `last` is false while there
 * is more to come: then it only asks for what looks most like a name, so that AniList's 30 a minute are left for the end.
 */
/** "best anime op, best anime new, best anime naruto, …": search words by the dozen say nothing about this video. */
const SEARCHED = /^(?:anime|manga|manhwa|best|top|new|must|watch|shorts?|edits?|movies?|series|season|episodes?|list|release|date|recommendations?|hindi|english|sub|dub(?:bed)?|full|explained|psychological|horror|thriller|romance|action|isekai|comedy|fantasy|school|love|winter|spring|summer|fall|autumn|songs?|openings?|fights?|moments|scenes|with|from|the|and|for|that|you|\d+)$/i;
const unwalled = (extra: string) => {
  const out = (t: string) => {
    const p = t.split(',').map((x) => x.trim()).filter(Boolean);
    // ("sss class revival hunter anime, revival hunter release date, …": those are all of one show, and that's the one.)
    const said = new Map<string, number>();
    for (const x of p) for (const w of new Set(x.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])) if (!SEARCHED.test(w)) said.set(w, (said.get(w) ?? 0) + 1);
    if (Math.max(0, ...said.values()) >= Math.max(4, p.length / 5)) return false;
    return p.length >= 20 && p.filter((x) => /anime|manga|manhwa|^#|\bedits?\b|\bshorts\b/i.test(x) && x.length <= 45).length >= p.length / 2;
  };
  return out(extra) ? '' : extra.split('\n').filter((l) => !out(l)).join('\n');
};
/** Games with anime in their name have units and codes, not shows: "Anime Defenders Units Tier List". */
const A_GAME = /\broblox\b|\banime\s?(?:defenders|vanguards|adventures|guardians|last stand|reborn|rivals|fighters|fighting simulator|champions|saga|rangers|crusaders|spirits|overload|rift|expeditions|dimensions|souls|catchers?|card (?:clash|battle))\b/i;
/** What only a title stands in front of. */
const OFFICIAL = /\bofficial\b|\btrailer\b|\bteaser\b|\bPV\s?\d?\b|\bTV anime\b|\banime (?:series|adaptation) (?:coming|premieres?|announced)\b|\bmain visual\b/i;
/** "3 facts about NARUTO": that one is what it's about, whoever else is named below. */
const ABOUT = /\b(?:facts?|secrets?|things|details?|moments|questions|theor(?:y|ies)|mysteries|lies|mistakes|plot ?holes)\b[^\n#|]{0,30}\b(?:about|in|from|of)\s+(?:the\s+)?([^\n#|?!.]{3,60})/iu;

/** "Anime like Solo Leveling, Frieren and Kaiju No. 8 are returning": those are meant, not compared with. */
const naming = (t: string) =>
  t.replace(/\b(animes?|manga|manhwas?|shows|series|titles|sequels)\s+(?:like|such as)\s+(?=((?:(?!\b(?:you|if|but|then|try|watch)\b)[^!?\n]){4,220}?)\s(?:are|will|have|get|return|come|came|drop)\b)/gi, (all, what: string, _l, at: number) => (/\b(?:if|love[ds]?|liked?|enjoy(?:ed)?|fans?|similar|more|another|than|other)\b[^.!?\n]*$/i.test(t.slice(Math.max(0, at - 50), at)) ? all : `${what}: `));

export async function findTitles(page: VideoText, c: Clues = NO_CLUES, last = true, till = Infinity): Promise<Found> {
  page = { ...page, extra: naming(unwalled(page.extra)) };
  let got = await namedTitles(page, c, last);
  // Nothing certain, and AniList had to rest for a moment while it was asked: better a little later than not at all.
  if (last && !aniReady() && !got.found.some((f) => f.sure)) {
    // (With something to show already, not for long.)
    for (let n = 0; n < (got.found.length ? 24 : 80) && !aniReady() && Date.now() < till; n++) await new Promise((ok) => setTimeout(ok, 250));
    const again = await namedTitles(page, c, last);
    if (again.found.length >= got.found.length || again.found.some((f) => f.sure)) got = again;
  }
  if (!last || got.found.some((f) => f.sure)) return got;
  const had = new Set(got.found.map((f) => f.media.id));
  const called = (m: Media) => squash(showName(mainTitle(m.title.romaji ?? m.title.english ?? '')));
  const near = [...new Map((got.guesses ?? []).filter((g, i, all) => all.findIndex((o) => called(o.media) === called(g.media)) === i).filter((g) => !had.has(g.media.id)).map((g) => [g.media.id, g])).values()].slice(0, 6);
  for (const g of near) had.add(g.media.id);
  const kind: MediaKind = SAYS_MANGA.test(page.caption) && !SAYS_ANIME.test(page.caption) ? 'manga' : 'anime';
  if (got.found.length + near.length >= 3) return { ...got, found: [...got.found, ...near] };
  // What it is about: said in the caption, by the speaker, or below the video.
  const told = [page.caption, c.spoken, page.extra.split('\n').filter((l) => !ELSEWHERE.test(l) && !OF_CHANNEL.test(l)).join(' ').slice(0, 600)].join('\n');
  const themes = got.list ? [] : themesIn(told);
  const plot = (await byThemes(themes, kind).catch(() => [])).filter((p) => !had.has(p.media.id)).map((p): FoundTitle => ({ media: p.media, sure: false, guess: true, why: [`Fits what is said about it: ${p.fits.join(', ').toLowerCase()}`] }));
  return { ...got, found: [...got.found, ...near, ...(plot.length ? plot : got.found.length || near.length ? [] : ofItsKind(page, kind, had))] };
}

/** A name that is both an anime and a manga is asked about, unless something says which. */
async function namedTitles(page: VideoText, c: Clues, last: boolean): Promise<Found> {
  // "0:11 #10 Murim Loan Shark King": a place in a list, not a hashtag.
  // "0:21 Number 10 … 4:23 Number 6": places of a countdown, not the anime No. 6.
  const PLACE = /^[\s\d:().–-]*(?:number|no\.?|#)\s*\d+\s*$/i;
  const rows = withoutChannel(page.extra.split('\n'));
  const about = (rows.filter((l) => PLACE.test(l)).length >= 3 ? rows.filter((l) => !PLACE.test(l)) : rows).join('\n');
  const v = { ...page, extra: about.replace(/(^|\s)#(\d{1,2})[.):]?[ \t]+(?=\S)/g, '$1$2. ') };
  const manga = SAYS_MANGA.test(v.caption);
  const anime = SAYS_ANIME.test(v.caption);
  const first: MediaKind = manga && !anime ? 'manga' : 'anime';
  const other: MediaKind = first === 'manga' ? 'anime' : 'manga';
  const a = await judge(v, c, first, last);
  if (!last && first === 'anime') return a;
  if (first === 'manga' && a.list && a.found.some((f) => f.sure)) await onlyAnime(a, v, c);
  if (!a.found.some((f) => f.sure)) {
    const b = await judge(v, { ...c, scenes: [] }, other, last);
    // The video says anime, but only the manga of it was found: the anime is what it means.
    if (anime !== manga) await Promise.all([swap(b, first)]);
    // It talks about manga: an anime without one, that hardly anyone knows, is a name that only happens to be the same.
    if (first === 'manga') b.found = b.found.filter((f) => isManga(f.media) || (f.media.popularity ?? 0) >= WELL_KNOWN);
    if (b.one && !b.found.some((f) => f.media.id === b.one!.id)) b.one = null;
    const both = [...(a.guesses ?? []), ...(b.guesses ?? [])];
    const real = both.filter((g) => !g.why.every((w) => w.startsWith('A well-known')));
    const guesses = a.found.length || b.found.length || real.length ? real : both;
    if (b.found.some((f) => f.sure) || !a.found.length) return { ...b, guesses, found: [...b.found, ...a.found.filter((f) => !b.found.some((g) => g.media.id === f.media.id))].slice(0, 14), one: a.found.length ? null : b.one, list: a.list };
    return { ...a, guesses };
  }
  // Scenes of it are moving pictures: an anime. Otherwise the video has to say which.
  if (a.one && manga === anime && !c.scenes.some((s) => s.alike >= ALIKE)) {
    const called = [a.one.title.romaji, a.one.title.english].filter((t): t is string => !!t);
    await askNames(called, other, 2).catch(() => {});
    const twin = called.flatMap((t) => exactly(t, other))[0];
    const media = twin && (await byIds(other, [twin.id]).catch(() => []))[0];
    if (media) return { ...a, found: [...a.found, { media, sure: true, why: a.found[0].why }], one: null };
  }
  return a;
}

/** "The Beginning After the End" in a row of manhwa: AniList has the anime of it, but not the comic. */
async function onlyAnime(a: Found, v: VideoText, c: Clues) {
  const map = await animeNames().catch(() => ((offline = null), null));
  if (!map) return;
  const own = mangaNames([...(await popular('manga')), ...(await moreManga())]);
  const lines = [...new Set([...c.screen, ...v.extra.split('\n')].map((l) => squash(l.replace(NUMBER, ''))))].filter((k) => k.length >= 12 && map.has(k) && !own.has(k)).slice(0, 10);
  const got = lines.length ? await byIds('anime', [...new Set(lines.flatMap((k) => map.get(k)!))].slice(0, 30)).catch(() => []) : [];
  for (const k of lines) {
    const m = got.filter((x) => (x.popularity ?? 0) >= WELL_KNOWN && [x.title.english, x.title.romaji].some((t) => t && squash(bare(t)) === k)).sort((x, y) => (y.popularity ?? 0) - (x.popularity ?? 0))[0];
    if (m && !a.found.some((f) => f.media.id === m.id || namesOf(f.media).some((n) => squash(n) === k))) a.found.push({ media: m, sure: true, why: [c.screen.some((l) => squash(l.replace(NUMBER, '')) === k) ? 'Written in the video' : 'In the description'] });
  }
  if (a.found.filter((f) => f.sure).length > 1) a.one = null;
}

/** Puts the anime (or manga) of the same name in place of what was found. */
async function swap(b: Found, kind: MediaKind) {
  const called = (m: Media) => [m.title.english, m.title.romaji].filter((t): t is string => !!t);
  await askNames(b.found.slice(0, 6).flatMap((f) => called(f.media).slice(0, 1)), kind, 6).catch(() => {});
  const twins = b.found.map((f) => called(f.media).flatMap((t) => exactly(t, kind))[0]);
  const got = twins.some(Boolean) ? await byIds(kind, twins.flatMap((t) => (t ? [t.id] : []))).catch(() => []) : [];
  b.found = b.found.map((f, i) => ({ ...f, media: got.find((m) => m.id === twins[i]?.id) ?? f.media }));
  if (b.one) b.one = b.found.find((f) => f.sure)?.media ?? null;
}

/** "CH-85 My Daddy Hides His Power": the number isn't part of the name. */
const CHAPTER = /\b(?:ch|chap|chapter|ep|epi|episode)\b[\s.#:-]*\d+(?:\.\d+)?\b[\s:|-]*/gi;
/** "LIKE the video if you found something new!", "TIMESTAMPS:". */
const TO_VIEWERS = /\b(?:like|comment|subscribe|share|save|follow|drop)\b.*\b(?:videos?|below|for (?:more|weekly|daily)|if you|your|this|channel)\b|^\P{L}*(?:time ?stamps?|chapters?|more recommendations?|tags)\P{L}*$/iu;
/** "We edit Blue Lock, Dragon Ball, One-Punch Man and more": about the channel, not about this video. */
const OF_CHANNEL = /\b(?:we|i)\s+(?:edit|post|upload|cover|make|create|animate|draw)\b|\b(?:this|my|our) (?:channel|page)\b|\bwelcome to\b/i;
/** "What you'll find here: • Canon facts (One Piece, Black Clover …)": the channel again, in the lines that follow. */
const CHANNEL_LIST = /\bwhat (?:you(?:['’]ll| will| can)?|to) (?:find|see|expect|get)\b|\bon (?:this|my|our) (?:channel|page)\b.*:\s*$|^\W*about (?:the|this|my|our) (?:channel|page)\b/i;
const withoutChannel = (lines: string[]) => {
  let inside = false;
  return lines.filter((l) => {
    if (CHANNEL_LIST.test(l)) return !(inside = true);
    if (inside && /^\s*(?:[•▪●◦✔✅★☆➤►▶·*–—-]|\p{Extended_Pictographic})/u.test(l)) return false;
    if (l.trim()) inside = false;
    return !OF_CHANNEL.test(l);
  });
};
/** "Name a character who…", "Who is your favourite?": what is named below is what people like. */
const ASKS = /\?|^\W*(?:name|choose|pick|comment|guess|tell me)\b|\bwho(?:'s| is| can| would)\b|\byour (?:fav\p{L}*|top|first|best)\b/iu;
/** "Dororo (24 episodes)", "Ergo Proxy (23 ep sodes)", "CHARLOTTE 13 EPISODES | DUB": the name in front of how long it is. */
const LENGTH = /^(.{4,}?)\s*[([]?\s*\d{1,4}\s*(?:episodes?|ep[il ]{0,2}s?o?des?|eps?)\b(?:[^\p{L}]*\b(?:sub(?:bed)?|dub(?:bed)?|\p{L}{1,4})\b){0,3}[^\p{L}]*$/iu;
async function judge(v: VideoText, c: Clues, kind: MediaKind, last: boolean): Promise<Found> {
  const before = (l: string) => l.match(LENGTH)?.[1].trim();
  const measured = [...c.screen, ...(c.logos ?? [])].map(before).filter((l): l is string => !!l);
  // "SEVENTH TIME LOOP" is written "7th Time Loop".
  const counted = c.screen.flatMap((l) => ((n) => (n >= 0 && l.trim().split(/\s+/).length >= 3 ? [l.trim().replace(/^\S+/, `${n + 1}${['st', 'nd', 'rd'][n] ?? 'th'}`)] : []))(['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'].indexOf(l.trim().split(/\s+/)[0].toLowerCase())));
  // "Number 8 on our list is going to be the Vermillion Mask."
  const next = c.screen.flatMap((l) => /\b(?:number\s*\d+|first|next|last|one|list)\b.*\bbe\s+((?:the\s+)?\S.{3,60}?)[.!]/iu.exec(l)?.[1].trim() ?? []).filter((n) => n.split(/\s+/).length <= 8);
  c = { ...c, screen: [...c.screen, ...measured, ...counted, ...next] };
  const long2 = new Set(measured.map(squash));
  const fresh: Popular = titleIndex().filter((t) => t.kind === kind && !t.isAdult).sort((a, b) => b.popularity - a.popularity).map((t) => ({ id: t.id, names: t.titles.slice(0, 2), other: t.titles.slice(2) }));
  const seen: Popular = seenMedia().filter((m) => isManga(m) === (kind === 'manga') && !m.isAdult && m.format !== 'NOVEL').sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).map((m) => ({ id: m.id, names: [m.title.english, m.title.romaji].filter((t): t is string => !!t), other: m.synonyms ?? [] }));
  const best = await popular(kind);
  const names = nameMap([...best, ...seen, ...fresh]);
  const words = await wordCosts().catch(() => ((common = null), new Map<string, number>()));
  // "#cat" is a cat, not the manga C.A.T.: an ordinary word (or a very short one) needs something else beside it.
  // "Too much aura": any word there is, when the show called that is one few people know.
  const plenty = new Map([...titleIndex().map((t) => [t.id, t.popularity] as const), ...[...cards.values()].map((m) => [m.id, m.popularity ?? 0] as const)]);
  // The best-known list comes without numbers: "Blue Box" on it was taken for two ordinary words.
  for (const t of best) if (!plenty.has(t.id)) plenty.set(t.id, 60_000);
  const isWord = (k: string) => (words.get(k) ?? 99) < Math.log(110_000);
  // "How dare you!?" is also a new show hardly anyone knows. ("Blue Box" isn't one, though its second season is new.)
  const sayings = new Set(titleIndex().filter((t) => t.popularity < 20_000).flatMap((t) => t.titles).filter((n) => ((w) => w.length > 1 && w.length < 5 && w.every((x) => isWord(x)))(bare(n).replace(/\s*(?:season \d+|\d+(?:st|nd|rd|th) season)$/i, '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))).map((n) => squash(showName(mainTitle(n)))));
  const ordinary = (k: string) => EVERYDAY.has(k) || (sayings.has(k) && (plenty.get(names.get(k)?.id ?? 0) ?? 0) < 60_000) || isWord(k) || (words.has(k) && (plenty.get(names.get(k)?.id ?? 0) ?? 0) < 60_000);
  const titles = kind === 'manga' ? mangaNames([...best, ...(await moreManga()), ...fresh]) : await animeNames().catch(() => ((offline = null), null));
  // Known here by its second season only: the app's own list has the show itself.
  if (kind === 'anime') {
    const called = new Map(fresh.map((t) => [t.id, [...t.names, ...t.other]]));
    for (const [k, x] of names) {
      const own = x.part && called.get(x.id)?.some((n) => n.startsWith(x.part!) && MORE_OF.test(n.slice(x.part!.length))) ? titles?.get(k)?.filter((id) => id < x.id) : undefined;
      if (!own?.length) continue;
      // (The first one is the oldest.)
      const first = Math.min(...own);
      names.set(k, { id: first, main: true });
      plenty.set(first, Math.max(60_000, plenty.get(first) ?? 0, plenty.get(x.id) ?? 0));
    }
  }
  // "ONE PIECE FILM: GOD VALLEY", which isn't out: One Piece, not whichever of its films has that in front.
  for (const [k, x] of names) {
    const base = x.part || !x.main ? names.get(k.replace(/(?:themovie|movie|film)$/, '')) : undefined;
    if (base && base.id !== x.id && /(?:movie|film)$/.test(k)) names.set(k, base);
  }
  // Chapters below a video make a list of it when they are numbered or named after shows, not when they tell what happens.
  const chapters = v.extra.split('\n').filter((l) => /^\s*\(?\d{1,2}:\d{2}\b/.test(l)).map((l) => l.replace(NUMBER, ''));
  const times = chapters.filter((l) => /^(?:number|no\.?|#|top)?\s*\d+\b|\b(?:number|#)\s*\d+/i.test(l) || names.has(squash(l)) || titles?.has(squash(l)) || l.split(/\s+[-–—|(]/).some((p) => titles?.has(squash(p)))).length;
  /** "Top 10 …": how many there are. */
  const many = Number(/\btop\s*(\d{1,2})\b|\b(\d{1,2})\s+(?:[\p{L}-]+\s+){0,3}(?:animes?|manga|manhwas?|manhuas?|shows?)\b/iu.exec(v.caption)?.slice(1).find(Boolean) ?? 0);
  let list = many >= 3 || A_LIST.test(v.caption) || A_LIST.test(c.spoken.slice(0, 200)) || A_LIST.test(v.extra.slice(0, 200)) || times >= 4 || (v.shown ?? []).some((t) => A_LIST.test(t)) || c.screen.some((t) => A_LIST.test(t));
  const cases = new Map<number, Case>();
  const of = (id: number) => {
    let x = cases.get(id);
    if (!x) cases.set(id, (x = blank()));
    return x;
  };
  const inText = (t: string, n: Map<string, Known>) => hitsIn(t, n, ordinary, titles, (id) => (plenty.get(id) ?? 0) >= 100_000);
  const note = (h: Hit, where: 'caption' | 'spoken' | 'screen' | 'listed') => {
    if (h.compared) of(h.id).compared = true;
    else if (h.longer) return;
    else if (h.everyday) of(h.id).everyday = true;
    else of(h.id)[where] = true;
  };

  // The caption and its hashtags.
  const likened1 = new Set<number>();
  for (const h of inText(v.caption, names)) {
    if (h.compared) likened1.add(h.id);
    note(h, 'caption');
  }
  // Written out in the caption's own words, not only as a hashtag.
  const inWords1 = new Set(inText(v.caption.replace(TAG, ' \n '), names).filter((h) => !h.compared && !h.longer && !h.everyday).map((h) => h.id));
  // "the Death Note MANGA ending": everyday words, but what comes before the kind of thing is its name.
  for (const m of v.caption.matchAll(/((?:\p{Lu}[\p{L}\p{N}'’:!-]*\s+){2,6})(?=(?:manga|manhwa|anime|ending|movie|MANGA|MANHWA|ANIME|ENDING|MOVIE|Manga|Manhwa|Anime|Ending|Movie)\b)/gu)) {
    const w = m[1].trim().replace(/(?:\s+(?:manga|manhwa|anime|ending|movie))+$/i, '').split(/\s+/);
    const from = w.findIndex((_, i) => w.length - i >= 2 && !!names.get(squash(w.slice(i).join(' ')))?.main && (plenty.get(names.get(squash(w.slice(i).join(' ')))!.id) ?? 0) >= 60_000);
    // ("New Anime Movie", "Best Anime Ending" are no names, whatever is called that.)
    if (from >= 0 && !cases.get(names.get(squash(w.slice(from).join(' ')))!.id)?.compared && !/^(?:the|an?|new|best|top|every|all|my|your|this|next|sad|first|last|final)$/i.test(w[from])) of(names.get(squash(w.slice(from).join(' ')))!.id).caption = true;
  }
  // "Netflix PLUTO Anime Ending EXPLAINED", "Monster Explained in 13 Minutes": one everyday word in front of what only follows
  // a title. It counts when the description and the comments write it as a name again and again.
  const around = [v.extra, ...c.comments.map((x) => x.text)].join('\n');
  for (const m of v.caption.replace(TAG, ' ').matchAll(/(?<![\p{L}\p{N}'’])(\p{Lu}[\p{L}\p{N}!]{3,})\s+(?=(?:anime|manga|manhwa|ending|explained|review|recap|finale)\b)/giu)) {
    const k = squash(m[1]);
    const id = names.get(k)?.main ? names.get(k)!.id : undefined;
    if (!id || (plenty.get(id) ?? 0) < 20_000 || !/^\p{Lu}/u.test(m[1]) || /^(?:best|this|that|anime|manga|movie|series|every|first|last|final|horror|romance|action|sport|sports|school|fantasy|short|shorts|winter|spring|summer|fall|autumn|free|full|epic|dark)$/i.test(m[1])) continue;
    const as = new RegExp(`(?<![\\p{L}])${m[1][0].toUpperCase()}(?:${m[1].slice(1).toLowerCase()}|${m[1].slice(1).toUpperCase()})(?![\\p{L}])`, 'gu');
    if ((around.match(as)?.length ?? 0) >= 2) of(id).caption = true;
  }
  const left: string[] = [];
  const tagged = new Set<number>();
  for (const t of new Set(tagsIn(v.caption))) {
    const k = names.get(t);
    if (k) {
      of(k.id)[ordinary(t) ? 'everyday' : 'caption'] = true;
      tagged.add(k.id);
    }
    else left.push(t);
  }
  // "#naruto #onepiece #jjk #aot …" under every video of a channel, to be found: says nothing about this one.
  // ("Our Top 5 Anime of 2026 … #blackclover #naruto #onepiece #dragonball": four shows or more that stand nowhere but in the hashtags.)
  const onlyTags = new Set(tagsIn(v.extra).flatMap((t) => (names.has(t) && !ordinary(t) && !squash(`${v.caption} ${v.extra.replace(TAG, ' ')} ${c.screen.join(' ')} ${c.spoken}`).includes(t) ? [names.get(t)!.id] : []))).size;
  const wall = onlyTags >= 4 || tagsIn(v.extra).length >= 12 && new Set(tagsIn(v.extra).flatMap((t) => (names.has(t) && !ordinary(t) ? [names.get(t)!.id] : []))).size >= 3;
  const labels = [...v.caption.matchAll(LABEL)].flatMap((m) => [m[1], ...m[1].split(/[|,•]|\s\/\s/)]);
  // "This is Higurashi: When They Cry, and …"
  for (const t of [v.extra, c.spoken]) for (const m of t.matchAll(/\b(?:this(?: (?:anime|show|manga|manhwa|one))? is(?: called)?|(?:anime|show|manga|manhwa)(?:['’]s name)? is(?: called)?|(?:it['’]s|is) called)\s+["“]?(\p{Lu}[^,.!?\n"”]{2,90})/gu)) labels.push(m[1].trim());
  // "TVアニメ『【推しの子】』オープニング主題歌": the show a song or a trailer is for.
  const forShow = new Set([...`${v.caption}\n${v.extra}`.matchAll(/(?:TV|劇場版|テレビ)?アニメ(?:映画|作品)?\s*[『「]([^』」\n]{2,60})[』」]/gu)].map((m) => m[1].trim()));
  if (forShow.size === 1) labels.unshift(...forShow);
  const pieces = v.caption.replace(TAG, '\n').split(/[\n|•»«"“”「」『』()[\]!?:,]|\s[-–—]\s|\.\s/).map((p) => p.replace(/\s+(?:ep|episode|season|s|chapter|ch)\.?\s*\d+.*$/i, '').trim()).filter((p) => p && p.split(/\s+/).length <= 9);

  // Comments: answers to "what anime is this?", and what the maker says.
  const unknown = new Map<string, { name: string; people: Set<string>; maker: boolean; likes: number }>();
  const favourites = (x: Comment) => !x.maker && OWN_LIST.test(x.text) && (x.text.trim().split('\n').length >= 3 || new Set(inText(x.text, names).filter((h) => !h.everyday).map((h) => h.id)).size >= 2);
  /** Every known name in the comments, by its letters. */
  const talkedOf = new Map<string, number>();
  const wanted = c.comments.some((x) => asksName(x.text));
  for (const x of c.comments) {
    // "#hyouka" and nothing else, below a video where people ask for the name.
    const onlyTag = wanted && !x.maker && !x.text.replace(TAG, '').match(/[\p{L}\p{N}]/u) ? [...new Set(tagsIn(x.text))].filter((t) => names.has(t) && !ordinary(t)) : [];
    if (onlyTag.length === 1 && tagsIn(x.text).length <= 2) {
      of(names.get(onlyTag[0])!.id).answers.add(x.by);
      continue;
    }
    // "Anime name: Keijo" on a line of its own, whatever is asked or said on the next one.
    // ("Title: Hero without a class, it's on Disney plus")
    // ("📌 Name:Duchess in ruin")
    const line = x.text.split('\n').map((l) => l.replace(/^[^\p{L}]+(?=\p{L})/u, '')).find((l) => SAYS_NAME.test(l.trim()) && !l.includes('?'))?.replace(/,\s+(?:it['’]?s|it is|you can|and it)\b.*$/i, '');
    const text = line ?? x.text;
    // A comment that is a longer title and nothing else ("Gundam Build Divers Re:Rise"), when nobody was asked for a favourite.
    // ("English title (Japanese title)." is one, too.)
    const isTitle = (t: string) => ((k) => k.length >= 12 && (names.has(k) || !!titles?.has(k)))(squash(t));
    const whole = isTitle(x.text) ? x.text : (x.text.match(/^([^()\n]{6,160}?)\s*\(([^()\n]{6,160})\)[\s.!]*$/)?.slice(1).find(isTitle) ?? '');
    const alone2 = !list && !ASKS.test(v.caption) && !!whole;
    const claims = x.answer || !!line || alone2;
    // Someone's own favourites ("Akame ga Kill, Made in Abyss, …: best animes, watch them") are not what is seen here.
    if (favourites(x)) continue;
    if ((claims || x.maker) && !DENIES.test(text) && !text.includes('?') && !/https?:/.test(text)) {
      const name = whole || answered(text);
      const k = squash(name);
      if (THANKS.test(k)) continue;
      const known = names.get(k) ?? names.get(`the${k}`);
      // ("Kingdom of Ruins" isn't "Kingdom", and one word of a sentence isn't a show nobody knows.)
      const goesOn = (h: Hit) => new RegExp(`^${h.key}of(?!course|all|the)`).test(k.replace(/^the/, ''));
      const inside = known ? [] : [...new Map(inText(name, names).filter((h) => !h.compared && !h.longer && !goesOn(h) && (plenty.get(h.id) ?? 0) >= 1500).map((h) => [h.id, h])).values()];
      // ("why use blood magic" as a reply isn't Blood+: an everyday word has to be most of what is said.)
      const id = known?.id ?? (inside.length === 1 && (!inside[0].everyday || (claims && inside[0].key.length * 2 >= k.length)) ? inside[0].id : undefined);
      if (id) {
        // The maker mentions a show in passing ("my Spy x Family video is up"): not the answer.
        if (x.maker && !SAYS_NAME.test(x.text.trim()) && (known ? k.length : inside[0].key.length) < (x.answer ? 0.35 : 0.6) * squash(x.text).length) of(id).passing = true;
        else if (x.maker) of(id).maker = true;
        else of(id).answers.add(x.by);
      } else if ((claims || x.maker) && k.length >= 4 && name.split(/\s+/).length <= 20) {
        const u = unknown.get(k) ?? { name, people: new Set<string>(), maker: false, likes: 0 };
        // "the dukes" finds nothing on AniList, "the duke's" does.
        if (/['’]/.test(name) && !/['’]\p{L}.*['’]\p{L}/u.test(u.name)) u.name = name;
        u.people.add(x.by);
        u.maker ||= x.maker;
        u.likes += x.likes;
        unknown.set(k, u);
      }
    } else if (!list && !/\?(?!!)/.test(x.text) && !DENIES.test(x.text) && IT_IS.test(x.text) && ((l) => l.size === 1)(new Set(inText(x.text, names).filter((h) => !h.everyday && !h.compared && !h.longer).map((h) => h.id)))) of(inText(x.text, names).find((h) => !h.everyday && !h.compared && !h.longer)!.id).answers.add(x.by);
    else if (!x.text.includes('?')) for (const h of inText(x.text, names)) if (!h.compared && !h.longer) {
      if (!h.everyday) of(h.id).talk.add(x.by);
      // ("That fishing one" is no word about the film Fishing: an everyday word has to be a show people know.)
      if (h.key.length >= 6 && (!h.everyday || (plenty.get(h.id) ?? 0) >= 20_000)) talkedOf.set(h.key, h.id);
    }
  }
  // "biue Bex": letters that look alike were mixed up, and only one well-known show is written like that.
  let longOnes: [string, number][] | null = null;
  // (Of shows people know, and each show once: seasons have the same name in front.)
  const longNames = () => (longOnes ??= [...names].filter(([n, x]) => n.length >= 14 && /^[\x20-\x7f]+$/.test(n) && (plenty.get(x.id) ?? 0) >= 8000).map(([n, x]) => [lookalike(n), x.id] as [string, number]));
  for (const l of c.logos ?? []) {
    // ("RECOMMENDATIONS" isn't "A Gentle Noble's Vacation Recommendation".)
    const k = squash(l.replace(/\S*(?:recomm|commend|anime|manga|manhwa|subscrib|moment|season|episode)\S*/gi, ' '));
    if (k.length < 6) continue;
    const ids = new Set([...names].filter(([n]) => n.length === k.length && lookalike(n) === lookalike(k)).map(([, x]) => x.id));
    if (ids.size === 1) of([...ids][0]).faint.add('A logo in it looks like its name');
    // "of Bunny Girl Scapa": most of a long name, with some letters wrong.
    else if (!ids.size && k.length >= 13) {
      const near = partOf(k, longNames());
      if (near) of(near).faint.add('Most of its name was read in a logo');
    }
  }
  // The same in fancy letters, and "started the year with Blue box" below it: neither would do alone.
  // ("like monsters", "another w…": an everyday word is a name only where nothing else stands with it.)
  for (const [k, id] of talkedOf) if (isWord(k) ? c.screen.some((l) => squash(l) === k && /^\P{L}*\p{Lu}/u.test(l)) : c.screen.some((l) => ((t) => Math.abs(t.length - k.length) <= 2 && apart(t, k, 9) <= Math.max(1, Math.floor(k.length * 0.3)))(squash(l)))) of(id).screen = true;
  // "Animes: #1-Gintama #2-Full Metal Panic": someone wrote down what is in it.
  const noted: { name: string; by: string; maker: boolean; all?: boolean }[] = [];
  for (const x of c.comments) {
    if (favourites(x)) continue;
    // One name on each line, without numbers. As many as the video has: that is its list.
    const plainRows = x.text.split('\n').map((l) => l.replace(NUMBER, '').trim()).filter(Boolean);
    if (plainRows.length >= 4 && plainRows.length <= 30 && !/[?]/.test(x.text) && !/^\s*#?\d/m.test(x.text) && plainRows.every((l) => l.split(/\s+/).length <= 14 && !/[.!]\s+\p{L}/u.test(l))) {
      for (const l of plainRows) if (squash(l).length >= 4) noted.push({ name: l, by: x.by, maker: x.maker, all: many >= 4 && Math.abs(plainRows.length - many) <= 1 });
      continue;
    }
    const rows = [...x.text.matchAll(/(?:^|\s)(?:#|no\.?\s*)?(\d{1,2})\s*[-–.):]+\s*([^\n#]+?)(?=\s*(?:\n|$|#\d|\s(?:no\.?\s*)?\d{1,2}\s*[-–.):]))/gi)];
    if (rows.length < 2 || x.text.includes('?') || rows.some((r, i) => i && Number(r[1]) === Number(rows[i - 1][1]))) continue;
    for (const r of rows) if (squash(r[2]).length >= 4 && r[2].split(/\s+/).length <= 14) noted.push({ name: r[2].replace(/\s*\((?:ep|s\d|season)[^)]*\)\s*$/i, '').trim(), by: x.by, maker: x.maker });
  }
  // Rows of a list are titles: two of them known to be one.
  const listing = new Set([...new Set(noted.map((n) => n.by))].filter((by) => noted.filter((n) => n.by === by && [squash(n.name), `the${squash(n.name)}`].some((k) => names.has(k) || titles?.has(k))).length >= 2));
  noted.splice(0, noted.length, ...noted.filter((n) => listing.has(n.by)));
  if (noted.length) list = true;
  const asked = [...unknown.values()].sort((a, b) => Number(b.maker) - Number(a.maker) || b.people.size - a.people.size || b.likes - a.likes).slice(0, 3);

  // What is said, and shown as text.
  // Named once in an explanation ("think of early Naruto") is not what it is about: it has to be announced, or said again.
  const spoken = inText(c.spoken, names);
  const often = (h: Hit) => spoken.filter((x) => x.id === h.id && !x.compared).length >= 2;
  for (const h of spoken) if (h.compared || h.everyday || often(h)) note(h, 'spoken');
    else if (!h.longer) of(h.id).passing = true;
  const screen = [...(v.shown ?? []), ...c.screen];
  // The name has to be most of what is written there; in a subtitle it is only something being said.
  // ("Ghost Story" is also what some call Bakemonogatari: everyday words have to be a show's own name.)
  const onlyWords = (l: string) => l.split(/[^\p{L}\p{N}]+/u).filter(Boolean).length <= 3 && l.split(/[^\p{L}\p{N}]+/u).filter(Boolean).every((w) => isWord(squash(w)));
  // "Blue Box", and nothing else on that line: two everyday words, and the name of a show nearly everyone knows.
  const itself = (l: string, h: Hit) => h.everyday && !h.compared && !EVERYDAY.has(h.key) && !!names.get(h.key)?.main && (plenty.get(h.id) ?? 0) >= 60_000 && /^\S*\p{Lu}\S*\s+\S*\p{Lu}/u.test(l.replace(NUMBER, '').trim()) && squash(l.replace(NUMBER, '')) === h.key;
  // "from the same studio / of Fullmetal Alchemist.": the second half of a subtitle, about something else.
  const later1 = new Set(c.screen.flatMap((l, i) => (/\bsame\s+(?:author|studio|creators?|makers?|people|director|team|mangaka|writer)\s*(?:of|as|who made|behind)?\s*$|\b(?:yo)?u\s+(?:liked?|loved?|enjoyed)\s*$/i.test(l) ? c.screen.slice(i + 1, i + 3) : [])));
  const halfway = (l: string) => later1.has(l) || /^(?:of|from|like|as|than|by)\s/.test(l) || /\bsame\b.*\b(?:of|as)\s/.test(l);
  for (const l of screen) for (const h of inText(l, names)) if (halfway(l)) of(h.id).passing = true;
    else if (itself(l, h)) of(h.id).screen = true;
    else if (onlyWords(l) && !names.get(h.key)?.main) of(h.id).faint.add('Words from its name are in it');
    else if (h.compared || h.everyday || h.key.length >= 0.6 * squash(l.replace(NUMBER, '')).length) note(h, 'screen');
    else if (!h.longer) of(h.id).passing = true;
  // In a list, a name that is announced or stands on a line of its own is meant, ordinary word or not: "No. 1, Kingdom."
  const announced = announcedIn(c.spoken);
  for (const n of announced) {
    const k = names.get(squash(n));
    if (k && (list || !ordinary(squash(n)))) of(k.id).spoken = true;
  }
  if (list) for (const l of screen) {
    const k = names.get(squash(l.replace(NUMBER, '')));
    // ("3 FISHING" is what happens in the third clip, not the show of that name hardly anyone knows.)
    if (k && (/^\s*\d/.test(l) || long2.has(squash(l))) && !(isWord(squash(l.replace(NUMBER, ''))) && (plenty.get(k.id) ?? 0) < 20_000)) of(k.id).screen = true;
  }
  const near = (p: string) => names.has(squash(p));
  const said = spokenNames(c.spoken).filter((n) => !near(n)).slice(0, 7);
  // "Another World" on a line of its own, and "Loner Life in Another World" on others: the second line of that name.
  const ends = new Set([...screen, ...v.extra.split('\n')].flatMap((l) => [...l.matchAll(/\p{L}\s+(?:in|of|to|from|for|with|and|the|an?|my|your)\s+(?=(.+)$)/giu)].map((m) => squash(m[1]))));
  const shown = screen.map((l) => l.replace(NUMBER, '')).filter((l, i) => !near(l) && !ends.has(squash(l)) && /^[\p{Lu}\p{N}"'.]/u.test(l) && l.split(/\s+/).length <= 16 && (/\s/.test(l) || (list && /^[^\p{L}]*\d/u.test(screen[i])) || (squash(l).length >= (list ? 5 : 6) && !(list ? isWord : ordinary)(squash(l)))))
    .slice(0, 400);
  // "… | The Angel Next Door": how the name of one well-known show begins. Good together with something else.
  for (const p of pieces) {
    const k = squash(p);
    if (k.length < 12 || p.split(/\s+/).length < 3 || names.has(k) || titles?.has(k)) continue;
    const begins = titleIndex().filter((t) => t.kind === kind && !t.isAdult && t.titles.some((n) => n.toLowerCase().startsWith(`${p.toLowerCase()} `)));
    const main1 = begins.sort((a, b) => b.popularity - a.popularity)[0];
    const start2 = (t: (typeof begins)[number]) => t.titles.filter((n) => n.toLowerCase().startsWith(`${p.toLowerCase()} `)).map((n) => squash(n.replace(/\s*(?:season \d+|\d+(?:st|nd|rd|th) season|part \d+)$/i, '')));
    if (main1 && main1.popularity >= 20_000 && begins.every((t) => start2(t).some((n) => start2(main1).includes(n)))) of(main1.id).everyday = true;
  }
  // Asked about first: what looks like a title, not like letters read wrong or a piece of a sentence.
  const looks = (l: string) => {
    const w = l.split(/[\s-]+/).filter((x) => /\p{L}/u.test(x));
    const real = w.filter((x) => words.has(squash(x.replace(/['’]s$/i, '')))).length / Math.max(1, w.length);
    const big = w.filter((x) => /^[^\p{L}]*\p{Lu}/u.test(x)).length / Math.max(1, w.length);
    return real * 2 + big + Math.min(w.length, 4) * 0.25 - (/[^\p{L}\p{N}\s'’:!?.,&-]/u.test(l) ? 1 : 0) - (l.split(',').length > 2 || /\bgenre|\bchapters?\b|\bepisodes?\b|subscribe/i.test(l) ? 3 : 0);
  };
  const likely = titles ? shown.filter((l) => !titles.has(squash(l)) && !titles.has(`the${squash(l)}`) && !nearly(squash(l), titles)).map((l) => ({ l, n: looks(l) })).sort((a, b) => b.n - a.n).map((x) => x.l).filter((l, i, all) => all.slice(0, i).filter((o) => squash(o).includes(squash(l)) || squash(l).includes(squash(o))).length < 2) : shown;

  // The description.
  const listed: string[] = [];
  const labelled: string[] = [];
  /** Lines that are a name and nothing else. */
  const alone = new Set<string>();
  if (v.extra) {
    // "We have Berserk and Lain. However, these are just the tip …": not those.
    const sentences = v.extra.replace(TAG, ' ').split(/(?<=[.!?])\s|\n/).filter((_, i, all) => !/^(?:however|but|yet|still)\b.{0,12}\b(?:these|those|they|there)\b/i.test((all[i + 1] ?? '').trim())).map((x) => x.replace(/[.!?]+$/, ''));
    // One line at a time: a name that is only a part of what stands there isn't what is meant.
    for (const l of sentences) for (const h of inText(l, names)) if (/^[^\p{L}]*\d+\s*[.):-]/u.test(l) && h.key.length < 0.6 * squash(l.replace(NUMBER, '').split(/\s+[—–|(-]/)[0]).length) of(h.id).passing = true;
      else note(h, 'listed');
    // "… sports animes, specifically Kuroko no Basket and Blue Lock": everyday words, but written as a name in the middle of a sentence.
    for (const m of v.extra.replace(TAG, ' ').matchAll(/(?<=\b(?:and|or|of|in|from|with|like|specifically|watching|watch|anime|animes|is|as|the)\s+|\p{Ll},\s+)\p{Lu}[\p{Ll}'’]+(?:\s+(?:(?:of|the|to|in|no|a|x)\s+)?\p{Lu}[\p{Ll}'’]+){1,4}(?!\s+\p{Lu})/gu)) {
      const k = names.get(squash(m[0]));
      if (k?.main && (plenty.get(k.id) ?? 0) >= 60_000 && !LIKE.test(v.extra.slice(0, m.index)) && !AGAINST.test(v.extra.slice(Math.max(0, m.index - 80), m.index))) of(k.id).listed = true;
    }
    for (const t of new Set(tagsIn(v.extra))) if (names.has(t) && !ordinary(t)) {
      if (wall) of(names.get(t)!.id).faint.add('One of many hashtags below the video');
      else of(names.get(t)!.id).listed = true;
    }
    // Not one of the best known: looked up like the names below it, and only good together with something else.
    if (!list && !wall) listed.push(...new Set(tagsIn(v.extra).filter((t) => t.length >= 6 && !names.has(t) && !ordinary(t))));
    // "5. Horimiya", "💗 4. love is war (free on …)", and names in a row: "features Horimiya, Blue Box, and Maid Sama."
    // "- Love Me, Love Me Not by Io Sakisaka: https://shop…": the name stands before the link.
    const texts = v.extra.split('\n').map((l) => l.replace(/\s*[:：–-]?\s*(?:https?:\/\/|www\.)\S+\s*$/, (u) => (ELSEWHERE.test(l) ? u : '')));
    const lines = texts.filter((l) => !/[#@]|https?:/.test(l) && !ABOUT_IT.test(l) && !TO_VIEWERS.test(l)).flatMap((l) => {
      // ":::A Tropical Fish Yearns for Snow (aka) Nettaigyo wa Yuki ni Kogareru:::", "✧ Kuroko and Villain-kun (Kuroko to Akuyaku-kun) by Tina Yamashina"
      const plain = l.replace(/[\s:~*✧★☆♡♥]+$/u, '');
      const also = plain.split(/\s*(?:\(\s*(?:aka|a\.k\.a\.?)\s*\)|\b(?:aka|a\.k\.a\.?)\b):?\s*/i);
      const by = plain.match(/^(.+?)(?:\s*\(([^()]{3,90})\))?\s+(?:by|from)\s+\p{Lu}/u);
      // ("Stand by Me" has no author.)
      return [...new Set([by?.[1] ?? '', by?.[2] ?? '', ...(by && plain.split(/\s+/).length > 4 ? [] : also)])].flatMap((part) => {
        const name = part.replace(NUMBER, '').replace(/\s*\([^)]*\)\s*$/, '').split(/\s+[—–|-]\s+/)[0].trim();
        return name && name.split(/\s+/).length <= 20 && (/^[\p{Lu}\p{N}]/u.test(name) || /^[^\p{L}]*\d/u.test(l)) ? [name] : [];
      });
    });
    // Of "you know A and B, but have you seen C", only what comes before the names it is not about.
    const about = sentences.map((x) => (AGAINST.test(x) ? x.slice(0, x.search(AGAINST)) : x));
    // "03:56 The Mind-Bending Anime Nobody Could Figure Out (Sonny Boy)"
    for (const l of v.extra.split('\n')) {
      const inside = l.match(/\(([^()]{3,90})\)\s*$/)?.[1].trim();
      if (inside && (names.has(squash(inside)) || titles?.has(squash(inside)))) lines.push(inside);
    }
    // "4:29 Genius Party and Genius Party Beyond"
    for (const l of v.extra.split('\n')) if (/^[^\p{L}]*\d/u.test(l)) for (const x of l.replace(NUMBER, '').split(/\s+(?:and|&|\/)\s+|,\s+/)) if (/^\p{Lu}/u.test(x) && titles?.has(squash(x))) lines.push(x.trim());
    for (const l of lines) alone.add(squash(l));
    if (list) for (const x of about) lines.push(...inARow(x));
    // A line or label with nothing but the name ("ERASED") is that show, everyday word or not.
    // ("Anime: … | Season 1": the season is no name. A search for it brought up Gate 2.)
    const isKnown = (l: string) => names.has(squash(l)) || !!titles?.has(squash(l));
    for (const m of v.extra.matchAll(LABEL)) {
      const parts = m[1].split(/[|•(]|\s\/\s/).map((l) => l.replace(/\)\s*$/, '').trim());
      // ("You, Fireworks, and Our Promise" is one name.)
      const several = parts[0].split(/,\s*(?:and\s+)?/);
      labelled.push(m[1].trim(), ...parts, ...(several.length > 1 && several.every(isKnown) ? several : []));
    }
    // "Paws and Claws, Paws and Claws manhwa, Paws and Claws BL": words to be found by, and always the same name.
    const soup = new Map<string, { name: string; n: number }>();
    for (const p of v.extra.replace(TAG, ',').split(/[,\n|]/)) {
      const name = p.trim().replace(/(?:\s+(?:korean|anime|manga|manhwa|manhua|webtoon|yaoi|bl|gl|yuri|edits?|amv|scenes?|clips?|shorts?|season|episode|recap|\d+))+$/i, '');
      if (squash(name).length < 6 || name.split(/\s+/).length < 2) continue;
      const k = squash(name.replace(/&/g, 'and'));
      const s = soup.get(k) ?? { name, n: 0 };
      s.n++;
      soup.set(k, s);
    }
    for (const s of soup.values()) if (s.n >= 3 && !KIND_OF.test(squash(s.name))) (labelled.push(s.name), listed.push(s.name));
    listed.push(...[...[...v.extra.matchAll(LABEL)].flatMap((m) => m[1].split(/[|,•]|\s\/\s/)), ...lines].filter((l) => !KIND_OF.test(squash(l))));
    // "Watch these 6: Haikyuu!!, Blue Lock, Run with the Wind and Slam Dunk." One sentence of (nearly) nothing but titles is
    // a list too. (A wall of names to be found by has no "and" before the last one.)
    for (const x of about) {
      if (!/,[^,]*(?:\s(?:and|&)\s)[^,]*$/i.test(x) || LIKE_ONE.test(x)) continue;
      const row = x.replace(/^.*?:\s+/, '').split(/,\s*(?:and\s+|&\s*)?|\s+(?:and|&)\s+/).map((p) => p.replace(/^[^\p{L}\p{N}]+|[\s.!)"”]+$/gu, '')).filter(Boolean);
      const good = row.filter((p) => /^[\p{Lu}\p{N}]/u.test(p) && isKnown(p));
      if (good.length < 4 || good.length < row.length * 0.75 || row.length > 25) continue;
      if (MANY.test(v.caption) || many) list = true;
      if (list) lines.push(...good), listed.push(...good);
    }
    // Three lines or more that are nothing but titles are a list, whatever the video is called.
    if (titles && !list) list = new Set(lines.filter((l) => l.split(/\s+/).length >= 2 || !ordinary(squash(l))).map((l) => titles.get(squash(l))?.[0]).filter(Boolean)).size >= 3;
    if (list && titles) listed.push(...titlesIn(sentences.join('.\n'), titles));
    if (list) listed.push(...rowsIn(about.join('\n'), (k) => names.has(k) || !!titles?.has(k)));
    // "Princess Kaguya" out of "The Tale of the Princess Kaguya" isn't a second film.
    const whole = listed.filter((l) => names.has(squash(l)) || titles?.has(squash(l)));
    const parts = new Set(listed.filter((l) => !alone.has(squash(l)) && whole.some((o) => o.length > l.length + 3 && ` ${o.toLowerCase()} `.includes(` ${l.toLowerCase()} `) && !sentences.some((x) => squash(x.replace(NUMBER, '')) === squash(l)))));
    listed.splice(0, listed.length, ...listed.filter((l) => !parts.has(l)));
    // "I Got a Cheat Skill in Another World": the beginning of a much longer title, and of one show only that people know.
    if (list && titles) for (const l of new Set(lines)) {
      const k = squash(l);
      if (k.length < 16 || k.length > 60 || names.has(k) || titles.has(k)) continue;
      const ids = new Set<number>();
      for (const [, of1] of startingWith(k, titles)) for (const id of of1) ids.add(id);
      const best1 = [...ids].sort((x, y) => (plenty.get(y) ?? 0) - (plenty.get(x) ?? 0) || x - y)[0];
      if (ids.size && ids.size <= 3) of(best1).listed = true;
    }
    for (const l of listed) if (names.has(squash(l))) of(names.get(squash(l))!.id).listed = true;
    listed.splice(0, listed.length, ...listed.filter((l) => !HEADING.test(squash(l))));
    // Asked about first: what stands in the list itself, then what looks most like a name.
    const marked = new Set(texts.filter((l) => LIST_LINE.test(l)).flatMap((l) => lines.filter((x) => l.includes(x))).map(squash));
    const twice = (l: string) => lines.filter((x) => squash(x) === squash(l)).length > 1;
    const first = (l: string) => (marked.has(squash(l)) ? 2 : 0) + (twice(l) ? 2 : 0) + (alone.has(squash(l)) ? 1 : 0);
    listed.splice(0, listed.length, ...[...new Map(listed.map((l) => [squash(l), l])).values()].map((l) => ({ l, n: first(l) })).sort((x, y) => y.n - x.n).map((x) => x.l));
  }

  const split = (await Promise.all(left.slice(0, 8).map(splitTag))).flat();
  // A show known here only by a later season: the first one is asked for.
  const row = list ? rowsIn(v.caption, (k) => names.has(k) || !!titles?.has(k)) : [];
  const rows = [...new Set([...row, ...(list && titles ? titlesIn(v.caption, titles) : [])])];
  const told = titles && list ? titlesIn(c.spoken, titles, true) : [];
  for (const n of rows) if (names.has(squash(n)) && (row.includes(n) || !ordinary(squash(n)))) of(names.get(squash(n))!.id).caption = true;
  const later = [...new Map([...names.values()].filter((k) => k.part && cases.has(k.id)).map((k) => [k.id, k.part!]))].slice(0, 8);
  const likened = [...v.caption.matchAll(/\b(?:like|such as)\s+([^.!?\n]*)/gi)].map((m) => m[1]).join(' ');
  // ("Bleach Movie 4 - Hell Verse": the longest title it is, and never "Bleach Movie" without its number.)
  const numbered = (n: string) => new RegExp(`${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+\\d`).test(v.caption);
  const inCaption = [...new Set([...(titles && !list ? titlesIn(v.caption, titles) : []), ...capitalsIn(v.caption.replace(TAG, ' ').replace(CHAPTER, '\n')).flatMap((n) => [startless(n), n])])].filter((n) => !near(n) && !numbered(n) && !likened.includes(n)).slice(0, list ? 12 : 4);
  const ask = [...noted.map((n) => n.name), ...later.map(([, n]) => n), ...rows.filter((n) => !near(n)), ...labelled.filter((l) => !near(l)).slice(0, 4), ...told.filter((n) => !near(n)), ...labels.slice(0, 4), ...split, ...asked.map((u) => u.name), ...(list ? listed.filter((l) => !near(l)).slice(0, 14) : []), ...inCaption, ...said, ...likely.slice(0, kind === 'manga' ? 10 : 3), ...([...cases.values()].some((x) => x.caption) ? [] : pieces.slice(0, 4)), ...(list || cases.size < 6 ? listed.filter((l) => !near(l)).slice(0, list ? 8 : 4) : [])];
  // Every line that was read is checked with the app's own list first; AniList is asked about what is left.
  const rest = titles ? await askOffline(kind, titles, [...new Set([...ask, ...listed, ...said, ...pieces, ...left])], shown).catch(() => ask) : ask;
  const [byTag] = await Promise.all([askKitsu(left.filter((t) => !matched[kind].has(t)).slice(0, 5), kind).catch((): Media[] => []), askNames(ask.filter((n) => rest.includes(n)), kind, !last ? 4 : list ? 16 : 12).catch(() => {})]);
  // AniList wants every word as it writes it. Asked again with half of the name; the whole still has to fit.
  const lost = asked.filter((u) => u.name.split(/\s+/).length >= 5 && !exactly(u.name, kind).length).slice(0, 2);
  if (lost.length) {
    const half = (n: string) => {
      const w = n.split(/\s+/);
      const h = Math.ceil(w.length / 2);
      return [w.slice(0, h).join(' '), w.slice(-h).join(' ')];
    };
    await askAniList(lost.flatMap((u) => half(u.name)), 4).catch(() => {});
    for (const u of lost) answers.set(squash(u.name), half(u.name).flatMap((n) => answers.get(squash(n)) ?? []));
  }
  for (const [id, n] of later) {
    const first = exactly(n, kind)[0];
    const x = cases.get(id);
    if (!first || !x || first.id === id) continue;
    cases.delete(id);
    const y = cases.get(first.id);
    if (!y) cases.set(first.id, x);
    else {
      for (const f of FLAGS) y[f] ||= x[f];
      for (const p of x.answers) y.answers.add(p);
      for (const p of x.talk) y.talk.add(p);
    }
  }
  const named = (l: string[]) => l.flatMap((n) => exactly(n, kind));
  const byListed = named(listed);
  // "4. love is war": the second half of a famous title, on a line of a list.
  if (list) for (const l of listed) byListed.push(...(answers.get(squash(l)) ?? []).filter((m) => isManga(m) === (kind === 'manga') && !exactly(l, kind).length && ending(m, squash(l))).slice(0, 1));
  // Any few words are the title of something nobody has heard of.
  const known = (m: Media) => (m.popularity ?? 0) >= 1500;
  for (const l of labelled) if (!KIND_OF.test(squash(l))) for (const id of [names.get(squash(l))?.id ?? exactly(l, kind).filter((m) => known(m) || squash(l).length >= 15)[0]?.id]) if (id) of(id).labelled = of(id).listed = true;
  // "Ghost Story" on screen is also what some call Bakemonogatari: a few everyday words have to be the title itself.
  const plainWords = (n: string) => n.split(/[\s-]+/).filter(Boolean).length <= 3 && n.split(/[\s-]+/).filter(Boolean).every((x) => isWord(squash(x)));
  // "Shost Story", "TOP STRONGEST": a short name read with a letter wrong has to be the show's own, not one of its other names.
  const ownName = (n: string, m: Media) => [m.title.english, m.title.romaji].some((t) => t && [squash(bare(t)), squash(showName(mainTitle(t)))].some((k) => apart(k, squash(n), 2) <= 2));
  // One or two ordinary words ("Shadow Skill") are a title only when many people know the show.
  const stands = (n: string, m: Media) => {
    const w = n.split(/[\s-]+/).filter(Boolean);
    // "tne other" is "the other" read wrong, not the anime Another.
    if (!isCalled(m, squash(n)) && namesOf(m).some((t) => EVERYDAY.has(squash(bare(t))))) return false;
    // "High School" is what some call Highschool of the Dead.
    if (w.length === 2 && plainWords(n) && !ownName(n, m) && !ending(m, squash(n))) return false;
    // "REVIVALY": one word with a letter wrong, and only the front of "Revival: All-Powerful Son-in-Law".
    if (w.length === 1 && !isCalled(m, squash(n)) && ![m.title.english, m.title.romaji].some((t) => t && !/[:–—-]\s/.test(t) && apart(squash(bare(t)), squash(n), 2) <= 2)) return (m.popularity ?? 0) >= 60_000;
    // "THE LAST" isn't the Naruto film: one everyday word has to be all of the title.
    const bareWord = squash(n).replace(/^(?:the|an?(?=[^aeiou]))/, '');
    if (w.length === 2 && /^(?:the|an?)$/i.test(w[0]) && isWord(squash(w[1])) && ![m.title.english, m.title.romaji].some((t) => t && squash(t).replace(/^(?:the|an?(?=[^aeiou]))/, '') === bareWord)) return false;
    return (m.popularity ?? 0) >= (w.length <= 3 && w.every((x) => isWord(squash(x))) ? (w.length === 1 ? 20_000 : WELL_KNOWN) : 1500);
  };
  for (const n of noted) for (const m of [...(near(n.name) ? [{ id: names.get(squash(n.name))!.id }] : []), ...exactly(n.name, kind)].slice(0, 1)) if (n.maker) of(m.id).maker = true;
    else {
      of(m.id).answers.add(n.by);
      if (n.all) of(m.id).listed = true;
    }
  const byAnswer = asked.map((u) => exactly(u.name, kind));
  // "Anime name: kingdom of ruins" is "The Kingdoms of Ruin": a letter or two off, and like no other title there is.
  if (last && titles) asked.forEach((u, i) => {
    const k = squash(u.name);
    if (byAnswer[i].length || k.length < 13 || k.length > 60 || u.name.trim().split(/\s+/).length < 3 || titles.has(k)) return;
    let near = 3;
    let ids = new Set<number>();
    for (const [n, x] of titles) for (const w of [k, `the${k}`]) {
      if (Math.abs(n.length - w.length) > 2 || n[0] !== w[0]) continue;
      const off = apart(n, w, 2);
      if (off < near) (near = off, ids = new Set());
      if (off === near && off < 3) ids.add(x[0]);
    }
    // (Not in the app's own list: what AniList answered to it.)
    if (!ids.size) for (const m of answers.get(k) ?? []) if (isManga(m) === (kind === 'manga') && namesOf(m).some((n) => [k, `the${k}`].some((w) => squash(n)[0] === w[0] && apart(squash(n), w, 2) <= 2))) ids.add(m.id);
    if (ids.size === 1) {
      for (const p of u.people) of([...ids][0]).answers.add(p);
      if (u.maker) of([...ids][0]).maker = true;
    }
  });
  // "The Strongest" is also what a manga is called that 141 people know: a short name needs a show people know.
  labels.forEach((l) => named([l]).forEach((m) => (known(m) || squash(l).length >= 15) && (of(m.id).caption = true)));
  // "Anime: Laptop Colors Spilled": one everyday word among others isn't a title; between commas or on its own it can be.
  const apartIn = (n: string) => v.caption.replace(TAG, ' \n').split(/[\n,:;|/•·&]|\s[-–—]\s|\sand\s/i).some((p) => squash(p.replace(NUMBER, '')) === squash(n));
  for (const n of rows) if (!near(n) && (/\s/.test(n) || !ordinary(squash(n)) || row.includes(n) || apartIn(n))) for (const m of exactly(n, kind)) if (stands(n, m) || ((m.popularity ?? 0) >= 100 && row.includes(n))) of(m.id).caption = true;
  for (const n of told) for (const m of exactly(n, kind)) if (stands(n, m)) of(m.id).spoken = true;
  for (const n of inCaption) if (!new RegExp(`\\b(?:who|what|which)(?:['’]s|\\s+is|\\s+are|\\s+was)\\s+(?:the\\s+)?${n.replace(/[^\p{L}\p{N}\s]/gu, '.')}`, 'iu').test(v.caption)) for (const m of exactly(n, kind)) if ((m.popularity ?? 0) >= WELL_KNOWN) of(m.id).caption = true;
  const plain = new Set(split.map(squash));
  for (const m of [...byTag, ...named(split), ...named(left)]) {
    const keys = [...new Set(namesOf(m).flatMap((n) => [squash(bare(n)), squash(showName(mainTitle(n)))]).flatMap((k) => (k.startsWith('the') ? [k, k.slice(3)] : [k])))].filter((k) => left.includes(k));
    // One plain word is never enough; several ("#lovestory") only for a show people know, by its whole name.
    // ("#warrior" isn't "Gordian Warrior": AniList also answers with what only has the word in it.)
    const everyday = keys.every((k) => ordinary(k) || k.length < 5 || (plain.has(k) && ((m.popularity ?? 0) < WELL_KNOWN || !isCalled(m, k))));
    of(m.id)[everyday ? 'everyday' : 'caption'] = true;
    tagged.add(m.id);
  }
  // A piece of a sentence that happens to be a title: only good together with something else.
  for (const p of pieces) for (const m of exactly(p, kind)) if (known(m)) of(m.id)[(p === pieces[0] && /\s/.test(p) && OFFICIAL.test(v.caption) && ![...cases.values()].some((x) => x.caption)) || (p.split(/\s+/).length >= 4 && (m.popularity ?? 0) >= WELL_KNOWN) ? 'caption' : 'everyday'] = true;
  for (const n of said) for (const m of exactly(n, kind)) if (known(m)) {
    const times = squash(c.spoken).split(squash(n)).length - 1;
    of(m.id)[announced.includes(n) || times >= 2 ? 'spoken' : 'passing'] = true;
  }
  // One everyday word has to stand there alone: "ANOTHER W" was "in another world".
  const onItsOwn = (n: string) => /\s/.test(n.trim()) || !isWord(squash(n)) || screen.some((l) => squash(l.replace(NUMBER, '')) === squash(n) && !/^\P{L}*\p{Ll}/u.test(l));
  for (const n of shown) if (onItsOwn(n)) for (const m of exactly(n, kind)) if ((list && squash(n).length >= 18 && (m.popularity ?? 0) >= 100) || (stands(n, m) && ((/\s/.test(n) && !plainWords(n) && ((squash(n).length >= 8 && isCalled(m, squash(n))) || n.split(/\s+/).length > 3 || ownName(n, m))) || [m.title.english, m.title.romaji].some((t) => t && [squash(bare(t)), squash(showName(mainTitle(t)))].includes(squash(n))))) || (list && known(m) && screen.some((l) => /^[^\p{L}]*\d/u.test(l) && l.replace(NUMBER, '') === n))) of(m.id).screen = true;
  const atHand = [...cards.values()].filter((m) => isManga(m) === (kind === 'manga') && (m.popularity ?? 0) >= 10_000);
  const bits = pieced(c.screen.filter((l) => !halfway(l)), atHand, isWord, [...names].filter(([, x]) => (plenty.get(x.id) ?? 0) >= 20_000).map(([n]) => n));
  // In a list such a line is a title; elsewhere it could be what someone says.
  for (const id of bits.whole) if (list) of(id).screen = true;
    else of(id).passing = true;
  for (const id of bits.part) of(id).faint.add('Part of its name is written in the video');
  if (list && last) for (const id of torn(c.screen.filter((l) => !halfway(l)), [...names].filter(([n, x]) => !isWord(n) && (plenty.get(x.id) ?? 0) >= 20_000).map(([n, x]) => [n, x.id]))) of(id).screen = true;
  // "lue Box (Season 2": in a list, a name whose first or last letter was lost at the edge.
  const liked = list ? [...names].filter(([n, x]) => x.main && (plenty.get(x.id) ?? 0) >= 20_000 && !isWord(n)) : [];
  if (list) for (const l of new Set(c.screen.map((t) => squash(t.replace(NUMBER, '').replace(/\(?\bseason\b.*$/i, ''))))) {
    if (l.length < 6 || names.has(l) || isWord(l)) continue;
    const ids = new Set(liked.filter(([n]) => n.length === l.length + 1 && (n.endsWith(l) || n.startsWith(l))).map(([, x]) => x.id));
    if (ids.size === 1) of([...ids][0]).faint.add('Part of its name is written in the video');
  }
  // Between shows people know, the next line is a show too, also one hardly anyone knows.
  const inRow = list && new Set(byListed.filter(known).map((m) => m.id)).size >= 2;
  const strange = new Set(listed.filter((l) => (inRow && alone.has(squash(l))) || l.split(/[\s-]+/).some((w) => w && !ordinary(squash(w)))).flatMap((l) => exactly(l, kind).map((m) => m.id)));
  for (const m of byListed) if ((known(m) && (strange.has(m.id) || (m.popularity ?? 0) >= WELL_KNOWN)) || (inRow && strange.has(m.id) && (m.popularity ?? 0) >= 100)) of(m.id).listed = true;
  byAnswer.forEach((ms, i) => {
    for (const m of ms) {
      if (asked[i].maker) of(m.id).maker = true;
      for (const p of asked[i].people) of(m.id).answers.add(p);
    }
  });
  // No title anywhere: who is named? "#satorugojo", or "that's Rin Nanakura" in the comments.
  if (![...cases.values()].some((x) => x.caption || x.maker || x.spoken || x.screen)) {
    // ("2026 is Over | Obito Uchiha | #viral #edit #trending": a name on its own goes before the hashtags.)
    const own = pieces.filter((p) => /^\p{Lu}\p{Ll}+(?:\s+\p{Lu}[\p{Ll}.]+){1,2}$/u.test(p) && !p.split(/\s+/).every((x) => isWord(squash(x)))).slice(0, 2);
    const makers = [...own, ...split, ...left, ...capitalsIn(v.caption.replace(TAG, ' ')).map(startless), ...labels];
    // "DAN ICHIKURA ACTUALLY WANTS TO…": two words side by side that sound Japanese and aren't both everyday ones, the most often read first.
    const pairs = new Map<string, { n: number; name: string }>();
    for (const l of [...c.screen, ...c.spoken.split(/[.!?\n]/)]) {
      const w = l.split(/[^\p{L}'’-]+/u).filter(Boolean);
      for (let i = 1; i < w.length; i++) {
        const two = [w[i - 1], w[i]];
        if (!two.every((x) => x.length >= 3 && /^\p{Lu}/u.test(x) && ROMAJI.test(x)) || two.every((x) => isWord(squash(x))) || two.join('').length < 8) continue;
        const k = squash(two.join(''));
        pairs.set(k, { n: (pairs.get(k)?.n ?? 0) + 1, name: two.map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase()).join(' ') });
      }
    }
    const people2 = last ? [...pairs.values()].sort((a, b) => b.n - a.n).slice(0, 4).map((p) => p.name) : [];
    const others = [...asked.map((u) => u.name).slice(0, 2), ...people2, ...shown.filter((l) => l.split(/\s+/).length === 2).slice(0, 3)];
    const got = await byCharacters([...makers.slice(0, 4), ...others].filter((n) => n.length >= 5), kind).catch(() => []);
    const by = new Set(makers.map((n) => n.trim()));
    for (const g of got) of(g.id).who.push({ name: g.name, maker: g.only && by.has(g.said) });
  }
  // "10. Lelouch vi Britannia", "3. Itachi Uchiha": ten characters, and the shows are the ones they are from.
  if (last && /\b(?:characters?|villains?|protagonists?|heroes|girls|boys|waifus?|husbandos?|fighters?|swordsm[ae]n|deaths|fights|mcs?)\b/i.test(v.caption)) {
    const rows = [...new Map([...screen, ...(c.logos ?? [])].flatMap((l) => {
      const m = /^[^\p{L}\p{N}]*#?\d{1,2}\s*[.):-]+\s*(\p{Lu}[\p{L}'’.-]+(?:\s+[\p{L}'’.-]+){0,3})\s*$/u.exec(l);
      return m ? [[squash(m[1]), m[1].trim()] as const] : [];
    })).values()].filter((n) => n.includes(' ') && n.length >= 8);
    if (rows.length >= 3) {
      const got = await byCharacters(rows, kind).catch(() => []);
      // (Two of them at least are someone, or it is a list of something else.)
      if (new Set(got.map((g) => g.name)).size >= 2) for (const g of got) if (g.only) (of(g.id).who.push({ name: g.name, maker: true }), (list = true));
    }
  }
  // "14. Akaza", "6. Ken-Kaneki": one name each, four of them at least.
  if (last && /\bcharacters?\b|\bvillains?\b|\bprotagonists?\b/i.test([v.caption, ...screen].join('\n'))) {
    const rows = [...new Set([...screen, ...(c.logos ?? [])].flatMap((l) => /^[^\p{L}\p{N}]*#?\d{1,2}\s*[.):,-]+\s*(\p{Lu}[\p{L}'’.-]+(?:\s+[\p{L}'’.-]+){0,2})\W*$/u.exec(l)?.[1].replace(/-/g, ' ') ?? []))];
    // "Featuring: Dio, Shigaraki, Griffith, Garou, Muzan, and Sukuna."
    const cast3 = [...`${v.caption}\n${v.extra}`.matchAll(/\b(?:featuring|feat\.|starring|characters?(?:\s+(?:used|featured|shown|in (?:this|the) (?:video|edit)))?)\s*[:：]\s*([^\n]{8,300})/giu)].flatMap((m) => m[1].split(/[.!?](?:\s|$)/)[0].split(/,\s*(?:and\s+)?|\s+(?:and|&)\s+|\s[•|/]\s/)).map((n) => n.trim()).filter((n) => /^\p{Lu}/u.test(n) && n.split(/\s+/).length <= 3);
    const all4 = [...rows, ...cast3];
    const got = all4.length >= 4 ? await ranked(all4.filter((n) => !isWord(squash(n))), kind).catch(() => []) : [];
    if (got.length >= (cast3.length >= 4 ? 3 : 4)) {
      for (const g of got) (of(g.id).who.push({ name: g.name, maker: true }), (list = true));
      // ("Madara" is one of them here, not the manga of that name.)
      for (const n of all4) for (const id of [names.get(squash(n))?.id, ...(titles?.get(squash(n)) ?? [])]) if (id && !got.some((g) => g.id === id)) cases.delete(id);
    }
  }
  if (kind === 'anime') for (const x of c.scenes) if (x.alike >= ALIKE || standsOut(x)) of(x.id).scenes.push(x);
    // (Chance alone makes 85%, but then ten shows are.)
    else if (x.alike >= 0.8 && x.ahead >= 0.05) of(x.id).faint.add(`A scene looks a little like it, ${Math.round(x.alike * 100)}% alike`);
  // Never more than a guess: it names someone for every face.
  if (last && c.faces?.length) {
    await askAniList(c.faces.map((f) => f.work), 2).catch(() => {});
    for (const { work, pictures } of c.faces) {
      const k = squash(work);
      const m = (answers.get(k) ?? []).filter((x) => isManga(x) === (kind === 'manga') && !x.isAdult && [x.title.native, ...namesOf(x)].some((t) => t && (squash(t) === k || squash(bare(t)) === k))).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0];
      if (m) of(m.id).faint.add(pictures > 1 ? `The people in ${pictures} pictures look like its characters` : 'Someone in it looks like one of its characters');
    }
  }
  const lines2 = [...new Set(screen.map((t) => squash(t.replace(NUMBER, ''))))];
  // "IN SHADOW", "AFTER THE END": the rest of the title couldn't be read. Only of a show many know, and of one only.
  // "Sonozaki-san?" in the subtitles, and "a 12 episode anime": of all who are called that, only one is in a show that long.
  if (last && !list && ![...cases.values()].some((x) => x.caption || x.maker || x.spoken || x.screen)) {
    const called = [...new Set([...c.screen, c.spoken].flatMap((t) => [...t.matchAll(/(?<![\p{L}-])(\p{Lu}\p{Ll}{2,14})-(?:san|kun|chan|sama|sempai|senpai|sensei)(?![\p{L}])/gu)].map((m) => m[1])))];
    const lengths = new Set([v.caption, ...c.screen].flatMap((t) => [...t.matchAll(/(?<![\d.])(\d{1,2})[ -]?(?:episodes?|eps?)\b/gi)].map((m) => Number(m[1]))).filter((n) => n >= 6));
    const long = lengths.size === 1 ? [...lengths][0] : 0;
    const got = called.length ? await bySurname(called, kind).catch(() => []) : [];
    const shows2 = new Map<number, { who: Map<string, string>; episodes: number | null; popularity: number }>();
    for (const { said: n, people: all } of got) for (const p of all) for (const s of p.shows) {
      const had = shows2.get(s.id) ?? { who: new Map<string, string>(), episodes: s.episodes, popularity: s.popularity };
      had.who.set(n, had.who.get(n) ?? p.name);
      shows2.set(s.id, had);
    }
    const by = [...shows2].filter(([, s]) => s.popularity >= 5000 && (!long || kind === 'manga' || s.episodes === long)).sort((a, b) => b[1].who.size - a[1].who.size || b[1].popularity - a[1].popularity);
    // Said for sure of none: nothing but a surname stands behind it.
    const alone1 = by.length > 0 && (by.length === 1 ? long > 0 || by[0][1].who.size >= 2 : by[0][1].who.size >= 2 && by[0][1].who.size > by[1][1].who.size);
    for (const [id, s] of by.slice(0, alone1 ? 1 : 4)) {
      const text = `${[...s.who.values()].slice(0, 3).join(', ')} ${s.who.size > 1 ? 'are' : 'is'} from it${long && s.episodes === long ? `, and it has ${long} episodes` : ''}`;
      if (alone1) of(id).fits = text;
      else of(id).faint.add(text);
    }
  }
  // "OVERLORD" on a line of its own in a list: an everyday word, and also a show nearly everyone knows.
  if (list) for (const l of lines2) {
    const k = l.length >= 8 && EVERYDAY.has(l) ? names.get(l) : undefined;
    if (k?.main && (plenty.get(k.id) ?? 0) >= 60_000 && !lines2.some((o) => o.length > l.length && o.startsWith(l))) of(k.id).faint.add('Part of its name is written in the video');
  }
  // "RY DIARIES", "DANDANDAN" in a list: a well-known name with its front cut off, or with one letter wrong.
  const loved = liked.filter(([, x]) => (plenty.get(x.id) ?? 0) >= 60_000);
  if (list && kind === 'anime') for (const l of new Set(c.screen.map((t) => squash(t.replace(NUMBER, ''))))) {
    if (l.length < 8 || l.length > 40 || names.has(l) || titles?.has(l) || isWord(l)) continue;
    const ids = new Set(loved.filter(([n]) => ((l.length >= 9 && n.length > l.length + 2 && n.endsWith(l)) || (Math.abs(n.length - l.length) <= 1 && apart(n, l, 1) <= 1))).map(([, x]) => x.id));
    if (ids.size === 1 && !(titles && new Set([...titles].filter(([n]) => n.endsWith(l)).map(([, x]) => x[0])).size > 3)) of([...ids][0]).faint.add('Part of its name is written in the video');
  }
  // "ALWAYS lik" is the beginning of "ALWAYS like this", which stands there too, not a piece of "I've Always Liked You".
  if (last && !list) for (const l of new Set(screen.map((t) => t.replace(NUMBER, '')).filter((t) => t.split(/\s+/).length >= 2 && /^[\p{Lu}\p{N}]/u.test(t)).map(squash).filter((k) => k.length >= 8 && k.length <= 40 && !names.has(k)))) {
    const whole = [...new Set([...names].filter(([n, x]) => n.length > l.length + 3 && x.main && n.includes(l) && (plenty.get(x.id) ?? 0) >= 60_000).map(([, x]) => x.id))];
    // ("Next Door" is in the names of many: it says nothing.)
    if (lines2.some((o) => o.length > l.length && o.includes(l) && ![...names].some(([n, x]) => x.id === whole[0] && n.includes(o)))) continue;
    if (whole.length !== 1 || (l.length < 12 && titles && new Set([...titles].filter(([n]) => n.includes(l)).map(([, ids]) => ids[0])).size > 3)) continue;
    for (const id of whole) of(id).faint.add('Part of its name is written in the video');
  }
  const words2 = [v.caption, v.extra, c.spoken, ...screen, ...c.comments.map((x) => x.text)];
  if (!list) {
    const showOf = (f: { anime?: number; manga?: number }) => (kind === 'manga' ? f.manga : f.anime);
    for (const f of await familiar(words2, ordinary).catch(() => [])) if (showOf(f)) of(showOf(f)!).faint.add(`${f.name} is mentioned`);
    // "Gojo vs Sukuna": two of one show, and nobody else, in what the maker wrote.
    const there = (await familiar([v.caption, ...(v.shown ?? [])], ordinary).catch(() => [])).filter(showOf);
    if (there.length >= 2 && new Set(there.map(showOf)).size === 1) for (const f of there) of(showOf(f)!).who.push({ name: f.name, maker: true });
    // "Goku vs Gojo": one of each. Likely, and no more than that.
    const sides = /([\p{L}'’-]{4,}(?:\s+[\p{L}'’-]{3,})?)\s+(?:vs\.?|versus)\s+([\p{L}'’-]{4,}(?:\s+[\p{L}'’-]{3,})?)/iu.exec(v.caption);
    if (sides) {
      const names2 = [sides[1], sides[2]].flatMap((n) => [n, n.split(/\s+/)[0], n.split(/\s+/).at(-1)!]);
      const got = await ranked(names2, kind).catch(() => []);
      if (got.length === 2) for (const g of got) of(g.id).who.push({ name: g.name, maker: false });
    }
  }
  if (!cases.size) return { found: [], one: null, kinds: 0, list };

  // Seasons and films of one show count together.
  const weight = (x: Case) => Number(x.caption) * 4 + Number(x.maker) * 4 + (Number(x.spoken) + Number(x.screen)) * 3 + x.scenes.length * 3 + x.answers.size * 2 + x.who.length * 2 + Number(x.listed) + Number(x.everyday) + x.talk.size * 0.5 + x.faint.size * 0.3;
  // "No. 6" in a countdown is a place, unless the caption says it.
  if (list) for (const id of [names.get('no6')?.id, ...(titles?.get('no6') ?? [])]) if (id && !cases.get(id)?.caption) cases.delete(id);
  const media = await byIds(kind, [...cases].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, 40).map(([id]) => id));
  const shows = new Map<string, { m: Media; w: number; x: Case }>();
  for (const m of media) {
    const x = cases.get(m.id);
    // ("Kyoto Animation: Megane-hen", an advert: the studio is meant.)
    if (!x || /^(?:kyoto animation|toei animation|studio ghibli|science saru)\b/i.test(m.title.english ?? m.title.romaji ?? '')) continue;
    const key = squash(showName(mainTitle(m.title.romaji ?? m.title.english ?? String(m.id))));
    const had = shows.get(key);
    if (!had) shows.set(key, { m, w: weight(x), x: { ...x, answers: new Set(x.answers), talk: new Set(x.talk), scenes: [...x.scenes], who: [...x.who], faint: new Set(x.faint) } });
    else {
      for (const f of FLAGS) had.x[f] ||= x[f];
      for (const p of x.answers) had.x.answers.add(p);
      had.x.fits ??= x.fits;
      for (const p of x.talk) had.x.talk.add(p);
      for (const p of x.faint) had.x.faint.add(p);
      had.x.scenes.push(...x.scenes);
      had.x.who.push(...x.who);
      if (weight(x) > had.w) Object.assign(had, { m, w: weight(x) });
    }
  }
  // For one show: does the video name who is in it, who made it, or play its music? Asked about the likeliest few only.
  const extra = new Map<number, { cast: string[]; talked: string[]; studio?: string; song?: string }>();
  const likeliest = [...shows.values()].sort((a, b) => b.w - a.w).slice(0, 4);
  const solid = likeliest.filter((s) => [s.x.caption, s.x.maker, s.x.spoken, s.x.screen, s.x.answers.size > 1, s.x.scenes.length > 1].filter(Boolean).length);
  if (last && !list && !(solid.length === 1 && [solid[0].x.caption, solid[0].x.maker, solid[0].x.spoken, solid[0].x.screen, solid[0].x.answers.size > 1].filter(Boolean).length > 1)) {
    const cast = await castOf(likeliest.map((s) => s.m.id)).catch((): Map<number, Cast> => new Map());
    const inIt = [v.caption, wall ? v.extra.replace(TAG, ' ') : v.extra, c.spoken, ...screen, ...c.comments.filter((x) => x.maker).map((x) => x.text)];
    const songs = v.song ? await songIn(v.song, likeliest.map((s) => s.m)).catch(() => new Map<number, string>()) : new Map<number, string>();
    for (const s of likeliest) {
      const k = cast.get(s.m.id);
      const own = new Set(namesOf(s.m).flatMap((n) => n.toLowerCase().split(/[^\p{L}\p{N}]+/u)));
      extra.set(s.m.id, {
        cast: k ? namedIn(k.people, inIt, ordinary, own) : [],
        talked: k ? namedIn(k.people, c.comments.map((x) => x.text), ordinary, own) : [],
        studio: k?.studio.find((n) => squash(n).length >= 5 && squash(`${v.caption} ${v.extra}`).includes(squash(n))),
        song: songs.get(s.m.id),
      });
    }
  }
  const people = new Set([...shows.values()].flatMap((s) => [...s.x.answers])).size;
  const written = [...shows.values()].filter((s) => s.x.listed).length;
  const nameKeysOf = (m: Media) => namesOf(m).flatMap((n) => [squash(bare(n)), squash(showName(mainTitle(n)))]).filter((k) => k.length >= 4);
  const tagless = squash(v.extra.replace(TAG, ' '));
  const game = A_GAME.test(`${v.caption}\n${v.extra.slice(0, 300)}`) || /(?<!#\s?)\broblox\b/i.test(v.extra);
  const about = ABOUT.exec(v.caption)?.[1];
  const topic = about ? [...shows.values()].find((s) => s.x.caption && nameKeysOf(s.m).some((k) => squash(about).startsWith(k)))?.m.id : undefined;
  const judged = [...shows.values()].map(({ m, w, x }) => {
    const best = Math.max(0, ...x.scenes.map((s) => s.alike));
    const agree = x.answers.size >= 2 && x.answers.size / people >= 0.6;
    const scenes = scenesAgree(x.scenes.map((s) => ({ ...s, id: m.id })));
    const seen = scenes || x.scenes.some(worthMention) || (!!c.asked && best >= ALIKE);
    const others = agree || scenes || x.maker || x.spoken || x.screen;
    // An everyday word is a name after all when something else says so too.
    // ("Monster is Peak #johanliebert": one of its characters by name, and of no other show that it could be.)
    const inside2 = (extra.get(m.id)?.cast.length ?? 0) > 0 && [...extra].every(([id, o]) => id === m.id || !o.cast.length);
    // "Blue Lock's Coldest Duo #bluelock": written out and as a hashtag.
    const twice = x.everyday && !x.compared && tagged.has(m.id) && capitalsIn(v.caption.replace(TAG, ' ')).some((n) => namesOf(m).some((t) => squash(bare(t)).length >= 7 && squash(n).startsWith(squash(bare(t)))));
    const caption = x.caption || twice || (x.everyday && (others || inside2 || x.answers.size > 0 || x.talk.size > 1 || best >= ALIKE));
    // A recommendation video that writes its shows below it.
    // ("We rank three twists: … (Attack on Titan), … (Naruto)": written out, not only as hashtags.)
    const inWords = !wall && !x.compared && nameKeysOf(m).some((k) => k.length >= 5 && !ordinary(k) && tagless.includes(k)) && [...shows.values()].every((o) => !o.x.caption && !o.x.screen && !o.x.maker && !o.x.spoken);
    // (Only as a hashtag: "#madara" is a character of Naruto, and an old anime hardly anyone knows.)
    const byTags = MANY.test(v.caption) && (m.popularity ?? 0) >= 20_000 && [...shows.values()].every((o) => !o.x.caption && !o.x.screen && !o.x.maker && !o.x.spoken);
    // ("every anime opening in a nutshell (meme)": what its clips and jokes are taken from, games and films among them.)
    const joke = /\bmemes?\b|\bin a nutshell\b/i.test(v.caption.replace(TAG, ' '));
    const below = (list || byTags || inWords) && !joke && x.listed && written >= 2 && (!topic || topic === m.id);
    // Two characters of one show, or one together with anything else, say which show it is.
    const cast2 = new Set(x.who.map((w) => w.name)).size;
    const more = extra.get(m.id);
    // Two people of its cast by name in the video itself. In the comments they are also named to compare: there it takes three,
    // more than any other show has.
    const others2 = [...extra].filter(([id]) => id !== m.id);
    const known2 = !!more && ((more.cast.length >= 2 && others2.every(([, o]) => o.cast.length < more.cast.length)) || (more.talked.length >= 3 && others2.every(([, o]) => o.talked.length * 2 <= more.talked.length)));
    // (Three of its people by name are enough without the show's own name.)
    const something = (more?.cast.length ?? 0) >= 3 || x.caption || x.everyday || x.maker || x.spoken || x.screen || x.passing || x.listed || x.answers.size > 0 || x.talk.size > 0 || x.scenes.length > 0;
    const song = !!more?.song && something && !x.compared;
    const cast = (known2 && something && !x.compared) || cast2 >= 2 || (cast2 === 1 && (x.who[0].maker || x.answers.size > 0 || best >= ALIKE || x.talk.size > 0));
    // The description names it, and whoever answers in the comments says the same.
    const both = !list && !wall && x.listed && !x.compared && x.answers.size > 0 && x.answers.size === people;
    // The description names one show and no other, and nobody says otherwise.
    // (A hashtag alone has to be of a show people know: "#giantrobot". And "inspired by" isn't "from".)
    const alone3 = [...shows.values()].every((o) => o.x === x || (!o.x.answers.size && !o.x.caption && !o.x.screen && !o.x.spoken && !o.x.maker));
    const solo = !list && !wall && x.listed && !x.compared && !x.everyday && written === 1 && alone3 && (m.popularity ?? 0) >= (nameKeysOf(m).some((k) => tagless.includes(k)) ? 1500 : 20_000) && !/\bfan[- ]?made\b(?!\s+(?:[a-z]+\s+)?(?:edits?|videos?|content|tributes?|amvs?|channel|compilation|shorts?)\b)|\binspired by|\boriginal\s?(?:anime|animation|story|character|mecha|series)|#\s?ai\s?(?:art|anime|animation|generated|video)|\bAI[- ]?(?:generated|art\b|video|animation|anime)/i.test(`${v.caption}\n${v.extra}`);
    // "Sad boy #クレヨンしんちゃん" under a scene of Hyouka: people add hashtags to be found, so one alone says nothing for certain.
    const words1 = squash(v.caption.replace(TAG, ' '));
    const written2 = nameKeysOf(m).some((k) => words1.includes(k) || tagless.includes(k));
    const named2 = [...cases].some(([id, y]) => inWords1.has(id) && (id === m.id || (y.caption && namesOf(m).some((n) => names.get(squash(bare(n)))?.id === id))));
    const byTagOnly = !written2 && !named2 && !x.labelled && (tagged.has(m.id) || namesOf(m).some((n) => tagged.has(names.get(squash(bare(n)))?.id ?? 0)) || x.listed);
    const kinds = [caption, both || (x.labelled && !wall) || solo, x.maker || agree, x.spoken, x.screen, scenes, below, cast, song].filter(Boolean).length;
    const maybe = cast2 > 0 || !!x.fits || [...x.faint].some((t) => t.startsWith('Most of')) || (list && [...x.faint].some((t) => t.startsWith('Part of')) && !x.compared) || (list && x.everyday && tagged.has(m.id) && (m.popularity ?? 0) >= 20_000) || x.listed || x.passing || x.answers.size > 0 || seen || x.talk.size >= 3 || (x.compared && !x.everyday) || (byTagOnly && kinds > 0);
    const episodes = [...new Set(x.scenes.map((s) => s.episode).filter(Boolean))];
    const why = [
      x.caption ? (byTagOnly ? 'Named in a hashtag' : 'Named in the caption') : caption && !x.spoken && !x.screen && 'Its name is mentioned',
      cast2 > 0 && `${[...new Set(x.who.map((w) => w.name))].slice(0, 3).join(', ')} ${cast2 > 1 ? 'are' : 'is'} from it`,
      !cast2 && known2 && something && `${(more!.cast.length >= 2 ? more!.cast : more!.talked).slice(0, 3).join(', ')} are from it`,
      song && `Its song plays in it: ${more!.song}`,
      kinds > 0 && more?.studio && `Made by ${more.studio}, which is named too`,
      x.maker && "The video's maker says so",
      x.spoken && 'Said in the video',
      x.screen && 'Written in the video',
      x.answers.size > 0 && (x.answers.size === 1 ? '1 person says so in the comments' : `${x.answers.size} people say so in the comments`),
      x.scenes.length > 0 && (scenes || seen) && `${x.scenes.length === 1 ? '1 scene looks' : `${x.scenes.length} scenes look`} like it${episodes.length === 1 ? ` (episode ${episodes[0]})` : ''}, ${Math.round(best * 100)}% alike`,
      x.listed && !noted.some((n) => n.all && x.answers.has(n.by)) && 'In the description',
      !x.screen && !x.listed && !x.caption && [...x.faint].find((t) => /^(?:Part|Most) of/.test(t)),
      x.fits,
      x.passing && !x.spoken && !x.screen && 'Mentioned in the video',
      !x.answers.size && x.talk.size >= 3 && 'Talked about in the comments',
      !kinds && x.everyday && tagged.has(m.id) && !x.compared && 'Its name is a hashtag here',
      !kinds && x.compared && 'Only compared with it',
    ].filter((t): t is string => !!t);
    // "His Heart" in a speech bubble is also what a manga of 2000 was once called.
    const chance = !list && kinds === 1 && x.screen && !x.listed && !x.answers.size && (m.popularity ?? 0) < 1500 && ![m.title.english, m.title.romaji].some((t) => t && lines2.some((l) => l.includes(squash(showName(mainTitle(t))))));
    // "If you like X": the video is about the others.
    const seenIt = x.scenes.length > 0 || x.answers.size > 0 || (more?.cast.length ?? 0) > 0;
    const tagAlone = byTagOnly && kinds === 1 && !x.maker && !x.spoken && !x.screen && !seenIt;
    const sure = kinds > 0 && !tagAlone && !chance && !(joke && !x.caption && !x.maker && !x.spoken && !x.screen && !scenes && x.answers.size < 2) && !(list && x.compared && (!x.caption || likened1.has(m.id))) && !(game && !x.caption);
    return { media: m, seen, sure, why, w: w + (more ? more.cast.length + Number(!!more.studio) + more.talked.length * 0.5 : 0), kinds, maybe, x, best, agree, tagAlone, scenes };
  });
  // The pictures themselves say another show, twice: a name that stands on one leg isn't it. Two were looked at and none was
  // like the hashtag: only a guess.
  const pictured = judged.filter((j) => j.scenes);
  const sameStory = (a: Media, b: Media) => {
    const k = (m: Media) => squash(showName(mainTitle(m.title.romaji ?? m.title.english ?? '')));
    return k(a).startsWith(k(b)) || k(b).startsWith(k(a));
  };
  for (const j of judged) {
    if (j.x.scenes.length || j.x.maker || j.x.spoken || j.x.screen || j.x.answers.size > 1) continue;
    const other = !list && j.kinds <= 1 && pictured.some((p) => p !== j && !sameStory(p.media, j.media));
    if (other || (j.tagAlone && c.scenes.length >= 2)) {
      j.sure = j.maybe = false;
      j.x.faint.add(other ? 'The pictures are from something else' : "Only a hashtag says so, and the pictures don't look like it");
      j.why = [];
    }
  }
  // "Kick & Slide" isn't also "Slide": a name that stands nowhere but inside another one that was found.
  const nameKeys = (m: Media) => [...new Set(namesOf(m).flatMap((n) => [squash(bare(n)), squash(showName(mainTitle(n)))]))].filter((k) => k.length >= 4);
  const written1 = squash(`${v.caption}\n${v.extra}`);
  const inside1 = (j: (typeof judged)[number]) => {
    // ("Loner Life in / Another World" on two lines: a name on screen may be the end of a longer one.)
    if (j.x.maker || j.x.spoken || (j.x.screen && !list) || j.x.answers.size || j.x.who.length || j.x.scenes.length) return false;
    const mine = nameKeys(j.media).filter((k) => written1.includes(k));
    if (!mine.length) return j.x.screen && judged.some((o) => o !== j && o.sure && nameKeys(o.media).some((k) => nameKeys(j.media).some((n) => k.length > n.length && k.endsWith(n))));
    let left1 = written1;
    for (const o of judged) if (o !== j && o.sure) for (const k of nameKeys(o.media)) if (mine.some((n) => k.length > n.length && k.includes(n))) left1 = left1.split(k).join(' ');
    return !mine.some((k) => left1.includes(k));
  };
  const all = judged.filter((j) => j.sure && !inside1(j)).sort((a, b) => b.kinds - a.kinds || b.w - a.w);
  // The show is in it: its OVA of the same name is only what the same words also fit.
  const plainName = (m: Media) => squash(showName(mainTitle(m.title.english ?? m.title.romaji ?? '')).replace(/\s+(?:OVAs?|OADs?|ONA|specials?)$|\s+feat\..*$/i, ''));
  // "5. More …" cut off: a music clip called "More" isn't it.
  const clip = (j: (typeof all)[number]) => j.media.format === 'MUSIC' && !j.x.caption && !j.x.maker && !j.x.scenes.length && plainName(j.media).length < 12 && (j.media.title.english ?? j.media.title.romaji ?? '').split(/\s+/).every((w) => isWord(squash(w)));
  // "#castlevania" is not "Castlevania: Curse of Darkness", which hardly anyone knows and nobody here speaks of: the show that is
  // meant isn't on AniList. And "GO, SAITAMA!" on a picture isn't the little clip of that name.
  const said1 = squash([v.caption, v.extra, c.spoken, ...c.screen, ...c.comments.map((x) => x.text)].join('\n'));
  const headOnly = (j: (typeof all)[number]) => {
    if ((j.media.popularity ?? 0) >= 5000 || j.x.scenes.length || j.x.who.length >= 2) return false;
    const l = [j.media.title.english, j.media.title.romaji].filter((t): t is string => !!t);
    return !!l.length && l.every((t) => squash(t).length > squash(mainTitle(t)).length + 5 && !said1.includes(squash(t)) && !said1.includes(squash(t.slice(mainTitle(t).length))));
  };
  const small = (j: (typeof all)[number]) => list && /^(?:ONA|SPECIAL|MUSIC)$/.test(j.media.format ?? '') && (j.media.popularity ?? 0) < 10_000 && j.kinds < 2 && !j.x.maker && !j.x.answers.size;
  // "ANOTHER 365 DAYS" comes on screen word by word: one everyday word alone on a picture is no title while the caption uses it too.
  const loose = (j: (typeof all)[number]) => {
    const own = [j.media.title.english, j.media.title.romaji].filter((t): t is string => !!t).map(squash);
    return !list && j.x.screen && !j.x.caption && !j.x.labelled && !j.x.answers.size && !j.x.who.length && !j.x.scenes.length && own.length > 0 && own.every((k) => ordinary(k)) && v.caption.toLowerCase().split(/[^\p{L}\p{N}]+/u).some((w) => own.includes(w));
  };
  // "Ufotable All-Out" on screen is a saying, not "All Out!!": one or two everyday words of a show few people know need more,
  // all the more where the description writes down the list and leaves it out.
  const saying = (j: (typeof all)[number]) => {
    if (j.kinds > 1 || !j.x.screen || j.x.listed || j.x.labelled || j.x.answers.size || j.x.scenes.length || (j.media.popularity ?? 0) >= (written >= 3 ? 100_000 : 20_000)) return false;
    const own = [j.media.title.english, j.media.title.romaji].filter((t): t is string => !!t).map((t) => mainTitle(t).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
    return own.some((w) => w.length > 0 && w.length <= 2 && w.every((x) => isWord(x)) && lines2.some((l) => l.includes(w.join(''))));
  };
  for (const j of all) if (headOnly(j) || small(j) || loose(j) || saying(j)) (j.sure = false), (j.maybe = true);
  // The songs of a show stand below a video of its openings.
  const tune = (j: (typeof all)[number]) => j.media.format === 'MUSIC' && !j.x.caption && !j.x.maker && all.some((o) => o.sure && o.media.format !== 'MUSIC');
  const sure = all.filter((j) => j.sure && !clip(j) && !tune(j)).filter((j) => !/^(?:OVA|SPECIAL|MUSIC)$/.test(j.media.format ?? '') || !all.some((o) => o !== j && !/^(?:OVA|SPECIAL|MUSIC)$/.test(o.media.format ?? '') && plainName(o.media) === plainName(j.media)));
  // "Fireworks", when the video is about "You, Fireworks, and Our Promise": only a word of it.
  const wordOf = (j: (typeof judged)[number]) => !j.x.maker && !j.x.answers.size && !j.x.scenes.length && !j.x.screen && !j.x.listed && !j.x.who.length && !tagged.has(j.media.id) && sure.some((s) => nameKeys(s.media).some((k) => nameKeys(j.media).some((n) => k.length > n.length && k.includes(n))));
  const maybe = judged.filter((j) => !j.sure && j.maybe && !wordOf(j) && !(sure.length && j.x.compared && !j.x.listed) && !(list && !j.x.listed && sure.some((s) => plainName(s.media) === plainName(j.media)))).sort((a, b) => b.w - a.w);
  const rootOf = (m: Media) => squash(showName(mainTitle(m.title.romaji ?? m.title.english ?? '')).replace(/\s*(?:\d+(?:st|nd|rd|th) season|season \d+|part \d+|(?:II|III|IV|2|3|4))\s*$/i, ''));
  const once = new Set([...sure, ...maybe].map((j) => rootOf(j.media)));
  // "Next Door" is part of the show that was found, and says nothing about another one.
  const shared = (j: (typeof judged)[number]) => {
    if (j.x.talk.size || j.x.everyday || ![...j.x.faint].every((t) => t.startsWith('Part of'))) return false;
    const pairs = (m: Media) => namesOf(m).flatMap((n) => ((w) => w.slice(1).map((x, i) => `${w[i]} ${x}`))(n.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)));
    const mine = new Set(pairs(j.media));
    return [...sure, ...maybe].some((o) => pairs(o.media).some((p) => mine.has(p)));
  };
  // ("another", "given": one everyday word in a sentence says nothing at all.)
  const wordy = (m: Media) => mainTitle(m.title.english ?? m.title.romaji ?? '').trim().split(/\s+/).length >= 2 && !/^your name/i.test(m.title.english ?? '');
  const guesses = judged.filter((j) => !j.sure && !shared(j) && !maybe.includes(j) && !j.x.compared && ((j.x.everyday && (tagged.has(j.media.id) || wordy(j.media)) && (j.media.popularity ?? 0) >= (tagged.has(j.media.id) ? 3000 : 20_000)) || j.x.talk.size || j.x.faint.size)).sort((a, b) => b.w - a.w).filter((j) => !once.has(rootOf(j.media)) && once.add(rootOf(j.media))).slice(0, 6)
    .map((j): FoundTitle => ({ media: j.media, sure: false, guess: true, why: [...new Set([...j.why, ...(j.x.talk.size && !j.why.length ? ['Mentioned in the comments'] : []), ...[...j.x.faint].slice(0, 2), ...(j.x.everyday && !j.why.length ? ['Words from its name are in it'] : [])])].slice(0, 3) }));
  // "A well-known drama anime" is for when there is nothing else at all to go by.
  const filler = (g: FoundTitle) => g.why.every((w) => w.startsWith('A well-known'));
  if (sure.length || maybe.length || guesses.some((g) => !filler(g))) guesses.splice(0, guesses.length, ...guesses.filter((g) => !filler(g)));
  // Something speaks for another show: ask.
  const against = (id: number) => judged.some((j) => j.media.id !== id && (j.agree || j.seen || j.x.maker));
  const top = sure[0];
  // ("Goku vs Gojo" is of two shows.)
  const one = sure.length === 1 && !maybe.some((j) => j.x.who.length) && !top.x.compared && !list && (top.kinds >= 2 || ((top.x.caption || top.x.maker) && !against(top.media.id))) ? top.media : null;
  return { found: [...sure, ...maybe].slice(0, list ? 25 : 12).map(({ media: m, sure: ok, why, x }) => ({ media: m, sure: ok, why, at: x.scenes.filter((s) => s.at !== undefined && worthMention(s)).sort((a, b) => b.alike - a.alike)[0]?.at })), one, kinds: top?.kinds ?? 0, list, guesses };
}
