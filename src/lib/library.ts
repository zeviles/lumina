// Local library, categories, update checks and backups.
import { useSyncExternalStore } from 'react';
import { BACKUP_KEYS, getState, isExtOff, setState, stampNow, withoutStamps, type AppState, type Category, type LocalEntry, type MediaKind, type UpdateItem } from '../state';
import { findMapping, sourceChapters, sourceEpisodes, supports } from './extensions';
import { pickDay } from './diary';
import { mergeBy } from './progressMerge';
import { toast } from './toast';

export const alKey = (mediaId: number) => `al:${mediaId}`;
export const srcKey = (extId: string, itemId: string) => `src:${extId}:${itemId}`;

// ───────────── Library ─────────────
export function addToLibrary(e: Omit<LocalEntry, 'addedAt'>) {
  setState('localLibrary', { ...getState().localLibrary, [e.key]: { ...e, addedAt: Date.now() } });
}
/** Puts a saved title in one of the lists (Watching, Plan to watch…) on this device. */
export function setLocalList(key: string, list: LocalEntry['list']) {
  const cur = getState().localLibrary[key];
  if (cur) setState('localLibrary', { ...getState().localLibrary, [key]: { ...cur, list, changedAt: Date.now() } });
}
export function removeFromLibrary(key: string) {
  const next = { ...getState().localLibrary };
  delete next[key];
  stampNow('-l:' + key);
  setState('localLibrary', next);
}

// ───────────── Categories ─────────────
export function createCategory(name: string): Category {
  const c: Category = { id: Math.random().toString(36).slice(2, 10), name: name.trim() };
  setState('categories', [...getState().categories, c]);
  return c;
}
export function updateCategory(id: string, patch: Partial<Category>) {
  setState('categories', getState().categories.map((c) => (c.id === id ? { ...c, ...patch } : c)));
}
export function deleteCategory(id: string) {
  const s = getState();
  stampNow('-c:' + id);
  setState('categories', s.categories.filter((c) => c.id !== id));
  const ec: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(s.entryCategories)) {
    const rest = v.filter((x) => x !== id);
    if (rest.length) ec[k] = rest;
  }
  setState('entryCategories', ec);
}
export function moveCategory(id: string, dir: -1 | 1) {
  const list = [...getState().categories];
  const i = list.findIndex((c) => c.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  setState('categories', list);
}
export function setEntryCategories(key: string, ids: string[]) {
  const ec = { ...getState().entryCategories };
  if (ids.length) ec[key] = ids;
  else delete ec[key];
  setState('entryCategories', ec);
}

// ───────────── Update checks ─────────────
interface Tracked {
  key: string;
  mediaId: number;
  kind: MediaKind;
  title: string;
  cover?: string;
  extId: string;
  itemId: string;
}

function trackedTitles(): Tracked[] {
  const s = getState();
  const out = new Map<string, Tracked>();
  const coverOf = (mediaId: number) => s.history.find((h) => h.mediaId === mediaId)?.cover;
  for (const e of Object.values(s.localLibrary)) {
    let extId = e.extId;
    let itemId = e.itemId;
    if (!extId && e.mediaId > 0) {
      extId = s.preferredSource[e.mediaId];
      itemId = extId ? findMapping(s.mappings, e.mediaId, extId, s.settings.audio, e.kind === 'manga' ? 'manga' : 'anime')?.itemId : undefined;
    }
    if (!extId || !itemId || !s.installed[extId] || isExtOff(s, extId)) continue;
    out.set(`${e.mediaId}:${extId}`, { key: e.key, mediaId: e.mediaId, kind: e.kind, title: e.title, cover: e.cover, extId, itemId });
  }
  // Titles you are watching / reading from a source (picked a source on the title page).
  for (const [mediaId, extId] of Object.entries(s.preferredSource)) {
    const hk = s.history.find((h) => h.mediaId === Number(mediaId))?.kind;
    const m = findMapping(s.mappings, mediaId, extId, s.settings.audio, hk === 'manga' ? 'manga' : 'anime');
    const meta = s.installed[extId];
    const k = `${mediaId}:${extId}`;
    if (!m || !meta || out.has(k) || isExtOff(s, extId)) continue;
    const hist = s.history.find((h) => h.mediaId === Number(mediaId));
    if (!hist) continue; // only titles you've actually started
    out.set(k, {
      key: alKey(Number(mediaId)),
      mediaId: Number(mediaId),
      kind: supports(meta, 'manga') && !supports(meta, 'anime') ? 'manga' : hist.kind,
      title: hist.title ?? m.title,
      cover: coverOf(Number(mediaId)),
      extId,
      itemId: m.itemId,
    });
  }
  // Titles you watched or read recently that a source was matched to (opened from search, a party, a link…)
  // but never added to the library or given a preferred source: their new episodes / chapters count too.
  const recent = Date.now() - 60 * 24 * 3600_000;
  for (const h of s.history) {
    if (h.at < recent || !(h.mediaId > 0)) continue;
    const kind = h.kind === 'manga' ? 'manga' : 'anime';
    if ([...out.values()].some((t) => t.mediaId === h.mediaId)) continue;
    for (const extId of Object.keys(s.installed)) {
      if (isExtOff(s, extId)) continue;
      const m = findMapping(s.mappings, h.mediaId, extId, s.settings.audio, kind);
      if (!m) continue;
      out.set(`${h.mediaId}:${extId}`, { key: alKey(h.mediaId), mediaId: h.mediaId, kind: h.kind, title: h.title ?? m.title, cover: h.cover, extId, itemId: m.itemId });
      break;
    }
  }
  return [...out.values()];
}

let checking = false;
const updListeners = new Set<() => void>();
export const useCheckingUpdates = () =>
  useSyncExternalStore(
    (l) => (updListeners.add(l), () => updListeners.delete(l)),
    () => checking,
  );

/** Looks for new episodes / chapters on the sources of library titles. Returns the number of titles with new items. */
/**
 * Android: hands the titles you follow (and what was last seen of each) to the background check, which looks for
 * new episodes and chapters every few hours while Lumina is closed and posts a notification. Only extensions that
 * run natively (Aniyomi/Mihon APKs) can be asked then.
 */
export async function pushWatchList() {
  const api = window.lumina.watchList;
  if (!api) return;
  const s = getState();
  const known = s.knownCounts;
  const list = trackedTitles()
    .filter((t) => s.installed[t.extId]?.apk)
    .map((t) => {
      const ck = `${t.mediaId}:${t.extId}`;
      return { key: ck, id: t.extId, lang: s.installed[t.extId]?.lang, itemId: t.itemId, kind: t.kind, title: t.title, count: known[ck] ?? 0, latest: known[`${ck}#n`] ?? 0 };
    });
  const enabled = s.settings.autoCheckUpdates && list.length > 0;
  // The notification permission is asked once, the first time there is something to follow.
  const ask = enabled && !localStorage.getItem('lumina.notifAsked');
  if (ask) localStorage.setItem('lumina.notifAsked', '1');
  await api(list, enabled, ask).catch(() => {});
}

export async function checkLibraryUpdates(notify = true): Promise<number> {
  if (checking) return 0;
  checking = true;
  updListeners.forEach((l) => l());
  const found: UpdateItem[] = [];
  try {
    const list = trackedTitles();
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const t = list[next++];
        try {
          const items =
            t.kind === 'manga' ? await sourceChapters(t.extId, t.itemId) : await sourceEpisodes(t.extId, t.itemId);
          const count = items?.length ?? 0;
          const latest = Math.max(0, ...(items ?? []).map((x) => x.number));
          const ck = `${t.mediaId}:${t.extId}`;
          const known = getState().knownCounts;
          const prev = known[ck];
          // The newest number too: a source that drops old episodes (or replaces a placeholder) can add one
          // without the count going up.
          const prevLatest = known[`${ck}#n`];
          const more = prev !== undefined ? count - prev : 0;
          const newer = prevLatest !== undefined ? Math.floor(latest) - Math.floor(prevLatest) : 0;
          if (more > 0 || newer > 0) {
            found.push({ key: t.key, mediaId: t.mediaId, kind: t.kind, title: t.title, cover: t.cover, count: Math.max(more, newer), latest, extId: t.extId, itemId: t.itemId, at: Date.now() });
          }
          if (count > 0) setState('knownCounts', { ...getState().knownCounts, [ck]: count, [`${ck}#n`]: latest });
        } catch {
          /* source failed: logged in the extension log */
        }
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    if (found.length) {
      const keys = new Set(found.map((f) => `${f.mediaId}:${f.extId}`));
      setState('updates', [...found, ...getState().updates.filter((u) => !keys.has(`${u.mediaId}:${u.extId}`))].slice(0, 200));
      if (notify) {
        const text = found.length === 1 ? `${found[0].title}: ${found[0].count} new` : `${found.length} titles have new episodes or chapters`;
        toast(text, 'success');
        try {
          if ('Notification' in window && Notification.permission === 'granted') new Notification('Lumina', { body: text });
        } catch {
          /* notifications not available */
        }
      }
    }
    setState('lastUpdateCheck', Date.now());
    void pushWatchList();
  } finally {
    checking = false;
    updListeners.forEach((l) => l());
  }
  return found.length;
}

// ───────────── Backup / restore ─────────────
/** In pieces: handing a whole backup to one call overflows the stack from about 120 KB, and encrypted backups failed. */
const b64 = (u: Uint8Array) => {
  let bin = '';
  for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(bin);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password: string, salt: Uint8Array) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations: 250_000, hash: "SHA-256" },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Library, history, categories, repositories, extensions list, tracker links and settings. Never the AniList login. */
export async function createBackup(password?: string): Promise<string> {
  const s = getState();
  const data: Record<string, unknown> = {};
  for (const k of BACKUP_KEYS) data[k] = s[k];
  data.settings = { ...s.settings, pinHash: '' }; // a restored device sets its own PIN
  const payload = JSON.stringify(data);
  const head = { app: 'lumina', format: 2, createdAt: new Date().toISOString() };
  if (!password) return JSON.stringify({ ...head, encrypted: false, data }, null, 1);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(payload)));
  return JSON.stringify({ ...head, encrypted: true, kdf: 'PBKDF2-SHA256-250000', salt: b64(salt), iv: b64(iv), data: b64(ct) });
}

export function backupIsEncrypted(text: string) {
  try {
    return !!JSON.parse(text).encrypted;
  } catch {
    return false;
  }
}

export async function restoreBackup(text: string, password?: string): Promise<{ extensions: number }> {
  let file: any;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('That file is not a Lumina backup.');
  }
  if (file?.app !== 'lumina' || !file.data) throw new Error('That file is not a Lumina backup.');
  let data: Record<string, any>;
  if (file.encrypted) {
    if (!password) throw new Error('This backup is encrypted. Enter its password.');
    try {
      const key = await deriveKey(password, unb64(file.salt));
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(file.iv) as BufferSource }, key, unb64(file.data) as BufferSource);
      data = JSON.parse(new TextDecoder().decode(plain));
    } catch {
      throw new Error('Wrong password, or the backup is damaged.');
    }
  } else data = file.data;

  const keep = getState();
  for (const k of BACKUP_KEYS) {
    if (!(k in data) || k === 'installed') continue;
    if (k === 'settings') setState('settings', { ...keep.settings, ...data.settings, pinHash: keep.settings.pinHash });
    // What the backup doesn't have wasn't removed by you: your other devices keep theirs.
    else if (k === 'categories' || k === 'entryCategories') withoutStamps(() => setState(k, data[k]));
    // The diary only ever grows: what this device noted since the backup stays.
    else if (k === 'diary') setState('diary', mergeBy(keep.diary ?? {}, data.diary, pickDay) ?? keep.diary);
    else setState(k, data[k] as AppState[typeof k]);
  }
  // Reinstall the extensions (their code isn't in the backup).
  let n = 0;
  for (const meta of Object.values((data.installed ?? {}) as AppState['installed'])) {
    try {
      setState('installed', await window.lumina.ext.install(meta), false);
      n++;
    } catch (e: any) {
      toast(`Couldn't reinstall ${meta.name}: ${e.message}`, 'error');
    }
  }
  return { extensions: n };
}
