// Official English volume covers for manga: MangaDex first (only the entry whose AniList link matches),
// then Open Library for licensed series MangaDex has no English covers for ("<Title>, Vol. 1" from an English publisher).
// Results (including "no English cover") are cached in localStorage; requests are queued to stay under MangaDex's rate limit.
import { useEffect, useState } from 'react';
import { isManga, type Media } from './anilist';
import { useAppState } from '../state';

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

async function lookup(m: Media): Promise<string> {
  const titles = [m.title.english, m.title.romaji, ...(m.synonyms ?? []).slice(0, 1)].filter((t): t is string => !!t);
  await slot();
  try {
    let mdId: string | undefined;
    for (const t of titles) {
      const d = await getJson(`${API}/manga?limit=10&contentRating[]=safe&contentRating[]=suggestive&contentRating[]=erotica&title=${encodeURIComponent(t)}`);
      mdId = d.data?.find((x: any) => String(x.attributes?.links?.al ?? '') === String(m.id))?.id;
      if (mdId) break;
    }
    if (mdId) {
      const c = await getJson(`${API}/cover?limit=1&manga[]=${mdId}&locales[]=en&order[volume]=asc`);
      const file = c.data?.[0]?.attributes?.fileName;
      if (file) return `https://uploads.mangadex.org/covers/${mdId}/${file}.512.jpg`;
    }
    return await openLibrary(titles.slice(0, 2));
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

/** The cover to show for a title: the English edition's cover for manga when the language switch is on English. */
export function useCover(m: Media, size: 'extraLarge' | 'large' = 'extraLarge'): string {
  const original = (size === 'extraLarge' ? m.coverImage.extraLarge ?? m.coverImage.large : m.coverImage.large ?? m.coverImage.extraLarge) ?? '';
  const wantEn = useAppState((s) => s.settings.mangaLang) === 'english' && isManga(m);
  const [en, setEn] = useState<string | undefined>(() => (wantEn ? cachedEnglishCover(m.id) : undefined));
  useEffect(() => {
    if (!wantEn) return;
    let alive = true;
    const set = (u: string) => alive && setEn(u);
    const hit = cachedEnglishCover(m.id);
    if (hit !== undefined) setEn(hit);
    else englishCover(m).then(set);
    let l = listeners.get(m.id);
    if (!l) listeners.set(m.id, (l = new Set()));
    l.add(set);
    return () => {
      alive = false;
      l!.delete(set);
    };
  }, [m.id, wantEn]);
  return wantEn && en ? en : original;
}
