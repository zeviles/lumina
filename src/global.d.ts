import type { DownloadRequest, DownloadTask, ExtMeta, RepoResult } from './types';

declare global {
  const __APP_VERSION__: string;
  const __UPDATE_FEED__: string;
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
      /** Android: keep system bars hidden (reader). */
      immersive?(on: boolean): void;
      /** Android: this window's screen brightness (0 – 1) for the player's swipe; set below 0 to give it back. */
      screenBrightness?: { get(): Promise<number>; set(value: number): void };
      store: {
        getAll(): Promise<Record<string, any>>;
        set(key: string, value: unknown): Promise<void>;
        /** Desktop: writes to disk before returning (last saves when closing). */
        setNow?(key: string, value: unknown): unknown;
        /** Desktop: the place you're at, in a small file of its own (see lib/spot.ts). */
        spot?(value: unknown): void;
      };
      /** mode 'browser' (default): system browser + loopback redirect. 'window': in-app window (pin redirect). */
      anilistLogin(clientId: string, mode?: 'browser' | 'window'): Promise<string>;
      anilistLogout(): Promise<void>;
      /** Redirect URL to register on the AniList client for browser login. */
      anilistRedirect: string;
      repos: {
        fetch(urls: string[]): Promise<RepoResult[]>;
        /** Desktop: file picker for a repository file (.pb, .json, backup). Resolves to its path, or ''. */
        pickFile?(): Promise<string>;
        /** Desktop: the local path of a dropped file. */
        pathForFile?(f: File): string;
      };
      ext: {
        install(meta: ExtMeta): Promise<Record<string, ExtMeta>>;
        uninstall(id: string): Promise<Record<string, ExtMeta>>;
        /** Corrects installed extensions' 18+ marks (from their repository). */
        setNsfw(flags: Record<string, boolean>): Promise<Record<string, ExtMeta>>;
        /** Installs one extension from a link or local path: an Aniyomi .apk or a Lumina .js. */
        addFrom(source: string): Promise<{ installed: Record<string, ExtMeta>; meta: ExtMeta }>;
        /** Opens a file picker for an extension file. Resolves to its path, or '' if cancelled. */
        pickFile(): Promise<string>;
        call(id: string, method: string, args: unknown[], ctx: unknown): Promise<any>;
      };
      net: { register(headers: Record<string, string>): Promise<string> };
      /** Pictures and pages kept so they show at once (bytes), and throwing them away. */
      storage?: { usage(): Promise<{ covers: number; web: number }>; clear(): Promise<void>; /** Android: MB for covers (the desktop reads the setting itself). */ limit?(mb: number): void };
      /** Android: covers come from a port of their own, so they never wait behind manga pages. */
      coverBases?: string[];
      /** Android: the volume keys turn pages while `cb` is set (1 = volume down). */
      volumeKeys?(cb: ((dir: 1 | -1) => void) | null): void;
      dl: {
        start(req: DownloadRequest): Promise<DownloadTask>;
        cancel(id: string): Promise<void>;
        remove(id: string): Promise<void>;
        list(): Promise<DownloadTask[]>;
        /** Room on the drive downloads go to, in bytes. */
        space(): Promise<{ free: number; total: number }>;
        openFolder(): Promise<void>;
        /** Desktop: saves every finished chapter of a title as one .cbz book. Returns where, or '' if canceled. */
        exportBook?(ids: string[], title: string): Promise<string>;
        onUpdate(cb: (task: DownloadTask) => void): () => void;
      };
      /** Saves a text file chosen by the user (desktop) or into Downloads (Android). Returns where, or '' if canceled. */
      saveFile(name: string, text: string): Promise<string>;
      /** Desktop: the window can't be seen (tray, minimised, screen locked), and whether the computer runs on battery. */
      onAway?(cb: (a: { away: boolean; battery: boolean }) => void): () => void;
      /** A PNG: saved (gives the place, '' = called off) or handed to another app (Android). */
      keepPicture?(how: 'save' | 'share', name: string, png: Uint8Array): Promise<string>;
      /** Android: titles to check for new episodes/chapters in the background, while the app is closed. */
      watchList?(list: { key: string; id: string; lang?: string; itemId: string; kind: string; title: string; count: number; latest: number }[], enabled: boolean, ask: boolean): Promise<void>;
      /** Android: what device sync should send and fetch by itself while the app is closed (all sealed already). */
      syncJob?(job: { on: boolean; relays: string[]; fetch: string[]; send: { topic: string; text: string }[]; now: boolean }): Promise<void>;
      /** Android: what it fetched since, once. */
      syncTake?(): Promise<{ topic: string; text: string }[]>;
      /** Android: whether Lumina may work in the background whatever the battery saver thinks; `ask` shows Android's question. */
      syncPower?(ask: boolean): Promise<boolean>;
      /** Desktop: puts the window back on screen, so Discord can list it, and opens Discord. False: it isn't installed. */
      streamOnDiscord?(): Promise<boolean>;
      /** Desktop: the window is closing; what `fn` returns is waited for, briefly. */
      onClosing?(fn: () => Promise<unknown>): () => void;
      /** Android: a page a tapped notification asked to open ('updates'), once. */
      takeOpen?(): Promise<string>;
      /** Android: reminders to look after while the app is closed. False: notifications are off for Lumina. */
      setReminders?(list: { id: number; title: string; what: string; due: number; ep: number; manga: boolean }[], ask: boolean): Promise<boolean>;
      /** Android: which of them it has told you since, once. */
      takeReminded?(): Promise<string[]>;
      /** Desktop: a message outside the window (it's in the tray, minimised or behind something). A click opens that title. */
      tell?(title: string, text: string, id: number): Promise<void>;
      onOpenTitle?(cb: (id: number) => void): () => void;
      /** Android: what another app shared to Lumina, once. */
      takeShare?(): Promise<{ text?: string; image?: string; video?: string; error?: boolean }>;
      /** Android: something was shared while Lumina is open. Returns how to stop listening. */
      onShare?(cb: () => void): () => void;
      /** Android: send a stream to another app (a cast app or another player), with its headers. */
      castVideo?(url: string, headers: Record<string, string> | undefined, title: string, hls: boolean): Promise<void>;
      /** Whether a site's check may be shown: while a video or chapter is open (watching), or for a minute after Retry (allow). */
      checks?: { watching(on: boolean): void; allow(host?: string): void };
      /** Desktop: a site's Cloudflare check, shown inside Lumina when it wants a click. */
      cf?: {
        on(cb: (ev: { type: 'show' | 'frame' | 'close'; host?: string; jpeg?: string; width?: number; height?: number }) => void): () => void;
        /** Where the check panel is (window CSS pixels); null to take the check away. */
        area(r: { x: number; y: number; width: number; height: number } | null): void;
        onPlace(cb: () => void): () => void;
        cancel(): void;
      };
      /** Lumina's own browser: a source's site, or any address, inside the app. */
      browser?: {
        /** Android: the browser is a screen of its own, and open() resolves once it's closed. */
        ownScreen?: boolean;
        open(url: string, extId?: string): Promise<void>;
        close?(): Promise<void>;
        /** Forgets every site's cookies and data (logins and checks included). */
        clear(): Promise<void>;
        /** The address of an extension's own site, or ''. */
        siteOf(id: string): Promise<string>;
        /** Desktop: where the page goes (window CSS pixels); null hides it. */
        area?(r: { x: number; y: number; width: number; height: number } | null): void;
        do?(what: 'back' | 'forward' | 'reload' | 'stop'): void;
        onState?(
          cb: (s: { url: string; title: string; loading: boolean; back: boolean; forward: boolean; error: string; blocked?: string; notice?: string; focusAddress?: boolean }) => void,
        ): () => void;
      };
      /** Android: the Lumina with the old app ID (1.0.5 and older), which can't be updated. */
      oldApp?: {
        /** Its version, or '' when it isn't installed. */
        version(): Promise<string>;
        open(): Promise<void>;
        /** Shows Android's own uninstall question. */
        uninstall(): Promise<void>;
      };
      openExternal(url: string): Promise<void>;
      /** GET JSON from MangaDex or Open Library through the main process (for English manga covers). */
      coverApi?(url: string): Promise<any>;
      /** A public anime news feed (RSS), by name. */
      news?(from: 'crunchyroll' | 'mal'): Promise<string>;
      /** The page of a TikTok, YouTube or Instagram video. */
      videoPage(url: string): Promise<string>;
      /** Its comments, transcript (text) or pictures (base64). */
      videoGet(url: string, o?: { json?: string; bytes?: boolean }): Promise<string>;
      /** YouTube's own player, out of sight: pictures of a shared video (lib/playerScript.ts). `take` gives JSON, null when it is gone. */
      player?: { open(id: string, most: number): Promise<void>; take(): Promise<string | null>; close(): Promise<void> };
      update: {
        /** Which build to look for: 'windows' (installer), 'windows-portable', 'android', 'mac' or 'linux'. */
        target: string;
        /** False where Lumina can't replace itself (macOS, Linux): the release page opens instead. */
        canInstall: boolean;
        /** The last update installer's log (Windows). */
        lastLog?: string;
        fetchJson(url: string): Promise<any>;
        /** Downloads the update and checks its sha256. Resolves to the local file. */
        download(url: string, sha256?: string): Promise<string>;
        onProgress(cb: (p: { received: number; total: number }) => void): () => void;
        /** Starts the installer. Desktop quits and reopens; Android shows the system's install prompt. */
        install(file: string): Promise<void>;
      };
    };
  }
}

export {};
