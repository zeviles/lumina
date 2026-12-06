import { contextBridge, ipcRenderer } from 'electron';

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('lumina', {
  platform: process.platform,
  proxyBase: 'lumina-media://proxy/',
  dlBase: 'lumina-media://dl/',
  canOpenFolder: true,
  windowEffect: (process.argv.find((a) => a.startsWith('--lumina-effect=')) ?? '').split('=')[1] || 'none',
  saveFile: (name: string, text: string) => invoke('file:save', name, text),
  store: {
    getAll: () => invoke('store:getAll'),
    set: (key: string, value: unknown) => invoke('store:set', key, value),
  },
  anilistLogin: (clientId: string, mode?: string) => invoke('anilist:login', clientId, mode),
  anilistRedirect: 'http://127.0.0.1:47561/callback',
  anilistLogout: () => invoke('anilist:logout'),
  repos: { fetch: (urls: string[]) => invoke('repos:fetch', urls) },
  ext: {
    install: (meta: unknown) => invoke('ext:install', meta),
    uninstall: (id: string) => invoke('ext:uninstall', id),
    call: (id: string, method: string, args: unknown[], ctx: unknown) => invoke('ext:call', id, method, args, ctx),
  },
  net: { register: (headers: Record<string, string>) => invoke('net:register', headers) },
  dl: {
    start: (req: unknown) => invoke('dl:start', req),
    cancel: (id: string) => invoke('dl:cancel', id),
    remove: (id: string) => invoke('dl:remove', id),
    list: () => invoke('dl:list'),
    openFolder: () => invoke('dl:openFolder'),
    onUpdate: (cb: (task: unknown) => void) => {
      const listener = (_e: unknown, task: unknown) => cb(task);
      ipcRenderer.on('dl:update', listener);
      return () => ipcRenderer.removeListener('dl:update', listener);
    },
  },
  openExternal: (url: string) => invoke('shell:open', url),
});
