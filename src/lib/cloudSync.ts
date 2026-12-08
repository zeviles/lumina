// Keeps repositories and installed extensions the same on every device logged in to the same AniList account.
//
// AniList has no storage for apps, so Lumina keeps a small, compressed record in the notes of one list entry of
// yours that is private (nobody else can see it) and hidden from your status lists: an obscure 1983 one-shot
// nobody tracks. Lumina hides that entry from its own library. Nothing else is stored anywhere, no server of ours.
//
// Syncing only ever ADDS: it installs extensions and adds repositories this device is missing, and it never
// uninstalls or removes anything here. Only something you remove yourself (on the Extensions page) is shared, and
// all it does on your other devices is stop them from installing it again. A device that can't install an extension
// (APK extensions on Android, a failed download) keeps it listed for the others.
import { useSyncExternalStore } from 'react';
import { getState, setState } from '../state';
import type { ExtMeta } from '../types';
import { gql, SYNC_MEDIA_IDS } from './anilist';
import { availableMap, refreshRepos } from './repos';

const MARK = 'LUMINA-SYNC:1:';

type MiniExt = Pick<ExtMeta, 'id' | 'name' | 'version' | 'lang' | 'type' | 'nsfw' | 'script' | 'sha256' | 'repo' | 'repoName' | 'apk'>;
/** When an extension or repository was last added (on: true) or removed by hand (on: false). */
type Stamp = { on: boolean; at: number };
interface Snapshot {
  at: number;
  repos: string[];
  exts: Record<string, MiniExt>;
  disabled: string[];
  /** v2: added/removed times, keyed 'ext:<id>' or 'repo:<url>'. Missing in v1 snapshots (everything counts as added). */
  stamps?: Record<string, Stamp>;
}

// ───── status for Settings ─────
let status = '';
const listeners = new Set<() => void>();
const setStatus = (s: string) => {
  status = s;
  listeners.forEach((l) => l());
};
export const useCloudSyncStatus = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => status);

// ───── encoding (deflate + base64 keeps it small) ─────
async function encode(snap: Snapshot): Promise<string> {
  const json = JSON.stringify(snap);
  if (typeof CompressionStream === 'undefined') return MARK + 'j' + json;
  const buf = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  let bin = '';
  for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
  return MARK + 'z' + btoa(bin);
}
async function decode(notes: string | null | undefined): Promise<Snapshot | null> {
  if (!notes?.startsWith(MARK)) return null;
  const body = notes.slice(MARK.length);
  try {
    if (body[0] === 'j') return JSON.parse(body.slice(1));
    const bytes = Uint8Array.from(atob(body.slice(1)), (c) => c.charCodeAt(0));
    const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// ───── AniList slot ─────
interface Slot {
  mediaId: number;
  notes: string | null;
}
async function readSlot(userId: number): Promise<Slot> {
  for (const mediaId of SYNC_MEDIA_IDS) {
    try {
      const d = await gql<{ MediaList: { notes: string | null } | null }>(
        'query ($u: Int, $m: Int) { MediaList(userId: $u, mediaId: $m) { notes } }',
        { u: userId, m: mediaId },
        { useCache: false },
      );
      const notes = d.MediaList?.notes ?? null;
      // An entry that isn't ours means you really track that title: leave it alone and use the next one.
      if (notes && !notes.startsWith(MARK)) continue;
      return { mediaId, notes };
    } catch (e: any) {
      if (/not found/i.test(String(e?.message))) return { mediaId, notes: null }; // no entry yet: free slot
      throw e;
    }
  }
  throw new Error('No free sync slot on this AniList account.');
}
async function writeSlot(mediaId: number, notes: string) {
  await gql(
    `mutation ($m: Int, $n: String) {
      SaveMediaListEntry(mediaId: $m, status: PLANNING, notes: $n, private: true, hiddenFromStatusLists: true) { id }
    }`,
    { m: mediaId, n: notes },
    { useCache: false },
  );
}

// ───── merging ─────
const STAMPS = 'lumina.syncStamps';
function loadStamps(): Record<string, Stamp> {
  try {
    return JSON.parse(localStorage.getItem(STAMPS) ?? '{}') ?? {};
  } catch {
    return {};
  }
}
function stamp(key: string, on: boolean) {
  const all = loadStamps();
  all[key] = { on, at: Date.now() };
  try {
    localStorage.setItem(STAMPS, JSON.stringify(all));
  } catch {
    /* storage full */
  }
}
/** Call when the user installs or uninstalls an extension by hand. */
export const noteExtension = (id: string, on: boolean) => stamp('ext:' + id, on);
/** Call when the user adds or removes a repository by hand. */
export const noteRepo = (url: string, on: boolean) => stamp('repo:' + url, on);

const mini = (e: ExtMeta): MiniExt => ({
  id: e.id,
  name: e.name,
  version: e.version,
  lang: e.lang,
  type: e.type,
  nsfw: e.nsfw,
  script: e.script,
  sha256: e.sha256,
  repo: e.repo,
  repoName: e.repoName,
  apk: e.apk,
});

/** Newest stamp wins; on a tie, "added" wins. Things present without a stamp count as added long ago. */
function mergeStamps(local: Snapshot, localStamps: Record<string, Stamp>, remote: Snapshot | null) {
  const out: Record<string, Stamp> = {};
  const put = (k: string, v: Stamp) => {
    const cur = out[k];
    if (!cur || v.at > cur.at || (v.at === cur.at && v.on && !cur.on)) out[k] = v;
  };
  const implied = (snap: Snapshot) => {
    for (const r of snap.repos) put('repo:' + r, { on: true, at: 0 });
    for (const id of Object.keys(snap.exts)) put('ext:' + id, { on: true, at: 0 });
  };
  implied(local);
  if (remote) implied(remote);
  for (const [k, v] of Object.entries(remote?.stamps ?? {})) put(k, v);
  for (const [k, v] of Object.entries(localStamps)) put(k, v);
  return out;
}
const same = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

let running: Promise<string> | null = null;

/** Pulls, merges, applies and pushes. Resolves with a short summary for a toast. */
export function syncCloudNow(): Promise<string> {
  if (!running) running = doSync().finally(() => (running = null));
  return running;
}

async function doSync(): Promise<string> {
  const st = getState();
  const user = st.auth?.user;
  if (!user) throw new Error('Log in to AniList first.');
  setStatus('Syncing…');
  try {
    const slot = await readSlot(user.id);
    const remote = await decode(slot.notes);
    const local: Snapshot = {
      at: Date.now(),
      repos: [...st.repos],
      exts: Object.fromEntries(Object.values(st.installed).map((e) => [e.id, mini(e)])),
      disabled: [...st.disabledExts],
    };
    const stamps = mergeStamps(local, loadStamps(), remote);
    const live = (k: string) => stamps[k]?.on !== false;

    // What the account should have: everything either side has, minus what was removed by hand later.
    const cloudRepos = [...new Set([...local.repos, ...(remote?.repos ?? [])])].filter((r) => live('repo:' + r));
    const cloudExtIds = [...new Set([...Object.keys(local.exts), ...Object.keys(remote?.exts ?? {})])].filter((id) => live('ext:' + id));

    // Apply here: only additions. Nothing on this device is ever removed by syncing.
    let added = 0;
    const newRepos = cloudRepos.filter((r) => !st.repos.includes(r));
    if (newRepos.length) setState('repos', [...st.repos, ...newRepos]);
    const toInstall = cloudExtIds.filter((id) => !st.installed[id]);
    if (toInstall.length) {
      const avail = availableMap(await refreshRepos(true).catch(() => null));
      for (const id of toInstall) {
        const meta = (avail.get(id) ?? remote?.exts[id]) as ExtMeta | undefined;
        if (!meta || (meta.apk && window.lumina.platform === 'android')) continue; // APK extensions only run on the desktop
        try {
          setState('installed', await window.lumina.ext.install(meta), false);
          added++;
        } catch (e) {
          console.warn(`Sync: couldn't install ${meta.name}`, e);
        }
      }
    }
    // Turning extensions on and off stays per device.
    const disabled = local.disabled;

    // Push the account's list. Extensions this device couldn't install stay listed for the others.
    const nowInstalled = getState().installed;
    const exts: Record<string, MiniExt> = {};
    for (const id of cloudExtIds) {
      const e = nowInstalled[id] ? mini(nowInstalled[id]) : remote?.exts[id] ?? local.exts[id];
      if (e) exts[id] = e;
    }
    const merged: Snapshot = { at: Date.now(), repos: cloudRepos, exts, disabled, stamps };
    const changed =
      !remote ||
      !remote.stamps ||
      !same(remote.repos, cloudRepos) ||
      !same(Object.keys(remote.exts), Object.keys(exts)) ||
      JSON.stringify(remote.stamps) !== JSON.stringify(stamps);
    if (changed) await writeSlot(slot.mediaId, await encode(merged));
    lastSig = signature();
    const summary = added ? `Synced: ${added} extension${added > 1 ? 's' : ''} added` : 'Repositories and extensions are in sync';
    setStatus(`Last synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
    return summary;
  } catch (e: any) {
    setStatus(`Last sync failed: ${e.message}`);
    throw e;
  }
}

// ───── automatic syncing ─────
let lastSig = '';
const signature = () => {
  const s = getState();
  return JSON.stringify([s.auth?.user.id ?? 0, [...s.repos].sort(), Object.keys(s.installed).sort(), [...s.disabledExts].sort()]);
};
const enabled = () => !!getState().auth && (getState().settings.aniCloudSync ?? true) && !getState().settings.incognito;

/** Syncs after login and start, when repositories or extensions change, and every 15 minutes. */
export function startCloudSync(): () => void {
  const quiet = () => {
    if (enabled()) void syncCloudNow().catch(() => {});
  };
  const first = setTimeout(quiet, 6000);
  const timer = setInterval(quiet, 15 * 60_000);
  // Watch for local changes (checked every few seconds; cheap) and push them shortly after.
  let pending: number | undefined;
  const watch = setInterval(() => {
    const sig = signature();
    if (sig === lastSig || !enabled()) return;
    lastSig = sig;
    clearTimeout(pending);
    pending = window.setTimeout(quiet, 4000);
  }, 3000);
  lastSig = signature();
  return () => {
    clearTimeout(first);
    clearTimeout(pending);
    clearInterval(timer);
    clearInterval(watch);
  };
}
