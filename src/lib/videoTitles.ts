// Which anime or manga is a TikTok, YouTube or Instagram video about? Read from its caption, hashtags and description.
//
// Hashtags have no spaces ("#vinlandsaga"), which AniList's search can't read. So names are compared with everything
// but letters and digits taken out: against the most popular shows (one request, kept a week), Lumina's list of new
// ones, and Kitsu for the rest. Names written out are looked up on AniList. Every page of a question counts towards
// AniList's 30 a minute, so what this device already knows goes first and each step asks as little as it can. Nothing is guessed: `sure` is only for a
// name that was really written there, and only a video with one sure name is saved without asking (lib/share.ts).
import type { MediaKind } from '../state';
import { CARD_FIELDS, gql, isManga, kindToType, seenMedia, type Media } from './anilist';
import { kitsuIds } from './smartSearch';
import { titleIndex } from './titleIndex';
import { mainTitle, namesOf } from './titleMatch';

export interface VideoText {
  /** What the maker wrote: the title or caption, and anything shared along with the link. */
  caption: string;
  /** Less to go by: a long description, words shown in the video, and tags only search engines see. */
  extra: string;
  /** Its cover picture. */
  cover?: string;
}
export interface FoundTitle {
  media: Media;
  /** Its name is written there. */
  sure: boolean;
  /** Found by picture: how alike (0..1), and which episode. */
  alike?: number;
  episode?: string;
}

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
        return { caption: item.desc, extra: [...shown, ...(item.suggestedWords ?? [])].filter((x) => typeof x === 'string').join('\n'), cover: https(item.video?.cover) };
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
    const keys = part.match(/"keywords":(\[(?:"(?:[^"\\]|\\.)*",?)*\])/)?.[1];
    let tags: string[] = [];
    try {
      tags = keys ? JSON.parse(keys) : [];
    } catch {
      /* no tags then */
    }
    const id = text('videoId');
    return { caption: text('title'), extra: `${text('shortDescription')}\n${tags.join('\n')}`, cover: /^[\w-]{6,20}$/.test(id) ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : undefined };
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const og = (p: string) => doc.querySelector(`meta[property="og:${p}"]`)?.getAttribute('content') ?? '';
  return { caption: og('title') || og('description'), extra: '', cover: https(og('image')) };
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
}
const KEY = 'lumina.popularNames.v2:';
const WEEK = 7 * 86_400_000;
type Popular = { id: number; names: string[]; other: string[] }[];

async function popular(kind: MediaKind): Promise<Popular> {
  let old: { at: number; list: Popular } | null = null;
  try {
    old = JSON.parse(localStorage.getItem(KEY + kind) ?? 'null');
  } catch {
    /* damaged: asked again */
  }
  if (old && Date.now() - old.at < WEEK) return old.list;
  try {
    const q = `{ ${[1, 2, 3, 4, 5].map((p) => `p${p}: Page(page: ${p}, perPage: 50) { media(type: ${kindToType(kind)}, format_not: NOVEL, isAdult: false, sort: POPULARITY_DESC) { id title { romaji english } synonyms } }`).join(' ')} }`;
    const d = await gql<Record<string, { media: Media[] }>>(q, {}, { useCache: false, priority: true });
    const list = Object.values(d).flatMap((p) => p.media.map((m) => ({ id: m.id, names: [m.title.english, m.title.romaji].filter((t): t is string => !!t), other: m.synonyms ?? [] })));
    try {
      localStorage.setItem(KEY + kind, JSON.stringify({ at: Date.now(), list }));
    } catch {
      /* storage full: asked again next time */
    }
    return list;
  } catch {
    return old?.list ?? [];
  }
}

/** Every known name, squashed. The most popular show keeps a name that several have. */
function nameMap(list: Popular): Map<string, Known> {
  const map = new Map<string, Known>();
  const put = (t: string, id: number, main: boolean, least: number) => {
    const k = squash(t);
    if (k.length >= least && !map.has(k)) map.set(k, { id, main });
  };
  for (const m of list) for (const t of m.names) put(t, m.id, true, 3);
  for (const m of list) for (const t of m.names) put(mainTitle(t), m.id, true, 5);
  for (const m of list) for (const t of m.other) put(t, m.id, false, 3);
  return map;
}

// ───────────── Reading a caption ─────────────
/** Names that are also everyday words: they count, but you are asked. */
const EVERYDAY = new Set('monster another orange given gate charlotte erased gamers overlord free relife air angel beasts blue days eden darling yourname bleach akira nana fate trigger switch bet summer school friends love kids wolf children promise power hero heroes legend samurai ninja world hunter magic music dance game games alice canaan paprika memories metropolis planetes shiki barakamon drifters inuyashiki clannad typhoon working perfectblue mushroom orb idol eightysix major area'.split(' '));
/** Tags about videos, not about a show. */
const NOT_A_SHOW = /^(anime|manga|otaku|weeb|fyp|foryou|viral|trending|shorts?|reels?|edits?|amv|explore|recommend|crunchyroll|netflix|hulu|cosplay|fypシ|tiktok|instagram|youtube)|(anime|manga|edit|edits|amv|fyp|shorts|recommendations?|towatch|viral|moments)$/;
const LIKE = /(?:\blike|similar to|better than|fans? of|feels? of|remind(?:s|ed)? (?:me|you) of|vibes? of|give(?:s)? me(?: the)?)\s*$/i;
/** "3 anime you should watch", "Top 10 …": about several shows, or about none of the ones it names. */
const A_LIST = /\btop\s*\d+\b|\b\d+\s+(?:[\p{L}'-]+\s+){0,4}(?:animes?|shows?|series|movies)\b|\bif you (?:like|love|liked|loved|enjoy)/iu;
const LABEL = /(?:^|[\n|•])\s*(?:[^\p{L}\p{N}\n]{0,4})(?:anime(?: name)?|name|title|show|sauce|source)\s*[:：>–-]+\s*([^\n#]{2,120})/giu;

const TAG = /#([\p{L}\p{N}_]+)/gu;
export const tagsIn = (text: string) => [...text.matchAll(TAG)].map((m) => squash(m[1])).filter((t) => t.length >= 3 && !NOT_A_SHOW.test(t));

interface Hit {
  id: number;
  sure: boolean;
}

/** Known names in running text: the longest one at each spot. */
function inText(text: string, names: Map<string, Known>): Hit[] {
  const plain = text.replace(/https?:\/\/\S+/g, ' ').replace(TAG, ' ').replace(/@[\w.]+/g, ' ');
  const words = [...plain.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’.&-]*/gu)].map((m) => ({ w: m[0], at: m.index }));
  const hits: Hit[] = [];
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
      hits.push({ id: known.id, sure: !EVERYDAY.has(k) && !LIKE.test(plain.slice(Math.max(0, words[i].at - 30), words[i].at)) });
      used = n;
    }
    i += used || 1;
  }
  return hits;
}

const fits = (m: Media, key: string) => namesOf(m).some((n) => squash(n) === key || squash(mainTitle(n)) === key) || squash(m.title.native ?? '') === key;

/** Names written out that aren't in our lists: AniList knows them all. */
async function askAniList(names: string[], kind: MediaKind, most = 4): Promise<Media[]> {
  const list = [...new Set(names.map((n) => n.trim()))].filter((n) => squash(n).length >= 4).slice(0, most);
  if (!list.length) return [];
  const q = `query (${list.map((_, i) => `$s${i}: String`).join(', ')}) { ${list.map((_, i) => `t${i}: Page(perPage: 5) { media(search: $s${i}, type: ${kindToType(kind)}, format_not: NOVEL, isAdult: false, sort: SEARCH_MATCH) { id popularity title { romaji english native userPreferred } synonyms } }`).join(' ')} }`;
  const d = await gql<Record<string, { media: Media[] }>>(q, Object.fromEntries(list.map((n, i) => [`s${i}`, n])), { priority: true });
  return list.flatMap((n, i) => (d[`t${i}`]?.media ?? []).filter((m) => fits(m, squash(n))).sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).slice(0, 1));
}

/** Tags none of our lists know. Kitsu finds candidates; only one whose name is exactly the tag counts. */
async function askKitsu(tags: string[], kind: MediaKind): Promise<Media[]> {
  const got = await Promise.all(tags.map((t) => kitsuIds(t, kind).catch(() => ({ al: [], mal: [] }))));
  const all = await byIds(kind, [...new Set(got.flatMap((g) => g.al.slice(0, 5)))], [...new Set(got.flatMap((g) => g.mal.slice(0, 5)))]);
  return tags.flatMap((t) => all.filter((m) => fits(m, t)).sort((x, y) => (y.popularity ?? 0) - (x.popularity ?? 0)).slice(0, 1));
}

export interface Found {
  found: FoundTitle[];
  /** The only one the video is surely about: may be saved without asking. */
  one: Media | null;
}

const SAYS_MANGA = /manga|manhwa|manhua|webtoon|\bread(?:ing)?\b|\bchapters?\b/i;
const SAYS_ANIME = /anime|\bepisodes?\b|\bamv\b|\bwatch(?:ing)?\b/i;

/** The titles a video names, surest first. A name that is both an anime and a manga is asked about, unless the video says which. */
export async function findTitles(v: VideoText): Promise<Found> {
  const manga = SAYS_MANGA.test(v.caption);
  const anime = SAYS_ANIME.test(v.caption);
  if (manga !== anime) {
    const said = await findKind(v, manga ? 'manga' : 'anime');
    if (said.found.length) return said;
    const other = await findKind(v, manga ? 'anime' : 'manga');
    return { ...other, one: null };
  }
  const [a, m] = await Promise.all([findKind(v, 'anime'), findKind(v, 'manga')]);
  const found = [...a.found, ...m.found].sort((x, y) => Number(y.sure) - Number(x.sure)).slice(0, 14);
  return { found, one: a.found.length && m.found.length ? null : (a.one ?? m.one) };
}

async function findKind(v: VideoText, kind: MediaKind): Promise<Found> {
  const fresh: Popular = titleIndex().filter((t) => t.kind === kind && !t.isAdult).sort((a, b) => b.popularity - a.popularity).map((t) => ({ id: t.id, names: t.titles.slice(0, 2), other: t.titles.slice(2) }));
  const seen: Popular = seenMedia().filter((m) => isManga(m) === (kind === 'manga') && !m.isAdult && m.format !== 'NOVEL').sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0)).map((m) => ({ id: m.id, names: [m.title.english, m.title.romaji].filter((t): t is string => !!t), other: m.synonyms ?? [] }));
  const names = nameMap([...(await popular(kind)), ...seen, ...fresh]);
  const hits = new Map<number, boolean>();
  const doubted = new Set<number>();
  const add = (id: number, sure: boolean) => hits.set(id, (hits.get(id) ?? false) || sure);

  for (const h of inText(v.caption, names)) {
    add(h.id, h.sure);
    if (!h.sure) doubted.add(h.id);
  }
  const left: string[] = [];
  for (const t of new Set(tagsIn(v.caption))) {
    const k = names.get(t);
    if (k) add(k.id, !EVERYDAY.has(t));
    else left.push(t);
  }
  const labelled = [...v.caption.matchAll(LABEL)].map((m) => m[1]);
  const labels = labelled.flatMap((l) => [l, ...l.split(/[|,/•]/)]);
  // Pieces of the caption that could be a name by themselves.
  const pieces = v.caption.replace(TAG, '\n').split(/[\n|•"“”「」『』()[\]!?:,]|\s[-–—]\s|\.\s/).map((p) => p.trim()).filter((p) => p && p.split(/\s+/).length <= 9);
  const [byLabel, byPiece, byTag] = await Promise.all([
    askAniList(labels, kind),
    hits.size ? [] : askAniList(pieces, kind),
    askKitsu(left.slice(0, 5), kind),
  ]);
  for (const m of byLabel) add(m.id, true);
  for (const m of byPiece) add(m.id, false);
  for (const m of byTag) add(m.id, true);

  // The description is often about the whole channel: what it names is offered, never saved by itself.
  if (v.extra) {
    for (const h of inText(v.extra, names)) add(h.id, false);
    const rest: string[] = [];
    for (const t of new Set(tagsIn(v.extra))) (names.has(t) ? add(names.get(t)!.id, false) : rest.push(t));
    if (hits.size < 6) {
      const lines = v.extra.split('\n').map((l) => l.replace(/^\s*(?:\d+[.):]|[•*-])\s*/, '').split(/\s+[—–|-]\s+/)[0].trim()).filter((l) => /^[\p{Lu}\p{N}]/u.test(l) && l.split(/\s+/).length <= 8 && !/[:#@]|https?:/.test(l));
      const listed = [...v.extra.matchAll(LABEL)].flatMap((m) => m[1].split(/[|,/•]/));
      for (const m of await askAniList([...listed, ...lines], kind, 7).catch(() => [])) add(m.id, false);
    }
  }
  if (!hits.size) return { found: [], one: null };
  const order = [...hits].sort((a, b) => Number(b[1]) - Number(a[1])).slice(0, 12);
  const got = await byIds(kind, order.map(([id]) => id));
  const found = order.flatMap(([id, sure]) => {
    const media = got.find((m) => m.id === id);
    return media ? [{ media, sure }] : [];
  });
  const sure = found.filter((f) => f.sure);
  const one = sure.length === 1 && !doubted.has(sure[0].media.id) && !A_LIST.test(v.caption) ? sure[0].media : null;
  return { found, one };
}

// ───────────── By picture ─────────────
/**
 * trace.moe finds the scene a picture is from (free, about 100 a month for each internet address). It only knows anime,
 * and text or borders over the picture mislead it, so what it says is offered with how alike it is, never saved by itself.
 */
export async function findByPicture(pic: string | Blob): Promise<FoundTitle[]> {
  const url = 'https://api.trace.moe/search?cutBorders';
  let r: Response;
  if (typeof pic === 'string') r = await fetch(`${url}&url=${encodeURIComponent(pic)}`, { signal: AbortSignal.timeout(25_000) });
  else {
    const body = new FormData();
    body.append('image', pic, 'picture.jpg');
    r = await fetch(url, { method: 'POST', body, signal: AbortSignal.timeout(40_000) });
  }
  if (r.status === 402 || r.status === 429) throw new Error('The picture search has had enough questions for now. Try again later, or type the name.');
  if (!r.ok) throw new Error("The picture search couldn't read this picture.");
  const best = new Map<number, { alike: number; episode?: string }>();
  for (const x of ((await r.json()).result ?? []) as { anilist: number; similarity: number; episode?: unknown }[]) {
    if (x.similarity >= 0.85 && x.similarity > (best.get(x.anilist)?.alike ?? 0)) best.set(x.anilist, { alike: x.similarity, episode: typeof x.episode === 'number' ? String(x.episode) : undefined });
  }
  const top = [...best].sort((a, b) => b[1].alike - a[1].alike).slice(0, 4);
  if (!top.length) return [];
  const got = await byIds('anime', top.map(([id]) => id));
  return top.flatMap(([id, x]) => {
    const media = got.find((m) => m.id === id);
    return media ? [{ media, sure: false, ...x }] : [];
  });
}
