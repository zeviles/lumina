// Development only (npm run dev, then open /?mock or /?mock=android): a fake window.lumina so the UI can be
// checked in a plain browser at phone, tablet and desktop sizes. Never part of a release build.
import type { DownloadTask, ExtMeta } from '../types';

const KEY = 'lumina.mock.store';
const load = (): Record<string, unknown> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return {};
  }
};
const exts: ExtMeta[] = [
  { id: 'demo.anime', name: 'Demo Anime', version: '1.0.0', lang: 'en', type: 'anime', nsfw: false, script: '', repo: 'mock', repoName: 'Mock repo' },
  { id: 'demo.manga', name: 'Demo Manga', version: '1.0.0', lang: 'en', type: 'manga', nsfw: false, script: '', repo: 'mock', repoName: 'Mock repo' },
  { id: 'demo.adult', name: 'Demo 18+', version: '1.0.0', lang: 'en', type: 'manga', nsfw: true, script: '', repo: 'mock', repoName: 'Mock repo' },
];
const cover = (i: number) => `https://picsum.photos/seed/lumina${i}/300/450`;
const items = (id: string, page: number) =>
  Array.from({ length: 24 }, (_, i) => ({ id: `${id}-${page}-${i}`, title: `${id.split('.')[1]} title ${page * 24 + i}`, cover: cover(i + page * 24), nsfw: id === 'demo.manga' && i % 6 === 0 }));

export function installWebMock() {
  const store = load();
  if (!store.installed) store.installed = Object.fromEntries(exts.map((e) => [e.id, { ...e, installedAt: 1 }]));
  if (!store.repos) store.repos = ['mock'];
  const save = () => localStorage.setItem(KEY, JSON.stringify(store));
  const base = { subtitles: [], createdAt: 1 };
  const tasks: DownloadTask[] = [
    { ...base, id: 't1', mediaId: -5, mediaType: 'manga', title: 'Demo manga', episode: 3, kind: 'images', status: 'error', progress: 0.4, bytes: 1_200_000, error: 'HTTP 503', source: { extId: 'demo.manga', unitId: 'c3' } },
    { ...base, id: 't2', mediaId: -5, mediaType: 'manga', title: 'Demo manga', episode: 2, kind: 'images', status: 'done', progress: 1, bytes: 3_400_000 },
    ...Array.from({ length: 8 }, (_, i): DownloadTask => ({
      ...base, id: `a${i}`, mediaId: -7, title: 'Demo anime with a fairly long title', episode: i + 1, episodeTitle: `The part ${i + 1} title`, cover: cover(3), audio: 'sub', quality: '1080p',
      kind: 'hls', status: i === 6 ? 'downloading' : i === 7 ? 'queued' : 'done', progress: i === 6 ? 0.35 : i === 7 ? 0 : 1, bytes: i === 7 ? 0 : 310_000_000 + i * 9_000_000, createdAt: 10 + i, source: { extId: 'demo.anime', unitId: `e${i + 1}` },
    })),
    ...Array.from({ length: 14 }, (_, i): DownloadTask => ({
      ...base, id: `m${i}`, mediaId: -8, mediaType: 'manga', title: 'Another manga', episode: i + 1, cover: cover(9), kind: 'images', status: 'done', progress: 1, bytes: 21_000_000 + i * 400_000, pages: Array.from({ length: 24 }, (_, p) => `p${p}.jpg`), createdAt: 5 + i,
    })),
  ];
  const ups = new Set<(t: DownloadTask) => void>();
  const platform = new URLSearchParams(location.search).get('mock') === 'android' ? 'android' : 'win32';
  if (platform === 'android') document.documentElement.classList.add('touch-device');
  const delay = <T,>(v: T, ms = 400) => new Promise<T>((r) => setTimeout(() => r(v), ms));
  (window as any).lumina = {
    platform,
    proxyBase: '/proxy/',
    // MangaDex refuses browser origins: the dev server forwards these (vite.config.ts, /mdx).
    coverApi: async (url: string) => (await fetch(url.replace('https://api.mangadex.org', '/mdx'))).json(),
    dlBase: '/dl/',
    canOpenFolder: false,
    windowEffect: 'none',
    store: { getAll: async () => store, set: async (k: string, v: unknown) => ((store[k] = v), save()) },
    anilistRedirect: 'http://127.0.0.1:47561/callback',
    anilistLogin: async () => {
      throw new Error('Not in the mock');
    },
    anilistLogout: async () => {},
    saveFile: async () => '',
    repos: { fetch: async () => [{ url: 'mock', name: 'Mock repo', extensions: exts }] },
    ext: {
      install: async (m: ExtMeta) => ((store.installed = { ...(store.installed as object), [m.id]: { ...m, installedAt: Date.now() } }), save(), store.installed),
      setNsfw: async (flags: Record<string, boolean>) => {
        const inst = store.installed as Record<string, ExtMeta>;
        for (const [id, nsfw] of Object.entries(flags)) if (inst[id]) inst[id] = { ...inst[id], nsfw };
        save();
        return inst;
      },
      uninstall: async (id: string) => {
        const n: any = { ...(store.installed as object) };
        delete n[id];
        store.installed = n;
        save();
        return n;
      },
      addFrom: async () => {
        throw new Error('Not in the mock');
      },
      pickFile: async () => '',
      call: async (id: string, method: string, args: any[]) => {
        if (method === '__methods') return ['getPopular', 'getLatest', 'search', 'getDetails', 'getChapters', 'getEpisodes'];
        if (method === 'getFilters' || method === '__settings') return [];
        if (method === 'getPopular' || method === 'getLatest') return delay({ items: items(id, args[0] ?? 1), hasNextPage: (args[0] ?? 1) < 3 }, 700);
        if (method === 'search') return delay({ items: items(id, 1).slice(0, 8), hasNextPage: false });
        if (method === 'getDetails') return delay({ id: args[0], title: `Title ${args[0]}`, description: 'A demo title.', genres: ['Action'] });
        if (method === 'getChapters') return delay(Array.from({ length: 232 }, (_, i) => ({ id: `c${i + 1}`, number: i + 1, date: Date.UTC(2018, 11, 3) + i * 7 * 86400_000, group: i > 182 ? undefined : 'Official' })));
        if (method === 'getEpisodes') return delay(Array.from({ length: 12 }, (_, i) => ({ id: `e${i + 1}`, number: i + 1 })));
        // The page says which one it is: going back and forth can be checked.
        if (method === 'getPages')
          return delay(
            Array.from({ length: 10 }, (_, i) => ({
              url: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="1200"><rect width="800" height="1200" fill="hsl(${i * 36} 30% 85%)"/><text x="400" y="600" font-size="90" text-anchor="middle">${args[0]} page ${i + 1}</text></svg>`)}`,
            })),
          );
        if (method === 'getStreams') return delay([{ url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8', type: 'hls', quality: '720p' }]);
        return null;
      },
    },
    net: { register: async () => 'k' },
    dl: {
      start: async (req: any) => {
        let t = tasks.find((x) => x.id === req.retryId);
        if (!t) tasks.unshift((t = { ...req, stream: undefined, id: crypto.randomUUID(), kind: req.pages ? 'images' : 'hls', progress: 0.2, bytes: 60e6, subtitles: [], createdAt: Date.now() } as DownloadTask));
        t.status = 'downloading';
        ups.forEach((f) => f({ ...t }));
        setTimeout(() => ((t!.status = 'done'), (t!.progress = 1), ups.forEach((f) => f({ ...t }))), 1500);
        return { ...t };
      },
      cancel: async (id: string) => {
        const t = tasks.find((x) => x.id === id);
        if (!t) return;
        t.status = 'canceled';
        ups.forEach((f) => f({ ...t }));
      },
      remove: async (id: string) => void tasks.splice(tasks.findIndex((x) => x.id === id), 1),
      list: async () => tasks.map((t) => ({ ...t })),
      space: async () => ({ free: 38.4e9, total: 256e9 }),
      openFolder: async () => {},
      onUpdate: (cb: (t: DownloadTask) => void) => (ups.add(cb), () => ups.delete(cb)),
    },
    storage: { usage: async () => ({ covers: 42e6, web: 61e6 }), clear: async () => {}, limit: () => {} },
    ...(platform === 'android' ? { volumeKeys: () => {} } : {}),
    openExternal: async (u: string) => void window.open(u),
    // ?oldapp shows the "move from your old Lumina" steps.
    oldApp: { version: async () => (location.search.includes('oldapp') ? '1.0.2' : ''), open: async () => {}, uninstall: async () => {} },
    update: { target: 'none', canInstall: false, fetchJson: async () => ({}), download: async () => '', install: async () => {}, onProgress: () => () => {} },
  };
}
