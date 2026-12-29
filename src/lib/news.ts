// Anime news from the public feeds of Crunchyroll News and MyAnimeList: headline, picture and first lines. The story
// itself opens on their site.
export type NewsFrom = 'crunchyroll' | 'mal';
export const NEWS_NAME: Record<NewsFrom, string> = { crunchyroll: 'Crunchyroll News', mal: 'MyAnimeList' };
export interface NewsItem {
  from: NewsFrom;
  title: string;
  url: string;
  image?: string;
  text: string;
  at: number;
}

const KEY = 'lumina.news.v2';
const FRESH = 20 * 60_000;

const plain = (html: string) => (new DOMParser().parseFromString(html, 'text/html').body.textContent ?? '').replace(/\s+/g, ' ').trim();
/** Crunchyroll's pictures are 1 MB each as they come; their picture server also gives a small one. */
const small = (u?: string) => (u && /^https:\/\/a\.storyblok\.com\/f\/[^?]+\.(png|jpe?g|webp)$/i.test(u) ? `${u}/m/720x0` : u);
const https = (u?: string | null) => (u && /^https:\/\//i.test(u.trim()) ? u.trim() : undefined);

export function parseNews(xml: string, from: NewsFrom): NewsItem[] {
  const doc = new DOMParser().parseFromString(xml, 'text/xml');
  if (doc.querySelector('parsererror')) throw new Error('The news feed could not be read.');
  return [...doc.querySelectorAll('item')].flatMap((it) => {
    const of = (name: string) => [...it.children].find((c) => c.localName === name);
    const url = https(of('link')?.textContent);
    const title = plain(of('title')?.textContent ?? '');
    if (!url || !title) return [];
    const thumb = of('thumbnail');
    const at = Date.parse(of('pubDate')?.textContent ?? '');
    return [{ from, title, url, image: small(https(thumb?.getAttribute('url') ?? thumb?.textContent)), text: plain(of('description')?.textContent ?? '').slice(0, 260), at: Number.isFinite(at) ? at : 0 }];
  });
}

interface Kept {
  at: number;
  items: NewsItem[];
}
export function peekNews(): Kept | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    return null;
  }
}

/** Newest first. One feed that doesn't answer leaves the other one, and its own stories from last time. */
export async function fetchNews(fresh = false): Promise<NewsItem[]> {
  const old = peekNews();
  if (!fresh && old && Date.now() - old.at < FRESH) return old.items;
  const ask = window.lumina.news;
  if (!ask) throw new Error("News isn't available here.");
  const from = ['crunchyroll', 'mal'] as const;
  const got = await Promise.allSettled(from.map(async (f) => parseNews(await ask(f), f)));
  if (got.every((g) => g.status === 'rejected')) {
    if (old) return old.items;
    throw new Error("Couldn't load the news. Check your connection and try again.");
  }
  const items = got.flatMap((g, i) => (g.status === 'fulfilled' ? g.value : (old?.items ?? []).filter((x) => x.from === from[i]))).sort((a, b) => b.at - a.at).slice(0, 120);
  try {
    localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), items }));
  } catch {
    /* only a cache */
  }
  return items;
}
