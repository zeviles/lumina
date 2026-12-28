// Official English volume covers for manga: MangaDex first (only the entry whose AniList link matches),
// then Open Library for licensed series MangaDex has no English covers for ("<Title>, Vol. 1" from an English publisher).
// Results (including "no English cover") are cached in localStorage; requests are queued to stay under MangaDex's rate limit.
import { useEffect, useState } from 'react';
import { isManga, type Media } from './anilist';
import { useAppState } from '../state';
import { quiet } from './images';

const API = 'https://api.mangadex.org';
const KEY = 'lumina.enCovers.v4';
const MISS_TTL = 3 * 24 * 3600_000; // retry titles without an English cover after 3 days

type Entry = { u: string; t: number }; // u = '' means none found
let cache: Record<string, Entry> = {};
try {
  cache = JSON.parse(localStorage.getItem(KEY) || '{}');
} catch {
  cache = {};
}
let saveTimer: number | undefined;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(KEY, JSON.stringify(cache));
    } catch {
      /* storage full: keep in memory */
    }
  }, 500);
};

const inflight = new Map<number, Promise<string>>();
const listeners = new Map<number, Set<(u: string) => void>>();

// Simple queue: at most 2 lookups at a time, ~4 requests a second overall.
let active = 0;
const waiting: (() => void)[] = [];
const slot = () =>
  new Promise<void>((res) => {
    if (active < 2) {
      active++;
      res();
    } else waiting.push(res);
  });
const release = () => {
  window.setTimeout(() => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }, 250);
};

async function getJson(url: string) {
  // Desktop: through the main process (MangaDex rejects the app's file:// origin). Elsewhere: plain fetch.
  if (window.lumina.coverApi) return window.lumina.coverApi(url);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`MangaDex ${r.status}`);
  return r.json();
}

const EN_PUBLISHER = /\b(viz|yen (press|on)|kodansha|seven seas|dark horse|square enix|vertical|tokyopop|ize press|j-novel|one peace|udon|ghost ship|airship|denpa|titan|tappytoon|webtoon|shonen jump|del rey|digital manga|sublime|kaiten|inklore|azuki)\b/i;
const plain = (t: string) => t.normalize('NFKC').toLowerCase().replace(/[×]/g, 'x').replace(/[^a-z0-9]+/g, ' ').trim();

/** Volume 1 of the English edition on Open Library, e.g. "Spy x Family, Vol. 1" published by VIZ. */
async function openLibrary(titles: string[]): Promise<string> {
  for (const t of titles) {
    const want = plain(t);
    if (!want) continue;
    const d = await getJson(`https://openlibrary.org/search.json?language=eng&limit=8&fields=title,cover_i,publisher&q=${encodeURIComponent(t + ' vol. 1')}`);
    const hit = (d.docs ?? []).find((x: any) => {
      if (!x.cover_i) return false;
      const m = /^(.*?)\s*(?:vol(?:ume)?|v)\s*0*1\b/.exec(plain(x.title ?? ''));
      return !!m && m[1].trim() === want && (x.publisher ?? []).some((p: string) => EN_PUBLISHER.test(p));
    });
    if (hit) return `https://covers.openlibrary.org/b/id/${hit.cover_i}-L.jpg`;
  }
  return '';
}

/** Queued MangaDex/Open Library request (shared rate limit). */
export async function queuedJson(url: string) {
  await slot();
  try {
    return await getJson(url);
  } finally {
    release();
  }
}

/** The MangaDex entry for an AniList manga (the one whose AniList link matches), cached; '' when there's none. */
const MD_KEY = 'lumina.mdIds.v1';
let mdIds: Record<string, { id: string; t: number }> = {};
try {
  mdIds = JSON.parse(localStorage.getItem(MD_KEY) || '{}');
} catch {
  mdIds = {};
}
const mdInflight = new Map<number, Promise<string>>();
async function findMdId(m: Media): Promise<string> {
  const titles = [m.title.english, m.title.romaji, ...(m.synonyms ?? []).slice(0, 1)].filter((t): t is string => !!t);
  for (const t of titles) {
    const d = await getJson(`${API}/manga?limit=5&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica&title=${encodeURIComponent(t)}`);
    const id = d.data?.find((x: any) => String(x.attributes?.links?.al ?? '') === String(m.id))?.id;
    if (id) return id;
  }
  return '';
}
export function mangadexId(m: Media): Promise<string> {
  const hit = mdIds[m.id];
  if (hit && (hit.id || Date.now() - hit.t < MISS_TTL)) return Promise.resolve(hit.id);
  let p = mdInflight.get(m.id);
  if (!p) {
    p = (async () => {
      await slot();
      try {
        return await findMdId(m);
      } finally {
        release();
      }
    })()
      .then((id) => {
        mdIds[m.id] = { id, t: Date.now() };
        try {
          localStorage.setItem(MD_KEY, JSON.stringify(mdIds));
        } catch {
          /* only a cache */
        }
        return id;
      })
      .finally(() => mdInflight.delete(m.id));
    mdInflight.set(m.id, p);
  }
  return p;
}

async function lookup(m: Media): Promise<string> {
  // An answer is as big as a cover: the covers on screen go first.
  await quiet(true);
  const titles = [m.title.english, m.title.romaji, ...(m.synonyms ?? []).slice(0, 1)].filter((t): t is string => !!t);
  let down: unknown;
  const mdId = await mangadexId(m).catch((e) => ((down = e), ''));
  await slot();
  try {
    if (mdId) {
      const c = await getJson(`${API}/cover?limit=1&manga[]=${mdId}&locales[]=en&order[volume]=asc`);
      const file = c.data?.[0]?.attributes?.fileName;
      if (file) return `https://uploads.mangadex.org/covers/${mdId}/${file}.512.jpg`;
    }
    const other = await openLibrary(titles.slice(0, 2));
    // MangaDex didn't answer: "none" isn't known, so it isn't remembered for days.
    if (!other && down) throw down;
    return other;
  } finally {
    release();
  }
}

/** The cached English cover for a manga: a URL, '' if it has none, or undefined if not looked up yet. */
export function cachedEnglishCover(id: number): string | undefined {
  const e = cache[id];
  if (!e) return undefined;
  if (!e.u && Date.now() - e.t > MISS_TTL) return undefined;
  return e.u;
}

export function englishCover(m: Media): Promise<string> {
  const hit = cachedEnglishCover(m.id);
  if (hit !== undefined) return Promise.resolve(hit);
  let p = inflight.get(m.id);
  if (!p) {
    p = lookup(m)
      .then((u) => {
        cache[m.id] = { u, t: Date.now() };
        save();
        listeners.get(m.id)?.forEach((f) => f(u));
        return u;
      })
      .catch(() => '') // network error: not cached, try again next time
      .finally(() => inflight.delete(m.id));
    inflight.set(m.id, p);
  }
  return p;
}

/**
 * The cover to show for a title: the English edition's cover for manga when the language switch is on English.
 * `look`: false until it's worth looking that one up (its own cover is on screen).
 */
export function useCover(m: Media, look = true): string {
  const original = m.coverImage.extraLarge ?? m.coverImage.large ?? '';
  const wantEn = useAppState((s) => s.settings.mangaLang === 'english' && (s.settings.contentLang || 'en') === 'en') && isManga(m);
  const saver = useAppState((s) => s.settings.coverQuality) === 'fast';
  const [en, setEn] = useState<string | undefined>(() => (wantEn ? cachedEnglishCover(m.id) : undefined));
  useEffect(() => {
    if (!wantEn) return;
    let alive = true;
    const set = (u: string) => alive && setEn(u);
    const hit = cachedEnglishCover(m.id);
    if (hit !== undefined) setEn(hit);
    else if (look && !saver) englishCover(m).then(set);
    let l = listeners.get(m.id);
    if (!l) listeners.set(m.id, (l = new Set()));
    l.add(set);
    return () => {
      alive = false;
      l!.delete(set);
    };
  }, [m.id, wantEn, look, saver]);
  return wantEn && en ? en : original;
}
