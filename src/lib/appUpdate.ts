// Checks for new Lumina versions and installs them after the user agrees.
//
// The update source ("feed") is either
//   • a GitHub repository ("owner/repo" or its github.com link): the latest release is used, and its
//     assets are matched by name (…setup.exe, …portable.exe, …apk); or
//   • a link to a latest.json file:
//     { "version": "0.3.0", "notes": "…", "page": "https://…",
//       "platforms": { "windows": { "url": "Lumina-0.3.0-setup.exe", "sha256": "…" },
//                      "windows-portable": { … }, "android": { … } } }
//     Relative URLs are resolved against the latest.json link.
import { useSyncExternalStore } from 'react';
import { getState, setState } from '../state';
import { toast } from './toast';

import { logNote } from './diagnostics';
import { isReachError } from './netFallback';
export const APP_VERSION = __APP_VERSION__;

export interface AppUpdate {
  version: string;
  notes: string;
  /** Release page, opened where the app can't install itself. */
  page?: string;
  url?: string;
  sha256?: string;
  size?: number;
}

/** -1 if a < b, 0 if equal, 1 if a > b. Accepts "v1.2.3", "1.2", "1.2.3-beta" (pre-releases sort before the release). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [main, pre] = v.trim().replace(/^v/i, '').split('-', 2);
    return { nums: main.split('.').map((x) => parseInt(x, 10) || 0), pre: pre ?? '' };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** "owner/repo" for GitHub feeds, otherwise null. */
export function githubRepo(feed: string): string | null {
  const f = feed.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  const m = f.match(/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)/i) ?? f.match(/^([\w.-]+)\/([\w.-]+)$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

const ASSET_PATTERNS: Record<string, RegExp> = {
  windows: /setup.*\.exe$/i,
  'windows-portable': /portable.*\.exe$/i,
  android: /\.apk$/i,
  mac: /\.dmg$/i,
  linux: /\.AppImage$/i,
};

/** Reads the feed. Returns the newest release for this device (whether or not it's newer than this version). */
export async function fetchLatest(feed: string, target = window.lumina.update.target): Promise<AppUpdate> {
  const repo = githubRepo(feed);
  if (repo) {
    // GitHub's API allows 60 requests an hour per network (shared by everyone behind the same router or phone
    // carrier): when it says no, or doesn't answer, read the release's latest.json straight from the download
    // link instead, which has no such limit.
    let rel: any = null;
    try {
      rel = await window.lumina.update.fetchJson(`https://api.github.com/repos/${repo}/releases/latest`);
    } catch {
      rel = null;
    }
    if (!rel?.tag_name) {
      if (rel?.message === 'Not Found') throw new Error(`No published release found in ${repo}.`);
      return fetchFromDownloads(repo, target);
    }
    const assets: any[] = rel.assets ?? [];
    const version = String(rel.tag_name).replace(/^v/i, '');
    // GitHub's own list first: the file for this device, with the checksum GitHub computed when it was
    // uploaded. Nothing hand-made can be missing or out of date there.
    const pat = ASSET_PATTERNS[target];
    const asset = pat ? assets.find((a) => pat.test(a.name) && a.state !== 'starter') : undefined;
    const digest = typeof asset?.digest === 'string' && asset.digest.startsWith('sha256:') ? asset.digest.slice(7).toLowerCase() : undefined;
    if (asset && digest) {
      return { version, notes: String(rel.body ?? '').trim(), page: rel.html_url, url: asset.browser_download_url, sha256: digest, size: asset.size };
    }
    // Backup: the latest.json attached to the release (older releases, or no checksum from GitHub).
    const manifest = assets.find((a) => a.name === 'latest.json');
    if (manifest) {
      try {
        const m = await fetchManifest(manifest.browser_download_url, target, rel.html_url);
        if (m.url) return m;
      } catch {
        /* use what GitHub listed */
      }
    }
    return {
      version,
      notes: String(rel.body ?? '').trim(),
      page: rel.html_url,
      url: asset?.browser_download_url,
      sha256: digest,
      size: asset?.size,
    };
  }
  return fetchManifest(feed.trim(), target);
}

/** The latest release's latest.json through github.com/…/releases/latest/download (no API, no rate limit). */
async function fetchFromDownloads(repo: string, target: string): Promise<AppUpdate> {
  const m = await fetchManifest(`https://github.com/${repo}/releases/latest/download/latest.json`, target, `https://github.com/${repo}/releases/latest`);
  // Pin the files to this version's release: "latest" could move on to a newer one mid-download.
  const pin = (u?: string) => u?.replace(`/releases/latest/download/`, `/releases/download/v${m.version}/`);
  return { ...m, url: pin(m.url), page: `https://github.com/${repo}/releases/tag/v${m.version}` };
}

async function fetchManifest(url: string, target: string, page?: string): Promise<AppUpdate> {
  const m = await window.lumina.update.fetchJson(url);
  if (!m?.version) throw new Error('The update file has no "version".');
  const p = m.platforms?.[target];
  const abs = (u?: string) => (u ? new URL(u, url).toString() : undefined);
  return {
    version: String(m.version).replace(/^v/i, ''),
    notes: String(m.notes ?? '').trim(),
    page: abs(m.page) ?? page,
    url: abs(p?.url),
    sha256: p?.sha256 ? String(p.sha256).toLowerCase() : undefined,
    size: p?.size,
  };
}

// ───────────── Prompt state (shared by the popup and Settings) ─────────────
export type UpdatePhase = 'idle' | 'available' | 'downloading' | 'installing' | 'error';
interface UpdateState {
  phase: UpdatePhase;
  update?: AppUpdate;
  received?: number;
  total?: number;
  error?: string;
  /** Popup visible. */
  open: boolean;
}
let state: UpdateState = { phase: 'idle', open: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<UpdateState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
export const useAppUpdate = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );

/**
 * Looks for a newer version. With manual=false (background check) a skipped version stays quiet.
 * Returns the update if one is newer than this version, else null. Throws on network/feed errors.
 */
export async function checkForAppUpdate(manual = false): Promise<AppUpdate | null> {
  const feed = getState().settings.updateFeed;
  if (!feed?.trim()) {
    if (manual) throw new Error('No update source is set.');
    return null;
  }
  if (state.phase === 'downloading' || state.phase === 'installing') return state.update ?? null;
  const latest = await fetchLatest(feed);
  if (compareVersions(latest.version, APP_VERSION) <= 0) return null;
  if (!manual && getState().skippedAppVersion === latest.version) return null;
  // An update to this version was started last time and didn't install: say so, instead of offering it as new.
  if (failedUpdate && failedUpdate === latest.version) {
    failedUpdate = '';
    set({ phase: 'error', update: latest, open: true, error: FAILED_MSG + failReason() });
    return latest;
  }
  // "Later" keeps it in Settings without the popup coming back at every hourly check: once more after 6 hours.
  const quiet = !manual && !state.open && state.phase === 'available' && state.update?.version === latest.version && Date.now() - laterAt < 6 * 3600_000;
  set({ phase: 'available', update: latest, open: !quiet, error: undefined });
  return latest;
}
let laterAt = 0;

/** Later: close the popup but keep the update on offer in Settings (asked again at the next check). Skip: forget this version. */
export function dismissUpdate(skip: boolean) {
  if (skip && state.update) {
    setState('skippedAppVersion', state.update.version);
    set({ open: false, phase: 'idle', update: undefined });
  } else {
    laterAt = Date.now();
    set({ open: false, phase: state.phase === 'error' ? 'available' : state.phase });
  }
}

export const reopenUpdate = () => set({ open: true });

export async function installUpdate() {
  const u = state.update;
  if (!u) return;
  // Already downloading or installing: a second click does nothing (two downloads garbled the file).
  if (state.phase === 'downloading' || state.phase === 'installing') return;
  const api = window.lumina.update;
  if (!api.canInstall || !u.url) {
    if (u.page || u.url) void window.lumina.openExternal(u.page ?? u.url!);
    set({ open: false, phase: 'idle' });
    return;
  }
  set({ phase: 'downloading', received: 0, total: u.size ?? 0, error: undefined });
  const off = api.onProgress((p) => set({ received: p.received, total: p.total || state.total }));
  try {
    const file = await api.download(u.url, u.sha256);
    set({ phase: 'installing' });
    // Remember what we are installing, so the next start can tell whether it worked, and never offers
    // the same update again as if nothing had happened. Saved before the app closes.
    if (window.lumina.platform !== 'android') {
      setState('pendingAppUpdate', u.version, false);
      await window.lumina.store.set('pendingAppUpdate', u.version);
    }
    await api.install(file);
    // Android: the system installer is now on screen. If the user backs out, let them try again.
    if (window.lumina.platform === 'android') set({ phase: 'available' });
  } catch (e: any) {
    logNote('error', 'Update install failed:', e);
    set({ phase: 'error', error: String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') });
  } finally {
    off();
  }
}

const FAILED_MSG =
  "The last update didn't finish installing, so you're still on the old version. Try again, or download the installer from the release page and run it yourself.";
/** What the installer's log says went wrong last time, if it ran. */
function failReason(): string {
  const log = (window.lumina.update?.lastLog ?? '').trim().split(/\r?\n/).filter(Boolean);
  if (!log.length) return ' (The installer never started.)';
  const bad = [...log].reverse().find((l) => /locked|failed|in use|cancel/i.test(l));
  return ` (Installer: ${bad ?? log[log.length - 1]}.)`;
}
/** The version an update was started for, when that version is not the one running now. */
let failedUpdate = '';

/** Did the update started last time install? Runs once at start-up. */
function checkPendingUpdate() {
  const pending = getState().pendingAppUpdate;
  if (!pending) return;
  setState('pendingAppUpdate', '');
  if (compareVersions(APP_VERSION, pending) >= 0) toast(`Updated to Lumina ${APP_VERSION}`);
  else failedUpdate = pending;
}

/**
 * Checks a few seconds after start, every hour, when the app comes back to the front (phones keep it running
 * in the background for days, where timers stop), and when the network comes back. A check that failed (no
 * network, a busy server) is tried again in 10 minutes instead of waiting for the next hour.
 */
export function startAppUpdateChecks(): () => void {
  checkPendingUpdate();
  let lastOk = 0;
  let lastTry = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const run = (force = false) => {
    if (!getState().settings.appUpdateCheck) return;
    if (!force && Date.now() - lastOk < 55 * 60_000) return;
    if (Date.now() - lastTry < 60_000) return;
    lastTry = Date.now();
    clearTimeout(retry);
    checkForAppUpdate(false).then(
      () => (lastOk = Date.now()),
      (e) => {
        // No connection (the computer just woke up, the Wi-Fi dropped) isn't a problem with updates: noted as
        // information only, and tried again soon. Anything else is a real failure, tried again in 10 minutes.
        const offline = navigator.onLine === false || isReachError(e);
        logNote(offline ? 'info' : 'warn', offline ? 'Update check skipped (no connection):' : 'Update check failed:', e);
        retry = setTimeout(() => run(true), offline ? 2 * 60_000 : 10 * 60_000);
      },
    );
  };
  const first = setTimeout(() => run(true), 4000);
  const every = setInterval(() => run(), 60 * 60_000);
  const onFront = () => document.visibilityState === 'visible' && run();
  // The 'online' event comes before names resolve again: give the network a few seconds.
  let onlineWait: ReturnType<typeof setTimeout> | undefined;
  const onOnline = () => {
    clearTimeout(onlineWait);
    onlineWait = setTimeout(() => run(true), 6000);
  };
  document.addEventListener('visibilitychange', onFront);
  window.addEventListener('online', onOnline);
  return () => {
    clearTimeout(first);
    clearTimeout(retry);
    clearTimeout(onlineWait);
    clearInterval(every);
    document.removeEventListener('visibilitychange', onFront);
    window.removeEventListener('online', onOnline);
  };
}
