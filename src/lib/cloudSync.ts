// Keeps repositories and installed extensions the same on every device logged in to the same AniList account.
//
// AniList has no storage for apps, so Lumina keeps a small, compressed record in the notes of one list entry of
// yours that is private (nobody else can see it) and hidden from your status lists: an obscure 1983 one-shot
// nobody tracks. Lumina hides that entry from its own library. Nothing else is stored anywhere, no server of ours.
//
// Changes merge three ways against what was last synced, so adding a repository on the phone and an extension
// on the PC keeps both, and removing something on one device removes it on the others.
import { useSyncExternalStore } from 'react';
import { getState, setState } from '../state';
import type { ExtMeta } from '../types';
import { gql, SYNC_MEDIA_IDS } from './anilist';
import { availableMap, refreshRepos } from './repos';

const MARK = 'LUMINA-SYNC:1:';

type MiniExt = Pick<ExtMeta, 'id' | 'name' | 'version' | 'lang' | 'type' | 'nsfw' | 'script' | 'sha256' | 'repo' | 'repoName' | 'apk'>;
interface Snapshot {
  at: number;
  repos: string[];
  exts: Record<string, MiniExt>;
  disabled: string[];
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
const baseKey = (userId: number) => `lumina.cloudBase.${userId}`;
function loadBase(userId: number): Snapshot | null {
  try {
    return JSON.parse(localStorage.getItem(baseKey(userId)) ?? 'null');
  } catch {
    return null;
  }
}
const saveBase = (userId: number, s: Snapshot) => {
  try {
    localStorage.setItem(baseKey(userId), JSON.stringify(s));
  } catch {
    /* storage full */
  }
};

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
function localSnapshot(): Snapshot {
  const s = getState();
  return {
    at: Date.now(),
    repos: [...s.repos],
    exts: Object.fromEntries(Object.values(s.installed).map((e) => [e.id, mini(e)])),
    disabled: [...s.disabledExts],
  };
}
/** (local ∪ added remotely) − removed remotely, keeping local order. */
function merge3(base: string[], local: string[], remote: string[]) {
  const b = new Set(base);
  const r = new Set(remote);
  const removed = base.filter((x) => !r.has(x));
  const added = remote.filter((x) => !b.has(x));
  return [...new Set([...local, ...added])].filter((x) => !removed.includes(x));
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
    const local = localSnapshot();
    const base = loadBase(user.id);
    // First sync on this device: nothing to remove, everything on either side is kept.
    const b: Snapshot = base ?? { at: 0, repos: [], exts: {}, disabled: [] };
    const r: Snapshot = remote ?? local;

    const repos = merge3(b.repos, local.repos, r.repos);
    const extIds = merge3(Object.keys(b.exts), Object.keys(local.exts), Object.keys(r.exts));
    const disabled = merge3(b.disabled, local.disabled, r.disabled).filter((id) => extIds.includes(id));

    // Apply to this device.
    let added = 0;
    let removed = 0;
    if (!same(repos, st.repos)) setState('repos', repos);
    const toInstall = extIds.filter((id) => !st.installed[id]);
    const toRemove = Object.keys(st.installed).filter((id) => !extIds.includes(id));
    if (toInstall.length) {
      const avail = availableMap(await refreshRepos(true).catch(() => null));
      for (const id of toInstall) {
        const meta = (avail.get(id) ?? r.exts[id]) as ExtMeta | undefined;
        if (!meta || (meta.apk && window.lumina.platform === 'android')) continue; // APK extensions only run on the desktop
        try {
          setState('installed', await window.lumina.ext.install(meta), false);
          added++;
        } catch (e) {
          console.warn(`Sync: couldn't install ${meta.name}`, e);
        }
      }
    }
    for (const id of toRemove) {
      try {
        setState('installed', await window.lumina.ext.uninstall(id), false);
        removed++;
      } catch {
        /* keep it */
      }
    }
    if (!same(disabled, getState().disabledExts)) setState('disabledExts', disabled);

    // Push the merged result (APK extensions this device can't run stay listed for the others).
    const nowInstalled = getState().installed;
    const exts: Record<string, MiniExt> = {};
    for (const id of extIds) {
      const e = nowInstalled[id] ? mini(nowInstalled[id]) : r.exts[id] ?? local.exts[id];
      if (e) exts[id] = e;
    }
    const merged: Snapshot = { at: Date.now(), repos, exts, disabled };
    const changed = !remote || !same(remote.repos, repos) || !same(Object.keys(remote.exts), Object.keys(exts)) || !same(remote.disabled, disabled);
    if (changed) await writeSlot(slot.mediaId, await encode(merged));
    saveBase(user.id, merged);
    lastSig = signature();
    const summary =
      added || removed
        ? `Synced: ${[added && `${added} extension${added > 1 ? 's' : ''} added`, removed && `${removed} removed`].filter(Boolean).join(', ')}`
        : 'Repositories and extensions are in sync';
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
