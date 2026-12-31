import { contextBridge, ipcRenderer, webUtils } from 'electron';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('lumina', {
  // The window is about to close: what `fn` returns is waited for (briefly) first.
  onClosing: (fn: () => Promise<unknown>) => {
    const l = () => void Promise.resolve(fn()).catch(() => {}).then(() => ipcRenderer.send('app:closing-done'));
    ipcRenderer.on('app:closing', l);
    return () => ipcRenderer.removeListener('app:closing', l);
  },
  streamOnDiscord: () => invoke('app:stream'),
  tell: (title: string, text: string, id: number) => invoke('app:tell', title, text, id),
  onOpenTitle: (cb: (id: number) => void) => {
    const l = (_e: unknown, id: number) => cb(id);
    ipcRenderer.on('app:title', l);
    return () => ipcRenderer.off('app:title', l);
  },
  platform: process.platform,
  proxyBase: 'lumina-media://proxy/',
  dlBase: 'lumina-media://dl/',
  canOpenFolder: true,
  saveFile: (name: string, text: string) => invoke('file:save', name, text),
  onAway: (cb: (a: { away: boolean; battery: boolean }) => void) => {
    const l = (_e: unknown, a: { away: boolean; battery: boolean }) => cb(a);
    ipcRenderer.on('app:away', l);
    return () => void ipcRenderer.off('app:away', l);
  },
  keepPicture: (_how: 'save', name: string, png: Uint8Array) => invoke('picture:keep', name, png),
  store: {
    getAll: () => invoke('store:getAll'),
    set: (key: string, value: unknown) => invoke('store:set', key, value),
    // Written to disk before this returns: for the last save when the window closes or the app is hidden.
    setNow: (key: string, value: unknown) => ipcRenderer.sendSync('store:setNow', key, value),
    spot: (value: unknown) => ipcRenderer.send('store:spot', value),
  },
  anilistLogin: (clientId: string, mode?: string) => invoke('anilist:login', clientId, mode),
  anilistRedirect: 'http://127.0.0.1:47561/callback',
  anilistLogout: () => invoke('anilist:logout'),
  repos: {
    fetch: (urls: string[]) => invoke('repos:fetch', urls),
    pickFile: () => invoke('repos:pickFile'),
    pathForFile: (f: File) => webUtils.getPathForFile(f),
  },
  ext: {
    install: (meta: unknown) => invoke('ext:install', meta),
    uninstall: (id: string) => invoke('ext:uninstall', id),
    setNsfw: (flags: Record<string, boolean>) => invoke('ext:setNsfw', flags),
    addFrom: (source: string) => invoke('ext:addFrom', source),
    pickFile: () => invoke('ext:pickFile'),
    call: (id: string, method: string, args: unknown[], ctx: unknown) => invoke('ext:call', id, method, args, ctx),
  },
  storage: { usage: () => invoke('storage:usage'), clear: () => invoke('storage:clear') },
  net: { register: (headers: Record<string, string>) => invoke('net:register', headers) },
  dl: {
    start: (req: unknown) => invoke('dl:start', req),
    cancel: (id: string) => invoke('dl:cancel', id),
    remove: (id: string) => invoke('dl:remove', id),
    list: () => invoke('dl:list'),
    space: () => invoke('dl:space'),
    openFolder: () => invoke('dl:openFolder'),
    exportBook: (ids: string[], title: string) => invoke('dl:exportBook', ids, title),
    onUpdate: (cb: (task: unknown) => void) => {
      const listener = (_e: unknown, task: unknown) => cb(task);
      ipcRenderer.on('dl:update', listener);
      return () => ipcRenderer.removeListener('dl:update', listener);
    },
  },
  /** A site's Cloudflare check shown inside Lumina (desktop). */
  cf: {
    on: (cb: (ev: { type: 'show' | 'frame' | 'close'; host?: string; jpeg?: string; width?: number; height?: number }) => void) => {
      const show = (_e: unknown, d: { host: string }) => cb({ type: 'show', ...d });
      const frame = (_e: unknown, d: { jpeg: string; width: number; height: number }) => cb({ type: 'frame', ...d });
      const close = () => cb({ type: 'close' });
      ipcRenderer.on('cf:show', show);
      ipcRenderer.on('cf:frame', frame);
      ipcRenderer.on('cf:close', close);
      return () => {
        ipcRenderer.removeListener('cf:show', show);
        ipcRenderer.removeListener('cf:frame', frame);
        ipcRenderer.removeListener('cf:close', close);
      };
    },
    area: (r: { x: number; y: number; width: number; height: number } | null) => ipcRenderer.send('cf:area', r),
    onPlace: (cb: () => void) => {
      const l = () => cb();
      ipcRenderer.on('cf:place', l);
      return () => ipcRenderer.removeListener('cf:place', l);
    },
    cancel: () => ipcRenderer.send('cf:cancel'),
  },
  checks: {
    watching: (on: boolean) => ipcRenderer.send('cf:watching', on),
    allow: (host?: string) => ipcRenderer.send('cf:allow', host),
  },
  /** Lumina's own browser (electron/siteBrowser.ts). */
  browser: {
    open: (url: string, extId?: string) => invoke('browser:open', url, extId),
    close: () => invoke('browser:close'),
    clear: () => invoke('browser:clear'),
    siteOf: (id: string) => invoke('browser:siteOf', id),
    area: (r: { x: number; y: number; width: number; height: number } | null) => ipcRenderer.send('browser:area', r),
    do: (what: string) => ipcRenderer.send('browser:do', what),
    onState: (cb: (s: unknown) => void) => {
      const l = (_e: unknown, s: unknown) => cb(s);
      ipcRenderer.on('browser:state', l);
      return () => ipcRenderer.removeListener('browser:state', l);
    },
  },
  openExternal: (url: string) => invoke('shell:open', url),
  /** GET JSON from a cover API (MangaDex, Open Library), for English manga covers. */
  coverApi: (url: string) => invoke('covers:get', url),
  /** A public anime news feed (RSS), by name. */
  news: (from: 'crunchyroll' | 'mal') => invoke('news:get', from),
  /** The page of a TikTok, YouTube or Instagram video. */
  videoPage: (url: string) => invoke('video:page', url),
  /** Its comments, transcript (text) or pictures (base64). */
  videoGet: (url: string, o?: { json?: string; bytes?: boolean }) => invoke('video:get', url, o),
  /** YouTube's own player, out of sight: pictures of a shared video (lib/playerScript.ts). */
  player: {
    open: (id: string, most: number) => invoke('player:open', id, most),
    take: () => invoke('player:take'),
    close: () => invoke('player:close'),
  },
  update: {
    ...(ipcRenderer.sendSync('update:info') as { target: string; canInstall: boolean; lastLog?: string }),
    fetchJson: (url: string) => invoke('update:fetchJson', url),
    download: (url: string, sha256?: string) => invoke('update:download', url, sha256),
    install: (file: string) => invoke('update:install', file),
    onProgress: (cb: (p: { received: number; total: number }) => void) => {
      const listener = (_e: unknown, p: { received: number; total: number }) => cb(p);
      ipcRenderer.on('update:progress', listener);
      return () => ipcRenderer.removeListener('update:progress', listener);
    },
  },
});
