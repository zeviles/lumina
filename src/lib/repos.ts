// Cached repository data, shared by the Extensions page and the update badge.
import { useSyncExternalStore } from 'react';
import { getState, setState } from '../state';
import type { ExtMeta, RepoResult } from '../types';
import { compareVersions } from './extensions';

let data: RepoResult[] | null = null;
let loading = false;
let lastKey = '';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export async function refreshRepos(force = false) {
  const key = JSON.stringify(getState().repos);
  if (loading || (!force && data && key === lastKey)) return data;
  loading = true;
  emit();
  try {
    data = await window.lumina.repos.fetch(getState().repos);
    lastKey = key;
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

/**
 * Installs newer versions of installed extensions from the repositories, quietly. Extensions added by hand
 * (not from a repository) are left alone. Returns the names of the ones that were updated.
 */
export async function autoUpdateExtensions(): Promise<string[]> {
  if (updating || !getState().settings.autoUpdateExts) return [];
  updating = true;
  const done: string[] = [];
  try {
    const repoData = await refreshRepos(true).catch(() => data);
    const installed = getState().installed;
    const avail = availableMap(repoData);
    for (const e of extUpdates(installed, repoData)) {
      if (e.repo === 'custom') continue;
      const remote = avail.get(e.id);
      if (!remote) continue;
      try {
        setState('installed', await window.lumina.ext.install(remote), false);
        done.push(remote.name);
      } catch (err) {
        console.warn(`Auto-update of ${e.name} failed`, err);
      }
    }
  } finally {
    updating = false;
  }
  return done;
}
