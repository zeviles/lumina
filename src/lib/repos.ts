// Cached repository data, shared by the Extensions page and the update badge.
import { useSyncExternalStore } from 'react';
import { getState, setState } from '../state';
import type { ExtMeta, RepoResult } from '../types';
import { compareVersions } from './extensions';
import { idbGet, idbSet } from './idb';

let data: RepoResult[] | null = null;
let loading = false;
let running: { key: string; p: Promise<RepoResult[] | null> } | null = null;
let lastKey = '';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Reads every repository. A call while one is running waits for that one (it used to get no data, and the update check was skipped). */
export async function refreshRepos(force = false): Promise<RepoResult[] | null> {
  const key = JSON.stringify(getState().repos);
  if (running) {
    const p = running.p;
    if (running.key === key) return p;
    await p.catch(() => null);
    return refreshRepos(force);
  }
  if (!force && data && key === lastKey) return data;
  const p = load(key);
  running = { key, p };
  try {
    return await p;
  } finally {
    if (running?.p === p) running = null;
  }
}

/** The lists as they were last time: shown at once, and still there while a repository's site is down. */
const KEPT = 'repoData';
let keptRead: Promise<void> | null = null;
const readKept = () =>
  (keptRead ??= idbGet<{ data: RepoResult[] }>(KEPT).then((k) => {
    if (data || !Array.isArray(k?.data)) return;
    const urls = getState().repos;
    const had = k.data.filter((r) => urls.includes(r.url));
    if (!had.length) return;
    data = had;
    emit();
  }));

async function load(key: string) {
  loading = true;
  emit();
  try {
    await readKept();
    const fresh = await window.lumina.repos.fetch(getState().repos);
    // A repository that can't be read right now keeps the list it had, next to its error.
    data = fresh.map((r) => {
      const had = r.error ? data?.find((d) => d.url === r.url) : undefined;
      return had?.extensions.length ? { ...had, error: r.error } : r;
    });
    lastKey = key;
    void idbSet(KEPT, { at: Date.now(), data: data.filter((r) => r.extensions.length).map(({ error: _, ...r }) => r) });
    void syncAdultMarks(data);
  } finally {
    loading = false;
    emit();
  }
  return data;
}

/**
 * Installed extensions take their 18+ mark from the repository as it is now. Older Lumina versions read none
 * from Mihon's index.pb repositories, so 18+ sources from those were treated as general ones.
 */
async function syncAdultMarks(repoData: RepoResult[] | null) {
  const avail = availableMap(repoData);
  const flags: Record<string, boolean> = {};
  for (const e of Object.values(getState().installed)) {
    const r = avail.get(e.id);
    if (r && e.repo !== 'custom' && !!r.nsfw !== !!e.nsfw) flags[e.id] = !!r.nsfw;
  }
  if (!Object.keys(flags).length || !window.lumina.ext.setNsfw) return;
  try {
    setState('installed', await window.lumina.ext.setNsfw(flags), false);
  } catch {
    /* next refresh */
  }
}

const subscribe = (l: () => void) => (listeners.add(l), () => listeners.delete(l));
export const useRepoData = () => useSyncExternalStore(subscribe, () => data);
export const useReposLoading = () => useSyncExternalStore(subscribe, () => loading);

/** Newest version of each extension across all repositories (first repo wins ties). */
export function availableMap(repoData: RepoResult[] | null) {
  const map = new Map<string, ExtMeta>();
  for (const r of repoData ?? []) {
    for (const e of r.extensions) {
      const cur = map.get(e.id);
      if (!cur || compareVersions(e.version, cur.version) > 0) map.set(e.id, e);
    }
  }
  return map;
}

export function extUpdates(installed: Record<string, ExtMeta>, repoData: RepoResult[] | null) {
  const avail = availableMap(repoData);
  return Object.values(installed).filter((e) => {
    const r = avail.get(e.id);
    return r && compareVersions(r.version, e.version) > 0;
  });
}

let updating = false;
/** Versions built for a newer Lumina (the install says so): not downloaded again every time. */
const tooNew = new Set<string>();

/**
 * Installs newer versions of installed extensions from the repositories, quietly. Extensions added by hand
 * (not from a repository) are left alone. Returns the names of the ones that were updated, and whether a
 * repository or an update failed (then it's worth trying again soon).
 */
export async function autoUpdateExtensions(): Promise<{ names: string[]; failed: boolean }> {
  if (updating || !getState().settings.autoUpdateExts) return { names: [], failed: false };
  updating = true;
  const done: string[] = [];
  let failed = false;
  try {
    const repoData = await refreshRepos(true).catch(() => ((failed = true), data));
    if (repoData?.some((r) => r.error)) failed = true;
    const installed = getState().installed;
    const avail = availableMap(repoData);
    const todo = extUpdates(installed, repoData)
      .filter((e) => e.repo !== 'custom')
      .map((e) => avail.get(e.id)!)
      .filter((r) => !tooNew.has(`${r.id}@${r.version}`));
    // A few at once: one slow download doesn't hold up the others.
    const next = async (): Promise<void> => {
      const remote = todo.shift();
      if (!remote) return;
      try {
        setState('installed', await window.lumina.ext.install(remote), false);
        done.push(remote.name);
      } catch (err) {
        if (/needs a newer Lumina/.test(String(err))) tooNew.add(`${remote.id}@${remote.version}`);
        else failed = true;
        console.warn(`Auto-update of ${remote.name} failed`, err);
      }
      return next();
    };
    await Promise.all([next(), next(), next()]);
  } finally {
    updating = false;
  }
  return { names: done, failed };
}
