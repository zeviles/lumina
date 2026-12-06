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
      /** Android: landscape + hide system bars while the player is open. */
      playerMode?(on: boolean): void;
      store: {
        getAll(): Promise<Record<string, any>>;
        set(key: string, value: unknown): Promise<void>;
      };
      anilistLogin(clientId: string): Promise<string>;
      anilistLogout(): Promise<void>;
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
      openExternal(url: string): Promise<void>;
    };
  }
}

export {};
