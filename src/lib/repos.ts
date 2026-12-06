// Cached repository data, shared by the Extensions page and the update badge.
import { useSyncExternalStore } from 'react';
import { getState } from '../state';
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
  } finally {
    loading = false;
    emit();
  }
  return data;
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
