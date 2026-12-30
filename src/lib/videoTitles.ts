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
import { CARD_FIELDS, gql, isManga, kindToType, seenMedia, type Media } from './anilist';
import { kitsuIds } from './smartSearch';
import { titleIndex } from './titleIndex';
import { byCharacters } from './videoCast';
import { mainTitle, namesOf, showName } from './titleMatch';
import type { Comment, Scene } from './videoClues';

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
}
export interface FoundTitle {
  media: Media;
  sure: boolean;
  /** What speaks for it, in words. */
  why: string[];
}

/** Everything found out about a video besides its caption (lib/videoClues.ts). */
export interface Clues {
  comments: Comment[];
  spoken: string;
  screen: string[];
  scenes: Scene[];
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

/** The words in a video's page. Exported for tests. */
export function readVideoPage(link: string, html: string): VideoText {
  const site = siteOf(link);
  if (site === 'TikTok') {
    const raw = html.match(/<script[^>]*id="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
    try {
      const item = JSON.parse(raw ?? '')?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct;
      if (typeof item?.desc === 'string') {
        const shown = (item.stickersOnItem ?? []).flatMap((s: { stickerText?: string[] }) => s.stickerText ?? []);
        return { caption: item.desc, extra: '', shown: shown.filter((x: unknown) => typeof x === 'string'), cover: https(item.video?.cover) };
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
    return { caption: text('title'), extra: text('shortDescription'), cover: /^[\w-]{6,20}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined };
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const og = (p: string) => doc.querySelector(`meta[property="og:${p}"]`)?.getAttribute('content') ?? '';
  // "name on Instagram: "caption"": without who wrote it, whose name could be a show's.
  const said = (og('title') || og('description')).replace(/^.{0,120}? on Instagram: /, '').replace(/^["“]|["”]$/g, '');
  return { caption: said, extra: '', cover: https(og('image')) };
}

// ───────────── Names we know ─────────────
/** Titles by id, as one page (one question). */
async function byIds(kind: MediaKind, al: number[], mal: number[] = []): Promise<Media[]> {
  const ask = async (arg: string, ids: number[]) =>
    ids.length ? (await gql<{ Page: { media: Media[] } }>(`query ($ids: [Int]) { Page(perPage: 50) { media(type: ${kindToType(kind)}, isAdult: false, ${arg}: $ids) { ${CARD_FIELDS} } } }`, { ids: ids.slice(0, 50) }, { priority: true })).Page.media : [];
  return (await Promise.all([ask('id_in', al), ask('idMal_in', mal)])).flat();
}

interface Known {
  id: number;
  /** Its own title or the part before ":", not just another name for it. */
  main: boolean;
  /** Only the part before ":" or the season fits: the show it belongs to, which may start with another one. */
  part?: string;
}
const KEY = 'lumina.popularNames.v2:';
const WEEK = 7 * 86_400_000;
type Popular = { id: number; names: string[]; other: string[] }[];

async function popular(kind: MediaKind): Promise<Popular> {
  return topNames(kind, [1, 2, 3, 4, 5].map((p) => `p${p}: Page(page: ${p}, perPage: 50) { media(type: ${kindToType(kind)},`));
}
/** More manga, and the manhwa and manhua most read: what the app's own list is for anime. */
const moreManga = () =>
  topNames('manga', [...[1, 2, 3, 4, 5, 6].map((p) => [p, 'KR']), [1, 'CN'], [2, 'CN'], ...[6, 7, 8, 9].map((p) => [p, ''])].map(([p, land]) => `${land || 'p'}${p}: Page(page: ${p}, perPage: 50) { media(type: MANGA,${land && ` countryOfOrigin: ${land},`}`), 'more:');
/** The best known titles, asked for once a week. */
async function topNames(kind: MediaKind, pages: string[], more = ''): Promise<Popular> {
  let old: { at: number; list: Popular } | null = null;
  try {
    old = JSON.parse(localStorage.getItem(KEY + more + kind) ?? 'null');
  } catch {
    /* damaged: asked again */
  }
  if (old && Date.now() - old.at < WEEK) return old.list;
  try {
    const q = `{ ${pages.map((p) => `${p} format_not: NOVEL, isAdult: false, sort: POPULARITY_DESC) { id title { romaji english } synonyms } }`).join(' ')} }`;
    const d = await gql<Record<string, { media: Media[] }>>(q, {}, { useCache: false, priority: true });
    const list = Object.values(d).flatMap((p) => p.media.map((m) => ({ id: m.id, names: [m.title.english, m.title.romaji].filter((t): t is string => !!t), other: m.synonyms ?? [] })));
    try {
      localStorage.setItem(KEY + more + kind, JSON.stringify({ at: Date.now(), list }));
    } catch {
      /* storage full: asked again next time */
    }
    return list;
  } catch {
    return old?.list ?? [];
  }
}

/** "Arslan Senki (TV)" is called Arslan Senki. */
const bare = (t: string) => t.replace(/\s*\((?:TV|\d{4})\)$/i, '');

/** There are shows with these names, but in a video they are what it is about. */
const KIND_OF = /^(?:the)?(?:anime|manga|manhwa|manhua|webtoon|comic|romance|comedy|action|fantasy|horror|isekai|shou?jo|shou?nen|seinen|josei|intro|outro|bonus|opening|ending|recap)s?\d*$/;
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
  return map;
}

// ───────────── Reading a caption ─────────────
/** Names that are also everyday words: they count, but you are asked. */
const EVERYDAY = new Set('monster another orange given gate charlotte erased gamers overlord free relife air angel beasts blue days eden darling yourname bleach akira nana fate trigger switch bet summer school friends love kids wolf children promise power hero heroes legend samurai ninja world hunter magic music dance game games alice canaan paprika memories metropolis planetes shiki barakamon drifters inuyashiki clannad typhoon working perfectblue mushroom orb idol eightysix major area'.split(' '));
/** Tags about videos, not about a show. */
const NOT_A_SHOW = /^(anime|manga|otaku|weeb|fyp|foryou|viral|trending|shorts?|reels?|edits?|amv|explore|recommend|crunchyroll|netflix|hulu|cosplay|fypシ|tiktok|instagram|youtube)|(anime|manga|edit|edits|amv|fyp|shorts|recommendations?|towatch|viral|moments)$/;
const LIKE = /(?:\b(?:like|love|loved|liked|enjoyed|than)|similar to|better than|fans? of|feels? of|remind(?:s|ed)? (?:me|you) of|vibes? of|give(?:s)? me(?: the)?)\s*$/i;
/** "3 anime you should watch", "Top 10 …": about several shows, or about none of the ones it names. */
const A_LIST = /\b(?:best|greatest|great|underrated|overlooked|hidden gems?)\b[^\n]*\b(?:animes?|manga|manhwas?)\b[^\n]*\b(?:you (?:need|should|must|have|will|won['’]t|probably|haven)|to (?:watch|read)|worth)\b|\btop\s*\d+\b|\b\d+\s+(?:[\p{L}×&/'-]+\s+){0,5}(?:animes?|shows?|series|movies)\b|(?<!\b(?:chapters?|ch|vol|volumes?|episodes?|ep|season|part)\.?\s*)\b(?!1\s)\d+\s+(?:[\p{L}×&/'-]+\s+){0,5}(?:mangas?|manhwas?|manhuas?|webtoons?)\b|\bif you (?:like|love|liked|loved|enjoy)|(?<!#)\b(?:anime|manga|manhwa)\s+(?:recommendations|recs)\b|\b(?:some|few|these are|more)\s+(?:[\p{L}'-]+\s+){0,4}(?:animes?|manga|manhwas?)\b/iu;
const LABEL = /(?:^|[\n|•])\s*(?:[^\p{L}\p{N}\n]{0,4})(?:anime(?: name)?|name|title|show|sauce|source)\s*[:：>–-]+\s*([^\n#]{2,120})/giu;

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
const GOES_ON = /^(?::|\s*[-–/&×]{1,2}|!*)\s*(?!(?:Season|Part|Episode|Ep|Movie|Film|Opening|Ending|OP|ED|Edit|AMV|Anime|Manga|Manhwa|Is|Was|Has|And|Or|But|For|In|On|If|This|Will|S\d)\b)\p{Lu}(?:[\p{L}\p{N}]|\s\p{L})/u;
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
function hitsIn(text: string, names: Map<string, Known>, ordinary: (k: string) => boolean, titles?: Map<string, number[]> | null): Hit[] {
  const plain = text.replace(/https?:\/\/\S+/g, ' ').replace(TAG, ' ').replace(/@[\w.]+/g, ' ');
  const words = [...plain.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu)].map((m) => ({ w: m[0], at: m.index }));
  const hits: Hit[] = [];
  let end = 0;
  for (let i = 0; i < words.length; ) {
    let used = 0;
    for (let n = Math.min(9, words.length - i); n > 0 && !used; n--) {
      const last = words[i + n - 1];
      const said = plain.slice(words[i].at, last.at + last.w.length);
      if (/\n/.test(said)) continue;
      const k = squash(said.replace(/['’]s$/i, ''));
      const known = names.get(k) ?? names.get(squash(said));
      // One word: only a show's own title, and long enough not to be chance ("aot" and the like count as a tag).
      if (!known || (n === 1 && (!known.main || k.length < 5))) continue;
      // "Taisho Otome Fairy Tale" isn't about Fairy Tail: with the words before it, it is another title.
      const within = !!titles && [1, 2, 3, 4].some((b) => i >= b && !/[\n.!?,]/.test(plain.slice(words[i - b].at, words[i].at)) && titles.has(squash(plain.slice(words[i - b].at, last.at + last.w.length))) && !titles.get(squash(plain.slice(words[i - b].at, last.at + last.w.length)))!.includes(known.id));
      hits.push({ key: k, longer: within || GOES_ON.test(plain.slice(last.at + last.w.length)), id: known.id, everyday: ordinary(k), compared: CLONE.test(plain.slice(last.at + last.w.length)) || AGAINST.test(plain.slice(Math.max(0, words[i].at - 160), words[i].at)) || !SHOWN_LIKE.test(plain.slice(Math.max(0, words[i].at - 90), words[i].at)) && (LIKE.test(plain.slice(Math.max(0, words[i].at - 30), words[i].at)) || (!!hits.length && hits[hits.length - 1].compared && MORE.test(plain.slice(end, words[i].at))) || LIKE_ONE.test(plain.slice(Math.max(0, words[i].at - 60), words[i].at))) });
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
  const d = await gql<Record<string, { media: Media[] }>>(q, Object.fromEntries(list.map(([, n], i) => [`s${i}`, n])), { priority: true });
  if (answers.size > 500) answers.clear();
  list.forEach(([k], i) => answers.set(k, [...(answers.get(k) ?? []), ...(d[`t${i}`]?.media ?? [])]));
}
let offline: Promise<Map<string, number[]>> | null = null;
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
/** The same for manga and manhwa, from the lists asked for once a week. */
function mangaNames(list: Popular): Map<string, number[]> {
  const map = new Map<string, number[]>();
  for (const m of list) for (const n of [...m.names, ...m.other]) if (/^[\x20-\u024f\u2010-\u2027★☆♪♥×△]+$/.test(n)) for (const k of new Set([squash(bare(n)), squash(showName(mainTitle(n)))])) {
    const had = map.get(k);
    if (k.length >= 5 && !NO_NAME.test(k) && !KIND_OF.test(k) && !had?.includes(m.id)) map.set(k, [...(had ?? []), m.id]);
  }
  return map;
}
/** A long name read from a picture with a few letters wrong: "Pseudo Hare", "Yhe Bangers in My Ieart". The longer, the more. */
function nearly(k: string, map: Map<string, number[]>, start = false): string | undefined {
  const far = k.length >= 28 ? 4 : k.length >= 17 ? 3 : k.length >= 12 ? 2 : k.length >= 10 ? 1 : 0;
  if (!far || k.length > 60) return undefined;
  let byLength = lengths.get(map);
  if (!byLength) {
    lengths.set(map, (byLength = new Map()));
    for (const n of map.keys()) if (n.length >= 9) (byLength.get(n.length) ?? byLength.set(n.length, []).get(n.length)!).push(n);
  }
  let best: string | undefined;
  let least = far + 1;
  let twice = false;
  for (let d = -far; d <= far; d++)
    for (const n of byLength.get(k.length + d) ?? []) {
      if (start && n[0] !== k[0]) continue;
      const e = apart(k, n, least);
      if (e > least || e > far) continue;
      twice = e === least && !!best && map.get(best)?.[0] !== map.get(n)?.[0];
      if (e < least) [best, least] = [n, e];
    }
  // Two shows just as near: it could be either.
  return twice ? undefined : best;
}
const lengths = new WeakMap<Map<string, number[]>, Map<number, string[]>>();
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
    const ids = both.length ? [...new Set(both)] : (read.includes(n) ? map.get(nearly(k, map) ?? '') : undefined);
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
  if (KIND_OF.test(squash(name))) return [];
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
  /** People who answered with this name, and people who just talk about it. */
  answers: Set<string>;
  talk: Set<string>;
  /** Characters of it that are named, and by whom. */
  who: { name: string; maker: boolean }[];
  scenes: Scene[];
}
const FLAGS = ['caption', 'everyday', 'compared', 'listed', 'spoken', 'screen', 'passing', 'maker'] as const;
const blank = (): Case => ({ caption: false, everyday: false, compared: false, listed: false, spoken: false, screen: false, passing: false, maker: false, answers: new Set(), talk: new Set(), who: [], scenes: [] });

/** A scene this alike counts together with others; trace.moe itself calls less than 0.9 a wrong answer. */
const ALIKE = 0.9;
/** Alone, a scene has to be nearly the same picture to be worth a mention: 0.904 was a man in front of a dark wall. */
const ALIKE_ALONE = 0.94;

const OPENER = /^(?:that['’]?s the title:?\s*)?(?:(?:it'?s|its|this is|that'?s|thats|the)\s+)?(?:(?:the\s+)?(?:anime|manga|manhwa|show|series)?\s*(?:name|title)?\s*(?:is|it'?s)?\s*(?:called|from)?)\s*[:\-–>]*\s*/i;
/** "It's not X", but not "I Don't Want to Be Duke's Adopted Daughter-in-Law". */
const DENIES = /^(?:no|nah|nope|not)\b|\b(?:is|its|it['’]s|that['’]?s|this|was) not\b|\b(?:isn|wasn|ain)['’]?t\b|\b(?:don['’]?t|do not|doesn['’]?t|didn['’]?t) (?:think|know|believe|look|say|mean)\b|\bwrong\b/i;
/** The name in "it's called Horimiya 😭": what is left without the wrapping. */
const answered = (t: string) =>
  t.replace(/@[\w.-]+/g, ' ').replace(/[^\p{L}\p{N}\s'’:;.,!?×&/-]/gu, ' ').trim().replace(OPENER, '').replace(/\s+(?:season|s)\s*\d+.*$/i, '').replace(/[\s.,!?]+$/, '').replace(/\s+(?:bro|btw|ur welcome|you'?re welcome|it'?s (?:so )?(?:good|peak)|anime|manga)$/i, '').trim();
const SAYS_NAME = /^(?:it'?s called|its called|(?:the )?(?:anime|manga|show)?\s*(?:name|title)\s*(?:is|:|-)|(?:anime|manga)\s*[:-])/i;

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

/** The titles a video names, surest first. A name that is both an anime and a manga is asked about, unless something says which. */
export async function findTitles(page: VideoText, c: Clues = NO_CLUES): Promise<Found> {
  // "0:11 #10 Murim Loan Shark King": a place in a list, not a hashtag.
  const v = { ...page, extra: page.extra.replace(/(^|\s)#(\d{1,2})[.):]?[ \t]+(?=\S)/g, '$1$2. ') };
  const manga = SAYS_MANGA.test(v.caption);
  const anime = SAYS_ANIME.test(v.caption);
  const first: MediaKind = manga && !anime ? 'manga' : 'anime';
  const other: MediaKind = first === 'manga' ? 'anime' : 'manga';
  const a = await judge(v, c, first);
  if (first === 'manga' && a.list && a.found.some((f) => f.sure)) await onlyAnime(a, v, c);
  if (!a.found.some((f) => f.sure)) {
    const b = await judge(v, { ...c, scenes: [] }, other);
    // The video says anime, but only the manga of it was found: the anime is what it means.
    if (anime !== manga) await Promise.all([swap(b, first)]);
    // It talks about manga: an anime without one, that hardly anyone knows, is a name that only happens to be the same.
    if (first === 'manga') b.found = b.found.filter((f) => isManga(f.media) || (f.media.popularity ?? 0) >= WELL_KNOWN);
    if (b.one && !b.found.some((f) => f.media.id === b.one!.id)) b.one = null;
    if (b.found.some((f) => f.sure) || !a.found.length) return { ...b, found: [...b.found, ...a.found.filter((f) => !b.found.some((g) => g.media.id === f.media.id))].slice(0, 14), one: a.found.length ? null : b.one, list: a.list };
    return a;
  }
  // Scenes of it are moving pictures: an anime. Otherwise the video has to say which.
  if (a.one && manga === anime && !c.scenes.some((s) => s.alike >= ALIKE)) {
    const called = [a.one.title.romaji, a.one.title.english].filter((t): t is string => !!t);
    await askAniList(called, 2).catch(() => {});
    const twin = called.flatMap((t) => exactly(t, other))[0];
    const media = twin && (await byIds(other, [twin.id]).catch(() => []))[0];
    if (media) return { ...a, found: [...a.found, { media, sure: true, why: a.found[0].why }], one: null };
  }
  return a;
}

/** "The Beginning After the End" in a row of manhwa: AniList has the anime of it, but not the comic. */
async function onlyAnime(a: Found, v: VideoText, c: Clues) {
  const map = await offlineNames().catch(() => ((offline = null), null));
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
  await askAniList(b.found.slice(0, 6).flatMap((f) => called(f.media).slice(0, 1)), 6).catch(() => {});
  const twins = b.found.map((f) => called(f.media).flatMap((t) => exactly(t, kind))[0]);
  const got = twins.some(Boolean) ? await byIds(kind, twins.flatMap((t) => (t ? [t.id] : []))).catch(() => []) : [];
  b.found = b.found.map((f, i) => ({ ...f, media: got.find((m) => m.id === twins[i]?.id) ?? f.media }));
  if (b.one) b.one = b.found.find((f) => f.sure)?.media ?? null;
}

async function judge(v: VideoText, c: Clues, kind: MediaKind): Promise<Found> {
  const fresh: Popular = titleIndex().filter((t) => t.kind === kind && !t.isAdult).sort((a, b) => b.popularity - a.popularity).map((t) => ({ id: t.id, names: t.titles.slice(0, 2), other: t.titles.slice(2) }));
  const seen: Popular = seenMedia().filter((m) => isManga(m) === (kind === 'manga') && !m.isAdult && m.format !== 'NOVEL').sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).map((m) => ({ id: m.id, names: [m.title.english, m.title.romaji].filter((t): t is string => !!t), other: m.synonyms ?? [] }));
  const best = await popular(kind);
  const names = nameMap([...best, ...seen, ...fresh]);
  const words = await wordCosts().catch(() => ((common = null), new Map<string, number>()));
  // "#cat" is a cat, not the manga C.A.T.: an ordinary word (or a very short one) needs something else beside it.
  const ordinary = (k: string) => EVERYDAY.has(k) || (words.get(k) ?? 99) < Math.log(110_000);
  let list = A_LIST.test(v.caption) || A_LIST.test(c.spoken.slice(0, 200)) || A_LIST.test(v.extra.slice(0, 200)) || (v.extra.match(/^\s*\(?\d{1,2}:\d{2}\b/gm)?.length ?? 0) >= 4 || (v.shown ?? []).some((t) => A_LIST.test(t)) || c.screen.some((t) => A_LIST.test(t));
  const titles = kind === 'manga' ? mangaNames([...best, ...(await moreManga()), ...fresh]) : await offlineNames().catch(() => ((offline = null), null));
  const cases = new Map<number, Case>();
  const of = (id: number) => {
    let x = cases.get(id);
    if (!x) cases.set(id, (x = blank()));
    return x;
  };
  const inText = (t: string, n: Map<string, Known>) => hitsIn(t, n, ordinary, titles);
  const note = (h: Hit, where: 'caption' | 'spoken' | 'screen' | 'listed') => {
    if (h.compared) of(h.id).compared = true;
    else if (h.longer) return;
    else if (h.everyday) of(h.id).everyday = true;
    else of(h.id)[where] = true;
  };

  // The caption and its hashtags.
  for (const h of inText(v.caption, names)) note(h, 'caption');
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
  const labels = [...v.caption.matchAll(LABEL)].flatMap((m) => [m[1], ...m[1].split(/[|,•]|\s\/\s/)]);
  // "This is Higurashi: When They Cry, and …"
  for (const t of [v.extra, c.spoken]) for (const m of t.matchAll(/\b(?:this(?: (?:anime|show|manga|manhwa|one))? is(?: called)?|(?:anime|show|manga|manhwa)(?:['’]s name)? is(?: called)?|(?:it['’]s|is) called)\s+["“]?(\p{Lu}[^,.!?\n"”]{2,90})/gu)) labels.push(m[1].trim());
  const pieces = v.caption.replace(TAG, '\n').split(/[\n|•»«"“”「」『』()[\]!?:,]|\s[-–—]\s|\.\s/).map((p) => p.replace(/\s+(?:ep|episode|season|s|chapter|ch)\.?\s*\d+.*$/i, '').trim()).filter((p) => p && p.split(/\s+/).length <= 9);

  // Comments: answers to "what anime is this?", and what the maker says.
  const unknown = new Map<string, { name: string; people: Set<string>; maker: boolean; likes: number }>();
  for (const x of c.comments) {
    const claims = x.answer || SAYS_NAME.test(x.text.trim());
    if ((claims || x.maker) && !DENIES.test(x.text) && !x.text.includes('?') && !/https?:/.test(x.text)) {
      const name = answered(x.text);
      const k = squash(name);
      const known = names.get(k) ?? names.get(`the${k}`);
      const inside = known ? [] : [...new Map(inText(name, names).filter((h) => !h.compared && !h.longer).map((h) => [h.id, h])).values()];
      const id = known?.id ?? (inside.length === 1 && (claims || !inside[0].everyday) ? inside[0].id : undefined);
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
    } else if (!x.text.includes('?')) for (const h of inText(x.text, names)) if (!h.everyday && !h.compared && !h.longer) of(h.id).talk.add(x.by);
  }
  const asked = [...unknown.values()].sort((a, b) => Number(b.maker) - Number(a.maker) || b.people.size - a.people.size || b.likes - a.likes).slice(0, 3);

  // What is said, and shown as text.
  // Named once in an explanation ("think of early Naruto") is not what it is about: it has to be announced, or said again.
  const spoken = inText(c.spoken, names);
  const often = (h: Hit) => spoken.filter((x) => x.id === h.id && !x.compared).length >= 2;
  for (const h of spoken) if (h.compared || h.everyday || often(h)) note(h, 'spoken');
    else if (!h.longer) of(h.id).passing = true;
  const screen = [...(v.shown ?? []), ...c.screen];
  // The name has to be most of what is written there; in a subtitle it is only something being said.
  for (const l of screen) for (const h of inText(l, names)) if (h.compared || h.everyday || h.key.length >= 0.6 * squash(l.replace(NUMBER, '')).length) note(h, 'screen');
    else if (!h.longer) of(h.id).passing = true;
  // In a list, a name that is announced or stands on a line of its own is meant, ordinary word or not: "No. 1, Kingdom."
  const announced = announcedIn(c.spoken);
  for (const n of announced) {
    const k = names.get(squash(n));
    if (k && (list || !ordinary(squash(n)))) of(k.id).spoken = true;
  }
  if (list) for (const l of screen) {
    const k = names.get(squash(l.replace(NUMBER, '')));
    if (k && /^\s*\d/.test(l)) of(k.id).screen = true;
  }
  const near = (p: string) => names.has(squash(p));
  const said = spokenNames(c.spoken).filter((n) => !near(n)).slice(0, 7);
  const shown = screen.map((l) => l.replace(NUMBER, '')).filter((l, i) => !near(l) && /^[\p{Lu}\p{N}"'.]/u.test(l) && l.split(/\s+/).length <= 16 && (/\s/.test(l) || (list && /^[^\p{L}]*\d/u.test(screen[i])) || (squash(l).length >= 6 && !ordinary(squash(l)))))
    .slice(0, 400);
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
  /** Lines that are a name and nothing else. */
  const alone = new Set<string>();
  if (v.extra) {
    // "We have Berserk and Lain. However, these are just the tip …": not those.
    const sentences = v.extra.replace(TAG, ' ').split(/(?<=[.!?])\s|\n/).filter((_, i, all) => !/^(?:however|but|yet|still)\b.{0,12}\b(?:these|those|they|there)\b/i.test((all[i + 1] ?? '').trim())).map((x) => x.replace(/[.!?]+$/, ''));
    // One line at a time: a name that is only a part of what stands there isn't what is meant.
    for (const l of sentences) for (const h of inText(l, names)) if (/^[^\p{L}]*\d+\s*[.):-]/u.test(l) && h.key.length < 0.6 * squash(l.replace(NUMBER, '').split(/\s+[—–|(-]/)[0]).length) of(h.id).passing = true;
      else note(h, 'listed');
    for (const t of new Set(tagsIn(v.extra))) if (names.has(t) && !ordinary(t)) of(names.get(t)!.id).listed = true;
    // Not one of the best known: looked up like the names below it, and only good together with something else.
    if (!list) listed.push(...new Set(tagsIn(v.extra).filter((t) => t.length >= 6 && !names.has(t) && !ordinary(t))));
    // "5. Horimiya", "💗 4. love is war (free on …)", and names in a row: "features Horimiya, Blue Box, and Maid Sama."
    // "- Love Me, Love Me Not by Io Sakisaka: https://shop…": the name stands before the link.
    const texts = v.extra.split('\n').map((l) => l.replace(/\s*[:：–-]?\s*(?:https?:\/\/|www\.)\S+\s*$/, (u) => (ELSEWHERE.test(l) ? u : '')));
    const lines = texts.filter((l) => !/[#@]|https?:/.test(l) && !ABOUT_IT.test(l)).flatMap((l) => {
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
    listed.push(...[...v.extra.matchAll(LABEL)].flatMap((m) => m[1].split(/[|,•]|\s\/\s/)), ...lines);
    // Three lines or more that are nothing but titles are a list, whatever the video is called.
    if (titles && !list) list = new Set(lines.filter((l) => l.split(/\s+/).length >= 2 || !ordinary(squash(l))).map((l) => titles.get(squash(l))?.[0]).filter(Boolean)).size >= 3;
    if (list && titles) listed.push(...titlesIn(sentences.join('.\n'), titles));
    if (list) listed.push(...rowsIn(about.join('\n'), (k) => names.has(k) || !!titles?.has(k)));
    // "Princess Kaguya" out of "The Tale of the Princess Kaguya" isn't a second film.
    const whole = listed.filter((l) => names.has(squash(l)) || titles?.has(squash(l)));
    const parts = new Set(listed.filter((l) => !alone.has(squash(l)) && whole.some((o) => o.length > l.length + 3 && ` ${o.toLowerCase()} `.includes(` ${l.toLowerCase()} `) && !sentences.some((x) => squash(x.replace(NUMBER, '')) === squash(l)))));
    listed.splice(0, listed.length, ...listed.filter((l) => !parts.has(l)));
    for (const l of listed) if (names.has(squash(l))) of(names.get(squash(l))!.id).listed = true;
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
  const inCaption = [...new Set(capitalsIn(v.caption.replace(TAG, ' ')).flatMap((n) => [startless(n), n]))].filter((n) => !near(n) && !likened.includes(n)).slice(0, list ? 12 : 4);
  const ask = [...later.map(([, n]) => n), ...rows.filter((n) => !near(n)), ...told.filter((n) => !near(n)), ...labels.slice(0, 4), ...split, ...asked.map((u) => u.name), ...(list ? listed.filter((l) => !near(l)).slice(0, 14) : []), ...inCaption, ...said, ...likely.slice(0, kind === 'manga' ? 10 : 3), ...([...cases.values()].some((x) => x.caption) ? [] : pieces.slice(0, 4)), ...(list || cases.size < 6 ? listed.filter((l) => !near(l)).slice(0, list ? 8 : 4) : [])];
  // Every line that was read is checked with the app's own list first; AniList is asked about what is left.
  const rest = titles ? await askOffline(kind, titles, [...new Set([...ask, ...listed, ...said, ...pieces, ...left])], shown).catch(() => ask) : ask;
  const [byTag] = await Promise.all([askKitsu(left.filter((t) => !matched[kind].has(t)).slice(0, 5), kind).catch((): Media[] => []), askAniList(ask.filter((n) => rest.includes(n)), list ? 16 : 12).catch(() => {})]);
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
  // One or two ordinary words ("Shadow Skill") are a title only when many people know the show.
  const stands = (n: string, m: Media) => {
    const w = n.split(/[\s-]+/).filter(Boolean);
    return (m.popularity ?? 0) >= (w.length <= 3 && w.every((x) => ordinary(squash(x))) ? (w.length === 1 ? 20_000 : WELL_KNOWN) : 1500);
  };
  const byAnswer = asked.map((u) => exactly(u.name, kind));
  // "The Strongest" is also what a manga is called that 141 people know: a short name needs a show people know.
  labels.forEach((l) => named([l]).forEach((m) => (known(m) || squash(l).length >= 15) && (of(m.id).caption = true)));
  for (const n of rows) if (!near(n)) for (const m of exactly(n, kind)) if (stands(n, m) || ((m.popularity ?? 0) >= 100 && row.includes(n))) of(m.id).caption = true;
  for (const n of told) for (const m of exactly(n, kind)) if (stands(n, m)) of(m.id).spoken = true;
  for (const n of inCaption) for (const m of exactly(n, kind)) if ((m.popularity ?? 0) >= WELL_KNOWN) of(m.id).caption = true;
  const plain = new Set(split.map(squash));
  for (const m of [...byTag, ...named(split), ...named(left)]) {
    const keys = [...new Set(namesOf(m).flatMap((n) => [squash(bare(n)), squash(showName(mainTitle(n)))]))].filter((k) => left.includes(k));
    // One plain word is never enough; several ("#lovestory") only for a show people know, by its whole name.
    const everyday = keys.length > 0 && keys.every((k) => ordinary(k) || k.length < 5 || (plain.has(k) && ((m.popularity ?? 0) < WELL_KNOWN || !isCalled(m, k))));
    of(m.id)[everyday ? 'everyday' : 'caption'] = true;
  }
  // A piece of a sentence that happens to be a title: only good together with something else.
  for (const p of pieces) for (const m of exactly(p, kind)) if (known(m)) of(m.id)[p.split(/\s+/).length >= 4 && (m.popularity ?? 0) >= WELL_KNOWN ? 'caption' : 'everyday'] = true;
  for (const n of said) for (const m of exactly(n, kind)) if (known(m)) {
    const times = squash(c.spoken).split(squash(n)).length - 1;
    of(m.id)[announced.includes(n) || times >= 2 ? 'spoken' : 'passing'] = true;
  }
  for (const n of shown) for (const m of exactly(n, kind)) if ((list && squash(n).length >= 18 && (m.popularity ?? 0) >= 100) || (stands(n, m) && (/\s/.test(n) || [m.title.english, m.title.romaji].some((t) => t && squash(bare(t)) === squash(n)))) || (list && known(m) && screen.some((l) => /^[^\p{L}]*\d/u.test(l) && l.replace(NUMBER, '') === n))) of(m.id).screen = true;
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
    const makers = [...split, ...left, ...capitalsIn(v.caption.replace(TAG, ' ')).map(startless), ...labels];
    const others = [...asked.map((u) => u.name), ...shown.filter((l) => l.split(/\s+/).length === 2).slice(0, 3)];
    const got = await byCharacters([...makers.slice(0, 4), ...others].filter((n) => n.length >= 5), kind).catch(() => []);
    const by = new Set(makers.map((n) => n.trim()));
    for (const g of got) of(g.id).who.push({ name: g.name, maker: g.only && by.has(g.said) });
  }
  if (kind === 'anime') for (const x of c.scenes) if (x.alike >= ALIKE) of(x.id).scenes.push(x);
  if (!cases.size) return { found: [], one: null, kinds: 0, list };

  // Seasons and films of one show count together.
  const weight = (x: Case) => Number(x.caption) * 4 + Number(x.maker) * 4 + (Number(x.spoken) + Number(x.screen)) * 3 + x.scenes.length * 3 + x.answers.size * 2 + x.who.length * 2 + Number(x.listed) + Number(x.everyday) + x.talk.size * 0.5;
  const media = await byIds(kind, [...cases].sort((a, b) => weight(b[1]) - weight(a[1])).slice(0, 40).map(([id]) => id));
  const shows = new Map<string, { m: Media; w: number; x: Case }>();
  for (const m of media) {
    const x = cases.get(m.id);
    if (!x) continue;
    const key = squash(showName(mainTitle(m.title.romaji ?? m.title.english ?? String(m.id))));
    const had = shows.get(key);
    if (!had) shows.set(key, { m, w: weight(x), x: { ...x, answers: new Set(x.answers), talk: new Set(x.talk), scenes: [...x.scenes], who: [...x.who] } });
    else {
      for (const f of FLAGS) had.x[f] ||= x[f];
      for (const p of x.answers) had.x.answers.add(p);
      for (const p of x.talk) had.x.talk.add(p);
      had.x.scenes.push(...x.scenes);
      had.x.who.push(...x.who);
      if (weight(x) > had.w) Object.assign(had, { m, w: weight(x) });
    }
  }
  const people = new Set([...shows.values()].flatMap((s) => [...s.x.answers])).size;
  const written = [...shows.values()].filter((s) => s.x.listed).length;
  const judged = [...shows.values()].map(({ m, w, x }) => {
    const best = Math.max(0, ...x.scenes.map((s) => s.alike));
    const agree = x.answers.size >= 2 && x.answers.size / people >= 0.6;
    const scenes = x.scenes.length >= 2;
    const others = agree || scenes || x.maker || x.spoken || x.screen;
    // An everyday word is a name after all when something else says so too.
    const caption = x.caption || (x.everyday && (others || x.answers.size > 0 || x.talk.size > 1 || best >= ALIKE));
    // A recommendation video that writes its shows below it.
    const below = list && x.listed && written >= 2;
    // Two characters of one show, or one together with anything else, say which show it is.
    const cast2 = new Set(x.who.map((w) => w.name)).size;
    const cast = cast2 >= 2 || (cast2 === 1 && (x.who[0].maker || x.answers.size > 0 || best >= ALIKE || x.talk.size > 0));
    const kinds = [caption, x.maker || agree, x.spoken, x.screen, scenes, below, cast].filter(Boolean).length;
    const maybe = cast2 > 0 || (list && x.everyday && tagged.has(m.id) && (m.popularity ?? 0) >= 20_000) || x.listed || x.passing || x.answers.size > 0 || best >= (c.asked ? ALIKE : ALIKE_ALONE) || x.talk.size >= 3 || (x.compared && !x.everyday);
    const episodes = [...new Set(x.scenes.map((s) => s.episode).filter(Boolean))];
    const why = [
      x.caption ? 'Named in the caption' : caption && !x.spoken && !x.screen && 'Its name is mentioned',
      cast2 > 0 && `${[...new Set(x.who.map((w) => w.name))].slice(0, 3).join(', ')} ${cast2 > 1 ? 'are' : 'is'} from it`,
      x.maker && "The video's maker says so",
      x.spoken && 'Said in the video',
      x.screen && 'Written in the video',
      x.answers.size > 0 && (x.answers.size === 1 ? '1 person says so in the comments' : `${x.answers.size} people say so in the comments`),
      x.scenes.length > 0 && (scenes || c.asked || best >= ALIKE_ALONE) && `${x.scenes.length === 1 ? '1 scene looks' : `${x.scenes.length} scenes look`} like it${episodes.length === 1 ? ` (episode ${episodes[0]})` : ''}, ${Math.round(best * 100)}% alike`,
      x.listed && 'In the description',
      x.passing && !x.spoken && !x.screen && 'Mentioned in the video',
      !x.answers.size && x.talk.size >= 3 && 'Talked about in the comments',
      !kinds && x.everyday && tagged.has(m.id) && !x.compared && 'Its name is a hashtag here',
      !kinds && x.compared && 'Only compared with it',
    ].filter((t): t is string => !!t);
    // "If you like X": the video is about the others.
    const sure = kinds > 0 && !(list && x.compared);
    return { media: m, sure, why, w, kinds, maybe, x, best, agree };
  });
  const sure = judged.filter((j) => j.sure).sort((a, b) => b.kinds - a.kinds || b.w - a.w);
  const maybe = judged.filter((j) => !j.sure && j.maybe && !(sure.length && j.x.compared && !j.x.listed)).sort((a, b) => b.w - a.w);
  // Something speaks for another show: ask.
  const against = (id: number) => judged.some((j) => j.media.id !== id && (j.agree || j.best >= ALIKE_ALONE || j.x.maker));
  const top = sure[0];
  const one = sure.length === 1 && !top.x.compared && !list && (top.kinds >= 2 || ((top.x.caption || top.x.maker) && !against(top.media.id))) ? top.media : null;
  return { found: [...sure, ...maybe].slice(0, list ? 25 : 12).map(({ media: m, sure: ok, why }) => ({ media: m, sure: ok, why })), one, kinds: top?.kinds ?? 0, list };
}
