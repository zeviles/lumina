import type { DownloadRequest, DownloadTask, ExtMeta, RepoResult } from './types';

declare global {
  interface Window {
    lumina: {
      platform: string;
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
