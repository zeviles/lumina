// Manga volumes: which chapters each volume holds, and its cover in English or the original language.
// The source's own volume numbers are used when it has them; otherwise MangaDex's volume list (matched by the
// AniList link) fills them in. Everything is cached on the device for a week, so the Volumes view opens at once.
import { myLang } from './lang';
import { useEffect, useState } from 'react';
import type { Media } from './anilist';
import { mangadexId, queuedJson } from './mangaCovers';
import type { ExtChapter } from '../types';

const API = 'https://api.mangadex.org';
const KEY = 'lumina.volumes.v1';
const TTL = 7 * 24 * 3600_000;
const MISS_TTL = 2 * 24 * 3600_000;

export interface VolumeData {
  /** Chapter number (as text, "12.5") → volume ("3"). */
  chapters: Record<string, string>;
  /** Volume → locale ("en", "ja", …) → cover file name. */
  covers: Record<string, Record<string, string>>;
  mdId: string;
}
type Stored = { t: number; d: VolumeData | null };
let store: Record<string, Stored> = {};
try {
  store = JSON.parse(localStorage.getItem(KEY) || '{}');
} catch {
  store = {};
}
const save = () => {
  for (const k of Object.keys(store)) if (Date.now() - store[k].t > TTL) delete store[k];
  try {
    localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    /* only a cache */
  }
};

async function load(m: Media): Promise<VolumeData | null> {
  const mdId = await mangadexId(m);
  if (!mdId) return null;
  const [agg, covers] = await Promise.all([
    // Not answered: thrown, or "no volumes" would be remembered for a week.
    queuedJson(`${API}/manga/${mdId}/aggregate`),
    (async () => {
      const out: any[] = [];
      for (let offset = 0; offset < 500; offset += 100) {
        const d = await queuedJson(`${API}/cover?limit=100&offset=${offset}&manga[]=${mdId}&order[volume]=asc`);
        out.push(...(d.data ?? []));
        if (out.length >= (d.total ?? 0) || !(d.data ?? []).length) break;
      }
      return out;
    })().catch(() => [] as any[]),
  ]);
  const chapters: Record<string, string> = {};
  for (const v of Object.values<any>(agg?.volumes ?? {})) {
    const vol = String(v.volume ?? '');
    if (!vol || vol === 'none') continue;
    for (const c of Object.values<any>(v.chapters ?? {})) if (c.chapter) chapters[String(Number(c.chapter))] = vol;
  }
  const byVol: VolumeData['covers'] = {};
  for (const c of covers) {
    const vol = String(c.attributes?.volume ?? '');
    const file = c.attributes?.fileName;
    if (!vol || !file) continue;
    (byVol[String(Number(vol)) || vol] ??= {})[c.attributes?.locale || 'ja'] ??= file;
  }
  return { chapters, covers: byVol, mdId };
}

const inflight = new Map<number, Promise<VolumeData | null>>();
export function volumeData(m: Media): Promise<VolumeData | null> {
  const hit = store[m.id];
  if (hit && Date.now() - hit.t < (hit.d ? TTL : MISS_TTL)) return Promise.resolve(hit.d);
  let p = inflight.get(m.id);
  if (!p) {
    p = load(m)
      .then((d) => {
        store[m.id] = { t: Date.now(), d };
        save();
        return d;
      })
      .finally(() => inflight.delete(m.id));
    inflight.set(m.id, p);
  }
  return p;
}
/** Volume data for the chapter list: what's cached shows at once, the rest arrives when looked up. */
export function useVolumeData(m: Media | undefined, wanted: boolean): VolumeData | null {
  const [d, setD] = useState<VolumeData | null>(() => (m ? store[m.id]?.d ?? null : null));
  useEffect(() => {
    if (!m || !wanted) return;
    let alive = true;
    volumeData(m).then((x) => alive && setD(x), () => {});
    return () => {
      alive = false;
    };
  }, [m?.id, wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  return d;
}

/** Which volume a chapter is in: the source's own number, else MangaDex's, else none (not in a volume yet). */
export function volumeOf(ch: ExtChapter, d: VolumeData | null): string | null {
  if (ch.volume) return String(ch.volume);
  return d?.chapters[String(Number(ch.number))] ?? null;
}

/**
 * A volume's cover, small enough to load fast: English edition for "English", the original edition for
 * "Original" (Japanese, Korean or Chinese by where it's from); the other one, then any, when one is missing.
 */
export function volumeCover(d: VolumeData | null, vol: string, lang: 'english' | 'original', country?: string | null): string | null {
  const set = d?.covers[String(Number(vol)) || vol];
  if (!d || !set) return null;
  const own = country === 'KR' ? 'ko' : country === 'CN' || country === 'TW' ? 'zh' : 'ja';
  const order = lang === 'english' ? [myLang(), 'en', own] : [own, 'en'];
  const file = order.map((l) => set[l]).find(Boolean) ?? Object.values(set)[0];
  return file ? `https://uploads.mangadex.org/covers/${d.mdId}/${file}.256.jpg` : null;
}
