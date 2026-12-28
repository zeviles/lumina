// A tiny IndexedDB key-value store (no dependency): used to keep AniList answers between app starts.
const DB = 'lumina-cache';
const STORE = 'kv';
let dbp: Promise<IDBDatabase> | null = null;
function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => r.result.createObjectStore(STORE);
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    dbp.catch(() => (dbp = null));
  }
  return dbp;
}
export async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const d = await db();
    return await new Promise<T | undefined>((res) => {
      const r = d.transaction(STORE).objectStore(STORE).get(key);
      r.onsuccess = () => res(r.result as T | undefined);
      r.onerror = () => res(undefined);
    });
  } catch {
    return undefined;
  }
}
export async function idbSet(key: string, value: unknown) {
  try {
    const d = await db();
    d.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key);
  } catch {
    /* private mode / full: the memory cache still works */
  }
}
/** Drops entries older than `maxAge` (run now and then). */
export async function idbPrune(maxAge: number) {
  try {
    const d = await db();
    const os = d.transaction(STORE, 'readwrite').objectStore(STORE);
    const req = os.openCursor();
    const cut = Date.now() - maxAge;
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      if (!(c.value?.at > cut)) c.delete();
      c.continue();
    };
  } catch {
    /* ignore */
  }
}
/** Forgets AniList's answers (their keys are the question as JSON). Your own subtitle files and the rest stay. */
export async function idbClear() {
  try {
    const d = await db();
    d.transaction(STORE, 'readwrite').objectStore(STORE).delete(IDBKeyRange.bound('[', '[\uffff'));
  } catch {
    /* ignore */
  }
}
