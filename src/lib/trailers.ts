// Trailers. AniList has one for many titles, but not all, and some were taken down since. So the one it names is
// checked, and when there is none (a title announced yesterday, a manga, an older show) YouTube is searched and
// only a video that is clearly this title's official trailer is taken: the right name, the right season, the
// right length, not a reaction or a fan edit. What was found is remembered; what wasn't is looked for again soon,
// so a new title gets its trailer by itself once one is out.
import { useEffect, useState } from 'react';
import { fetchMedia, isManga, type Media, type MediaDetail } from './anilist';
import { playableUrl } from './extensions';

export interface Trailer {
  id: string;
  /** The video's own title, for choosing between several. */
  name: string;
  /** A manga's anime adaptation: said on the button. */
  anime?: boolean;
}

const KEY = 'lumina.trailers.v1';
const DAY = 24 * 3600_000;
type Kept = Record<string, { at: number; list: Trailer[]; soon?: boolean }>;
const read = (): Kept => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
};
function kept(id: number): Trailer[] | null {
  const k = read()[id];
  if (!k) return null;
  // Something new may come out for a title that isn't finished; nothing found is asked again sooner.
  const ttl = k.soon ? (k.list.length ? 3 : 1) : k.list.length ? 30 : 14;
  return Date.now() - k.at < ttl * DAY ? k.list : null;
}
function keep(media: Media, list: Trailer[]) {
  const all = read();
  all[media.id] = { at: Date.now(), list, soon: media.status !== 'FINISHED' && media.status !== 'CANCELLED' };
  const keys = Object.keys(all);
  if (keys.length > 400) for (const k of keys.sort((a, b) => all[+a].at - all[+b].at).slice(0, keys.length - 400)) delete all[+k];
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* looked up again next time */
  }
}

// ───────────── Matching ─────────────
const ROMAN: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };
const WORDS: Record<string, number> = { first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 };
const plain = (t: string) =>
  t
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** Which season and part a title names ("Season 2", "2nd Season", "II", "Final Season", "Part 2"). 0: doesn't say. */
export function seasonIn(title: string): { season: number; part: number; final: boolean } {
  const t = plain(title);
  const season =
    Number(/\bseason (\d{1,2})\b/.exec(t)?.[1] ?? /\b(\d{1,2})(?:st|nd|rd|th) season\b/.exec(t)?.[1] ?? /\bs(\d{1,2})\b/.exec(t)?.[1] ?? /第\s?(\d{1,2})\s?期/.exec(t)?.[1] ?? 0) ||
    WORDS[/\b(first|second|third|fourth|fifth|sixth) season\b/.exec(t)?.[1] ?? ''] ||
    ROMAN[/ (ii|iii|iv|vi)\b/.exec(t)?.[1] ?? ''] ||
    0;
  const part = Number(/\b(?:part|cour) (\d)\b/.exec(t)?.[1] ?? /\b(\d)(?:st|nd|rd|th) cour\b/.exec(t)?.[1] ?? 0);
  return { season, part, final: /\bfinal season\b/.test(t) };
}
const FILLER = new Set(['the', 'a', 'an', 'of', 'and', 'no', 'wa', 'ga', 'to', 'in', 'season', 'part', 'cour', 'final', 'tv', 'movie', 'film', 'series', 'st', 'nd', 'rd', 'th', 'ii', 'iii', 'iv', 'vi']);
const core = (t: string) => plain(t).split(' ').filter((w) => w && !FILLER.has(w) && !/^(\d{1,2}|\d(st|nd|rd|th)|s\d)$/.test(w));

const PROMO = /\btrailers?\b|\bpv ?\d?\b|\bteaser|\bpromo|\bcm\b|announcement|予告|特報|ティザー|トレーラー/i;
const NOT_IT =
  /\breact|\breview|\bamv\b|\bmmv\b|\bfan.?(made|animation|trailer)|\bconcept\b|\bparody|explained|\brecap|breakdown|\bending\b|\bcreditless|\bopening (song|full)|\bfull (opening|ending|episode|movie)|\bepisode \d|\bep ?\d|\bclip\b|\bcosplay|\bgameplay|\bgame\b|\bunboxing|\bdub reaction|\btop \d|\bnews\b|\btheory|\bedit\b|\b(1|one) hour|live.?action|\bconcert|\bmusical|\bstage play|\bcomparison|\bai\b.?(generated|trailer)/i;
/** Studios, publishers and services that put up real trailers. Fan channels name themselves "Official Anime" too. */
const OFFICIAL =
  /^(crunchyroll|netflix anime|netflix|muse |ani-?one|aniplex|hidive|sentai|funimation|viz |gkids|prime video|disney|hulu|adult swim|toonami|yen press|kodansha|square enix|seven seas|tappytoon|webtoon|tapas|shonen jump|shueisha|manga plus|k manga|remow|it.?s anime|medialink|plaion|all the anime|anime limited|manga entertainment|madman|bandai|toei animation|tms |mappa|ufotable|kyoani|wit studio|cloverworks|p\.?a\.?\s?works|studio ghibli|warner bros|sony pictures|discotek|aniplus|bilibili anime)|toho|kadokawa|角川|aniplex|アニプレックス|pony ?canyon|ポニーキャニオン|avex|エイベックス|king ?amusement|キングレコード|バンダイ|東映|東宝|講談社|集英社|小学館|少年ジャンプ|ジャンプチャンネル|スクウェア|松竹|ワーナー|vap|フリュー|dmm|日テレ|tbs|公式/i;

export interface Found {
  id: string;
  title: string;
  channel: string;
  verified: boolean;
  secs: number;
  yearsAgo: number;
}
/** How surely a video is this title's trailer; 0 = it isn't. */
export function trailerScore(media: Pick<Media, 'title' | 'format' | 'seasonYear'> & { synonyms?: string[] | null }, v: Found, manga = false, now = new Date().getFullYear()): number {
  if (!PROMO.test(v.title) || NOT_IT.test(v.title)) return 0;
  if (v.secs && (v.secs < 10 || v.secs > 420)) return 0;
  const names = [media.title.english, media.title.romaji, media.title.native, ...(media.synonyms ?? [])].filter((x): x is string => !!x);
  const text = ` ${plain(v.title)} `;
  const words = new Set(text.trim().split(' '));
  let fit = 0;
  for (const n of names) {
    const w = core(n);
    const whole = plain(n);
    // Japanese titles have no spaces to split on: the whole name has to be in there.
    if (/[぀-ヿ一-鿿]/.test(whole)) {
      if (whole.replace(/ /g, '').length >= 3 && text.replace(/ /g, '').includes(whole.replace(/ /g, ''))) fit = Math.max(fit, 1);
      continue;
    }
    if (!w.length) continue;
    const hit = w.filter((x) => words.has(x)).length / w.length;
    // A one-word name ("Monster") is in all kinds of videos: it must open the video's title.
    if (w.length === 1 && !text.trim().replace(/^(official|new|tv|anime|the) /g, '').startsWith(w[0])) continue;
    fit = Math.max(fit, hit);
  }
  if (fit < 0.8) return 0;
  // Season 2's page gets season 2's trailer, and the first season's page never a later one's.
  const want = names.map(seasonIn).reduce((a, b) => ({ season: a.season || b.season, part: a.part || b.part, final: a.final || b.final }));
  const has = seasonIn(v.title);
  if (want.final !== has.final && (has.final || !has.season)) return 0;
  if ((want.season || 1) !== (has.season || 1) && !(want.final && !has.season)) return 0;
  if (has.part && has.part !== (want.part || 1)) return 0;
  const movie = /\b(movie|film)\b|劇場版|in (theaters|theatres|cinemas)/i.test(v.title);
  if (movie !== (media.format === 'MOVIE') && movie) return 0;
  if (manga !== /\bmanga\b|\bmanhwa\b|\bwebtoon\b|\bcomics?\b|漫画|コミック/i.test(v.title) && manga) return 0;
  if (!manga && /\bmanga\b/i.test(v.title)) return 0;
  // Made-up trailers for titles that aren't out yet are everywhere: only a real publisher's channel counts, the
  // show's own channel, or at least a verified one that calls it official.
  const channel = plain(v.channel);
  const own = names.some((n) => core(n).length > 1 && core(n).every((w) => channel.includes(w)) && !/fan|clips|edits/.test(channel));
  const known = OFFICIAL.test(v.channel.trim()) || own;
  if (!known && !(v.verified && /official|公式/i.test(v.title) && !/select|flix|movie|trailer|fan/i.test(v.channel))) return 0;
  let score = fit * 4 + (known ? 3 : 0) + (v.verified ? 1 : 0) + (/official|公式/i.test(v.title) ? 1 : 0) + (/trailer|本予告|\bpv\b/i.test(v.title) ? 1 : 0) - (/teaser|特報|announcement|\bcm\b/i.test(v.title) ? 1 : 0);
  // Netflix's live-action remakes share the name; its anime trailers say so (or are on Netflix Anime).
  if (/^netflix/i.test(v.channel) && !/anime/i.test(v.channel) && !/anime/i.test(v.title)) score -= 4;
  // The same trailer for another country: only when there is nothing better.
  if (/officiel|oficial|offiziell|ufficiale|vostfr|legendado|dublado|doblad|subtitulad|untertitel|\bomu\b|\bomdu\b|deutsch|fran[cç]ais|espa[nñ]ol|italiano|bahasa|hindi|tamil|telugu/i.test(v.title)) score -= 1.5;
  // Put online years away from the release: another version of it, or a re-upload.
  if (media.seasonYear && media.seasonYear >= 2012 && Math.abs(now - v.yearsAgo - media.seasonYear) > 2) score -= 2;
  return score;
}
const ENOUGH = 6;

// ───────────── YouTube ─────────────
const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
  Cookie: 'SOCS=CAI',
};
async function get(url: string, ms = 9000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(await playableUrl(url, HEADERS), { signal: ctl.signal });
    return { status: r.status, text: await r.text() };
  } finally {
    clearTimeout(t);
  }
}
/** The videos of a YouTube results page. */
export function parseResults(html: string): Found[] {
  const at = html.indexOf('ytInitialData = ');
  if (at < 0) return [];
  const end = html.indexOf(';</script>', at);
  let data: any;
  try {
    data = JSON.parse(html.slice(at + 16, end));
  } catch {
    return [];
  }
  const out: Found[] = [];
  const walk = (o: any) => {
    if (!o || typeof o !== 'object' || out.length >= 25) return;
    const v = o.videoRenderer;
    if (v && /^[\w-]{11}$/.test(v.videoId ?? '')) {
      const ago = String(v.publishedTimeText?.simpleText ?? '');
      out.push({
        id: v.videoId,
        title: (v.title?.runs ?? []).map((x: any) => x.text).join(''),
        channel: v.ownerText?.runs?.[0]?.text ?? '',
        verified: JSON.stringify(v.ownerBadges ?? '').includes('VERIFIED'),
        secs: String(v.lengthText?.simpleText ?? '').split(':').reduce((n, x) => n * 60 + Number(x || 0), 0),
        yearsAgo: Number(/(\d+)\s*(?:year|y)/.exec(ago)?.[1] ?? 0),
      });
      return;
    }
    for (const x of Array.isArray(o) ? o : Object.values(o)) walk(x);
  };
  walk(data);
  return out;
}
/** Whether a video is still up and may be shown in other apps, and its title. Null: gone. */
async function stillThere(id: string): Promise<string | null> {
  const r = await get(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, 6000);
  if (r.status >= 500 || r.status === 429) throw new Error(`HTTP ${r.status}`);
  if (r.status !== 200) return null;
  try {
    return String(JSON.parse(r.text).title ?? '');
  } catch {
    return '';
  }
}
/** Kitsu lists trailers too, often for titles AniList has none for. Found by the AniList id, so it's never a guess. */
async function fromKitsu(media: Media): Promise<Trailer | null> {
  const r = await fetch(`https://kitsu.app/api/edge/mappings?filter%5BexternalSite%5D=anilist%2Fanime&filter%5BexternalId%5D=${media.id}&include=item`, {
    headers: { Accept: 'application/vnd.api+json' },
    signal: AbortSignal.timeout(7000),
  });
  if (!r.ok) return null;
  const j = await r.json();
  const id = (j.included ?? []).find((x: any) => x.type === 'anime')?.attributes?.youtubeVideoId;
  if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) return null;
  const name = await stillThere(id);
  if (name === null || /\bopening\b|\bending\b|full episode/i.test(name)) return null;
  const want = Math.max(...[media.title.english, media.title.romaji].map((n) => seasonIn(n ?? '').season));
  const has = seasonIn(name).season;
  return has && (want || 1) !== has ? null : { id, name: name || 'Trailer' };
}
// YouTube turns away whoever searches too often. One search at a time, a pause between them, and after a refusal
// none for a while.
let turn: Promise<unknown> = Promise.resolve();
let quietUntil = 0;
function results(q: string): Promise<Found[] | null> {
  const p = turn.then(async () => {
    if (Date.now() < quietUntil) return null;
    const r = await get(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`).catch(() => null);
    const found = r?.status === 200 ? parseResults(r.text) : [];
    if (!found.length) quietUntil = Date.now() + 20 * 60_000;
    return found.length ? found : null;
  });
  turn = p.then(() => new Promise((ok) => setTimeout(ok, 1500)));
  return p;
}
async function search(media: Media, manga: boolean): Promise<{ list: Trailer[]; failed: boolean }> {
  const names = [media.title.english, media.title.romaji].filter((x): x is string => !!x);
  const queries = [...new Set(names)].slice(0, 2).map((n) => `${n} ${manga ? 'manga official trailer' : media.format === 'MOVIE' ? 'movie official trailer' : 'anime official trailer'}`);
  const best = new Map<string, { t: Trailer; score: number }>();
  let failed = false;
  for (const q of queries) {
    const found = await results(q);
    if (!found) failed = true;
    for (const v of found ?? []) {
      const score = trailerScore(media, v, manga);
      if (score >= ENOUGH && (best.get(v.id)?.score ?? 0) < score) best.set(v.id, { t: { id: v.id, name: v.title }, score });
    }
    // The English name found a sure one: no need to ask with the Japanese one too.
    if ([...best.values()].some((b) => b.score >= 8)) break;
  }
  return { list: [...best.values()].sort((a, b) => b.score - a.score).slice(0, 4).map((b) => b.t), failed: failed && !best.size };
}

const running = new Map<string, Promise<Trailer[]>>();
/** The trailers of a title, the best first (empty: none). `deep` false (a card under the mouse): no YouTube search. */
export function findTrailers(media: Media, deep = true): Promise<Trailer[]> {
  const have = kept(media.id);
  if (have) return Promise.resolve(have);
  const key = `${media.id}${deep}`;
  let p = running.get(key);
  if (!p) {
    p = look(media, deep).finally(() => running.delete(key));
    running.set(key, p);
    p.catch(() => {});
  }
  return p;
}
async function look(media: Media, deep: boolean): Promise<Trailer[]> {
  const given = media.trailer?.site === 'youtube' ? media.trailer.id : null;
  const manga = isManga(media);
  let first: Trailer | null = null;
  if (given) {
    // AniList's own: right nearly always. Dropped if it's gone, or is plainly another season's.
    const name = await stillThere(given).catch(() => '');
    if (name !== null) {
      const want = Math.max(...[media.title.english, media.title.romaji].map((n) => seasonIn(n ?? '').season));
      const has = seasonIn(name).season;
      first = { id: given, name: name || 'Trailer' };
      if (!has || !want || has === want) return (keep(media, [first]), [first]);
    }
  }
  if (!manga) {
    const k = await fromKitsu(media).catch(() => null);
    if (k) return (keep(media, [k]), [k]);
  }
  if (media.isAdult || !deep) return first ? [first] : [];
  const { list, failed } = await search(media, manga);
  if (first && !list.some((x) => x.id === first!.id)) list.push(first);
  if (manga && !list.length) {
    // Most manga have no trailer of their own: the anime made from it shows what it's about.
    const edges = (media as MediaDetail).relations?.edges ?? (await fetchMedia(media.id).catch(() => null))?.relations?.edges ?? [];
    const anime = edges.filter((e) => e.relationType === 'ADAPTATION' && !isManga(e.node) && !e.node.isAdult).map((e) => e.node);
    const pick = anime.find((a) => a.format === 'TV') ?? anime[0];
    if (pick) list.push(...(await findTrailers(pick).catch(() => [])).slice(0, 2).map((t) => ({ ...t, anime: true })));
  }
  // YouTube didn't answer: not the same as "there is none".
  if (list.length || !failed) keep(media, list);
  return list;
}
/** A video turned out not to play here: forget it, so another one is found next time. */
export function dropTrailer(mediaId: number, id: string) {
  const all = read();
  const k = all[mediaId];
  if (!k) return;
  k.list = k.list.filter((t) => t.id !== id);
  if (!k.list.length) k.soon = true;
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    /* fine */
  }
}

/** The trailers for a title on screen. AniList's shows at once; `on` false: don't look (yet). */
export function useTrailers(media: Media | null, on = true, deep = true): Trailer[] {
  const given = media?.trailer?.site === 'youtube' ? media.trailer.id : null;
  const start = (): Trailer[] => (media ? (kept(media.id) ?? (given ? [{ id: given, name: 'Trailer' }] : [])) : []);
  const [list, setList] = useState<Trailer[]>(start);
  useEffect(() => {
    setList(start());
    if (!media || !on) return;
    let alive = true;
    const t = setTimeout(() => void findTrailers(media, deep).then((l) => alive && setList(l), () => {}), 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media?.id, given, on, deep]);
  return list;
}
