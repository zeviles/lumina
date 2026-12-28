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
import { getState, isSecretSetting, setState, stampNow, type AppState, type WatchPos } from '../state';
import { toast } from './toast';
import type { ExtMeta } from '../types';
import { gql, SYNC_MEDIA_IDS } from './anilist';
import { availableMap, refreshRepos } from './repos';
import { mergeBy, pickWatch } from './progressMerge';

const MARK = 'LUMINA-SYNC:1:';

type MiniExt = Pick<ExtMeta, 'id' | 'name' | 'version' | 'lang' | 'type' | 'nsfw' | 'script' | 'sha256' | 'repo' | 'repoName' | 'apk' | 'format' | 'info'>;
/** When an extension or repository was last added (on: true) or removed by hand (on: false). */
type Stamp = { on: boolean; at: number };
interface Snapshot {
  at: number;
  repos: string[];
  exts: Record<string, MiniExt>;
  disabled: string[];
  /** v2: added/removed times, keyed 'ext:<id>' or 'repo:<url>'. Missing in v1 snapshots (everything counts as added). */
  stamps?: Record<string, Stamp>;
  /** v3: each extension's settings with when they were last changed. Secrets (passwords, tokens, cookies) stay on the device. */
  settings?: Record<string, { at: number; v: ExtValues }>;
  /** v4: where you stopped in recent episodes, keyed `${mediaId}:${ep}`. The newest position wins. */
  watch?: Record<string, WatchPos>;
}
const WATCH_KEEP = 80;
/** The most recent AniList-linked resume spots (source-only titles have no id other devices share). */
function recentWatch(w: Record<string, WatchPos>): Record<string, WatchPos> {
  return Object.fromEntries(
    Object.entries(w)
      .filter(([k, v]) => !k.startsWith('-') && v && v.at > 0)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, WATCH_KEEP),
  );
}
type ExtValues = Record<string, string | boolean>;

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
export const noteExtension = (id: string, on: boolean) => (stamp('ext:' + id, on), stampNow((on ? 'i:' : '-i:') + id));
/** Call when the user adds or removes a repository by hand. */
export const noteRepo = (url: string, on: boolean) => (stamp('repo:' + url, on), stampNow((on ? 'o:' : '-o:') + url));
/** Call when the user saves an extension's settings. */
export const noteExtSettings = (id: string) => stamp('set:' + id, true);

/** Settings worth sharing: no secrets, nothing huge. */
function shareable(v: ExtValues): ExtValues {
  const out: ExtValues = {};
  for (const [k, x] of Object.entries(v)) {
    if (isSecretSetting(k) || (typeof x === 'string' && x.length > 400)) continue;
    out[k] = x;
  }
  return out;
}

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
  format: e.format,
  info: e.info,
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
/** The same content, whatever order it was put together in (two devices would keep rewriting each other's otherwise). */
const plain = (o: object) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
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
        if (!meta) continue;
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

    // Extension settings: the newest change for each extension wins. Secrets on this device are kept.
    const localStamps = loadStamps();
    const settings: NonNullable<Snapshot['settings']> = { ...(remote?.settings ?? {}) };
    const mine = getState().extSettings;
    let settingsChanged = false;
    for (const id of cloudExtIds) {
      const lv = mine[id];
      const lat = localStamps['set:' + id]?.at ?? 0;
      const r = settings[id];
      if (lv && (!r || lat > r.at)) {
        settings[id] = { at: lat, v: shareable(lv) };
      } else if (r && (!lv || r.at > lat)) {
        const next = { ...(lv ?? {}), ...r.v };
        if (JSON.stringify(next) !== JSON.stringify(lv ?? {})) {
          setState('extSettings', { ...getState().extSettings, [id]: next });
          settingsChanged = true;
        }
        // Keep the remote time so the other device doesn't think this one changed it later.
        const all = loadStamps();
        all['set:' + id] = { on: true, at: r.at };
        try {
          localStorage.setItem(STAMPS, JSON.stringify(all));
        } catch {
          /* storage full */
        }
      }
    }
    for (const id of Object.keys(settings)) if (!cloudExtIds.includes(id)) delete settings[id];

    // Push the account's list. Extensions this device couldn't install stay listed for the others.
    const nowInstalled = getState().installed;
    const exts: Record<string, MiniExt> = {};
    for (const id of cloudExtIds) {
      const e = nowInstalled[id] ? mini(nowInstalled[id]) : remote?.exts[id] ?? local.exts[id];
      if (e) exts[id] = e;
    }
    // Resume spots: per episode, the furthest point wins on both sides (see progressMerge).
    const localWatch = getState().watch;
    const remoteWatch: Record<string, WatchPos> = remote?.watch ?? {};
    const watch = mergeBy(remoteWatch, recentWatch(localWatch), pickWatch) ?? { ...remoteWatch };
    const cloudWatch = recentWatch(watch);
    // Merged into the positions as they are now (one may have been saved while this ran), never replacing them.
    const nowWatch = getState().watch;
    const pulledWatch = getState().settings.incognito ? null : mergeBy(nowWatch, cloudWatch, pickWatch);
    const watchPulled = pulledWatch ? Object.keys(cloudWatch).filter((k) => pulledWatch[k] !== nowWatch[k]).length : 0;
    if (pulledWatch) setState('watch', pulledWatch);

    const merged: Snapshot = { at: Date.now(), repos: cloudRepos, exts, disabled, stamps, settings, watch: cloudWatch };
    const changed =
      !remote ||
      !remote.stamps ||
      !same(remote.repos, cloudRepos) ||
      !same(Object.keys(remote.exts), Object.keys(exts)) ||
      plain(remote.stamps) !== plain(stamps) ||
      plain(remote.settings ?? {}) !== plain(settings) ||
      plain(remote.watch ?? {}) !== plain(cloudWatch);
    if (changed) await writeSlot(slot.mediaId, await encode(merged));
    lastSig = signature();
    lastSyncedAt = Date.now();
    lastAdded = added;
    const summary = added
      ? `Synced: ${added} extension${added > 1 ? 's' : ''} added from your other devices`
      : settingsChanged
        ? 'Synced: extension settings updated'
        : watchPulled
          ? 'Synced: picked up where you left off on another device'
          : 'Repositories, extensions and watch spots are in sync';
    setStatus(`Last synced ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.`);
    return summary;
  } catch (e: any) {
    setStatus(`Last sync failed: ${e.message}`);
    throw e;
  }
}

// ───── automatic syncing ─────
let lastSig = '';
let lastAdded = 0;
let lastSyncedAt = 0;
const newestWatch = () => {
  let n = 0;
  for (const v of Object.values(getState().watch)) if (v.at > n) n = v.at;
  return n;
};
let sigOf: unknown[] = [];
let sig = '';
const signature = () => {
  const s = getState();
  // Looked at every few seconds: only worked out again when one of these is another object.
  const of: unknown[] = [s.auth, s.repos, s.installed, s.disabledExts, s.extSettings, s.watch] satisfies AppState[keyof AppState][];
  if (of.every((x, i) => x === sigOf[i])) return sig;
  sigOf = of;
  // Watch spots change every few seconds while playing: count them at most once every 2 minutes.
  return (sig = JSON.stringify([s.auth?.user.id ?? 0, [...s.repos].sort(), Object.keys(s.installed).sort(), [...s.disabledExts].sort(), s.extSettings, Math.floor(newestWatch() / 120_000)]));
};
const enabled = () => !!getState().auth && (getState().settings.aniCloudSync ?? true) && !getState().settings.incognito;

/** Syncs after login and start, when you come back to the app, when repositories or extensions change, and every 15 minutes. */
export function startCloudSync(): () => void {
  let lastRun = 0;
  const quiet = () => {
    if (!enabled()) return;
    lastRun = Date.now();
    void syncCloudNow()
      .then((r) => {
        // Tell the user when another device's extensions just arrived here.
        if (lastAdded > 0) toast(r, 'success');
      })
      .catch(() => {});
  };
  // Switching devices: when this one comes back to the front, catch up straight away (at most once a minute).
  const onBack = () => {
    if (document.visibilityState === 'visible' && Date.now() - lastRun > 60_000) quiet();
    // Leaving: push the spot you stopped at so the next device starts there.
    else if (document.visibilityState === 'hidden' && newestWatch() > lastSyncedAt && Date.now() - lastRun > 20_000) quiet();
  };
  document.addEventListener('visibilitychange', onBack);
  window.addEventListener('focus', onBack);
  const first = setTimeout(quiet, 6000);
  const timer = setInterval(quiet, 15 * 60_000);
  // Watch for local changes (checked every few seconds; cheap) and push them shortly after.
  let pending: number | undefined;
  const watch = setInterval(() => {
    const now = signature();
    if (now === lastSig || !enabled()) return;
    lastSig = now;
    clearTimeout(pending);
    pending = window.setTimeout(quiet, 4000);
  }, 3000);
  lastSig = signature();
  return () => {
    clearTimeout(first);
    clearTimeout(pending);
    clearInterval(timer);
    clearInterval(watch);
    document.removeEventListener('visibilitychange', onBack);
    window.removeEventListener('focus', onBack);
  };
}
