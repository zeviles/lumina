import type { DownloadRequest, DownloadTask, ExtMeta, RepoResult } from './types';

declare global {
  interface Window {
    lumina: {
      platform: string;
      /** Base URL of the stream proxy (adds headers, fixes CORS). */
      proxyBase: string;
      /** Base URL that serves downloaded files. */
      dlBase: string;
      canOpenFolder: boolean;
      /** Desktop: native window material in use ('none' | 'acrylic' | 'mica'). */
      windowEffect?: string;
      /** Android: landscape + hide system bars while the player is open. */
      playerMode?(on: boolean): void;
      /** Android: keep system bars hidden (reader). */
      immersive?(on: boolean): void;
      store: {
        getAll(): Promise<Record<string, any>>;
        set(key: string, value: unknown): Promise<void>;
      };
      /** mode 'browser' (default): system browser + loopback redirect. 'window': in-app window (pin redirect). */
      anilistLogin(clientId: string, mode?: 'browser' | 'window'): Promise<string>;
      anilistLogout(): Promise<void>;
      /** Redirect URL to register on the AniList client for browser login. */
      anilistRedirect: string;
      repos: { fetch(urls: string[]): Promise<RepoResult[]> };
      ext: {
        install(meta: ExtMeta): Promise<Record<string, ExtMeta>>;
        uninstall(id: string): Promise<Record<string, ExtMeta>>;
        call(id: string, method: string, args: unknown[], ctx: unknown): Promise<any>;
      };
      net: { register(headers: Record<string, string>): Promise<string> };
      dl: {
        start(req: DownloadRequest): Promise<DownloadTask>;
        cancel(id: string): Promise<void>;
        remove(id: string): Promise<void>;
        list(): Promise<DownloadTask[]>;
        openFolder(): Promise<void>;
        onUpdate(cb: (task: DownloadTask) => void): () => void;
      };
      /** Saves a text file chosen by the user (desktop) or into Downloads (Android). Returns where, or '' if canceled. */
      saveFile(name: string, text: string): Promise<string>;
      openExternal(url: string): Promise<void>;
    };
  }
}

export {};
