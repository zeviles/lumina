// Brings a Mihon, Tachiyomi or Aniyomi backup (.tachibk, .proto.gz) into Lumina: titles, categories, how far you were,
// and History. The file is a gzipped protobuf message; the field numbers are the ones those apps publish in
// data/backup/models. Nothing in Lumina is replaced: what is further along here stays.
import { gql, kindToType, mediaByIds, type Media } from './anilist';
import { alKey } from './library';
import { maybeGunzip } from './pbRepo';
import { namesOf, titleScore } from './titleMatch';
import { getState, setState, type Category, type HistoryItem, type LocalEntry, type MediaKind, type WatchPos } from '../state';

type Value = number | Uint8Array;
type Msg = Map<number, Value[]>;

const text = new TextDecoder();

/** One message, one level deep. Throws when the bytes aren't one. */
export function readMessage(b: Uint8Array): Msg {
  const out: Msg = new Map();
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let p = 0;
  const varint = () => {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < 10; i++) {
      if (p >= b.length) throw new Error('cut off');
      const x = b[p++];
      v += (x & 0x7f) * mul;
      mul *= 128;
      if (!(x & 0x80)) return v;
    }
    throw new Error('bad number');
  };
  while (p < b.length) {
    const tag = varint();
    const no = Math.floor(tag / 8);
    const wire = tag % 8;
    let v: Value;
    if (wire === 0) v = varint();
    else if (wire === 1) {
      if (p + 8 > b.length) throw new Error('cut off');
      v = view.getFloat64(p, true);
      p += 8;
    } else if (wire === 5) {
      if (p + 4 > b.length) throw new Error('cut off');
      v = view.getFloat32(p, true);
      p += 4;
    } else if (wire === 2) {
      const n = varint();
      if (p + n > b.length) throw new Error('cut off');
      v = b.subarray(p, p + n);
      p += n;
    } else throw new Error('not a backup');
    if (no < 1) throw new Error('not a backup');
    const list = out.get(no);
    if (list) list.push(v);
    else out.set(no, [v]);
  }
  return out;
}

const num = (m: Msg, no: number, none = 0) => {
  const v = m.get(no)?.at(-1);
  return typeof v === 'number' ? v : none;
};
const str = (m: Msg, no: number) => {
  const v = m.get(no)?.at(-1);
  return v instanceof Uint8Array ? text.decode(v) : '';
};
const subs = (m: Msg, no: number): Msg[] => (m.get(no) ?? []).flatMap((v) => (v instanceof Uint8Array ? [readMessage(v)] : []));
/** A list of numbers, written one by one or packed together. */
function nums(m: Msg, no: number): number[] {
  return (m.get(no) ?? []).flatMap((v) => {
    if (typeof v === 'number') return [v];
    const out: number[] = [];
    for (let i = 0, n = 0, mul = 1; i < v.length; i++) {
      n += (v[i] & 0x7f) * mul;
      mul *= 128;
      if (!(v[i] & 0x80)) (out.push(n), (n = 0), (mul = 1));
    }
    return out;
  });
}

export interface BackupTitle {
  kind: MediaKind;
  title: string;
  cover: string;
  /** In the library there (not only read once). */
  saved: boolean;
  added: number;
  categories: string[];
  /** The furthest chapter or episode finished. */
  done: number;
  last?: { number: number; at: number };
  /** Episodes stopped in the middle, seconds. */
  spots: { number: number; t: number; d: number }[];
  al?: number;
  mal?: number;
}
export interface BackupFile {
  titles: BackupTitle[];
  categories: string[];
}

function titleOf(m: Msg, kind: MediaKind, cats: Map<number, string>): BackupTitle {
  const numberOf = new Map<string, number>();
  const spots: BackupTitle['spots'] = [];
  let done = 0;
  for (const c of subs(m, 16)) {
    const n = num(c, 9);
    numberOf.set(str(c, 1), n);
    if (num(c, 4)) done = Math.max(done, n);
    else if (kind === 'anime' && num(c, 6) > 0 && num(c, 16) > 0) {
      // Aniyomi keeps both in milliseconds.
      spots.push({ number: n, t: num(c, 6) / 1000, d: num(c, 16) / 1000 });
    }
  }
  let last: BackupTitle['last'];
  for (const h of subs(m, 104)) {
    const at = num(h, 2);
    const n = numberOf.get(str(h, 1));
    if (n !== undefined && n > 0 && at > 0 && at > (last?.at ?? 0)) last = { number: n, at };
  }
  const out: BackupTitle = {
    kind,
    title: str(m, 3).trim(),
    cover: str(m, 9),
    saved: num(m, 100, 1) !== 0,
    added: num(m, 13),
    categories: nums(m, 17).flatMap((o) => cats.get(o) ?? []),
    done,
    last,
    spots,
  };
  for (const t of subs(m, 18)) {
    const id = num(t, 100) || num(t, 3);
    // 1 = MyAnimeList, 2 = AniList. A tracker may know more than the chapter list.
    if (num(t, 1) === 2 && id > 0) out.al = id;
    else if (num(t, 1) === 1 && id > 0) out.mal = id;
    out.done = Math.max(out.done, Math.floor(num(t, 6)));
  }
  return out;
}

export async function readMihonBackup(bytes: Uint8Array): Promise<BackupFile> {
  try {
    const root = readMessage(await maybeGunzip(bytes));
    const names = (no: number) => new Map(subs(root, no).map((c) => [num(c, 2), str(c, 1)] as const));
    // Aniyomi moved its anime lists from 501 / 502 to 3 / 4.
    const old = root.has(501) || root.has(500);
    const mangaCats = names(2);
    const animeCats = names(old ? 502 : 4);
    const titles = [
      ...subs(root, 1).map((m) => titleOf(m, 'manga', mangaCats)),
      ...subs(root, old ? 501 : 3).map((m) => titleOf(m, 'anime', animeCats)),
    ].filter((t) => t.title && (t.saved || t.done > 0 || t.last));
    if (!titles.length) throw new Error('empty');
    return { titles, categories: [...new Set([...mangaCats.values(), ...animeCats.values()])].filter(Boolean) };
  } catch {
    throw new Error("That file isn't a Mihon, Tachiyomi or Aniyomi backup, or there are no titles in it.");
  }
}

// ───────────── Finding them on AniList ─────────────
const NEEDED = 0.86;
const chunks = <T,>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/** The AniList title each one is; missing when none fits well enough. */
export async function matchBackup(titles: BackupTitle[], onStep: (done: number) => void, stopped: () => boolean): Promise<Map<BackupTitle, Media>> {
  const found = new Map<BackupTitle, Media>();
  let seen = 0;
  const step = (n: number) => onStep((seen += n));
  for (const kind of ['manga', 'anime'] as const) {
    const mine = titles.filter((t) => t.kind === kind);
    const known = mine.filter((t) => t.al || t.mal);
    for (const part of chunks(known, 30)) {
      if (stopped()) return found;
      const got = await mediaByIds({ kind, adult: 'all', ids: part.flatMap((t) => t.al ?? []), malIds: part.flatMap((t) => (t.al ? [] : (t.mal ?? []))) });
      for (const t of part) {
        const m = got.find((x) => (t.al ? x.id === t.al : x.idMal === t.mal));
        if (m) found.set(t, m);
      }
      step(part.filter((t) => found.has(t)).length);
    }
    const byName = mine.filter((t) => !found.has(t));
    for (const part of chunks(byName, 8)) {
      if (stopped()) return found;
      const q = `query (${part.map((_, i) => `$s${i}: String`).join(', ')}, $isAdult: Boolean) { ${part
        .map((_, i) => `t${i}: Page(perPage: 6) { media(search: $s${i}, type: ${kindToType(kind)}, isAdult: $isAdult) { id idMal type format status isAdult episodes chapters title { romaji english native userPreferred } synonyms coverImage { large } } }`)
        .join(' ')} }`;
      const got = await gql<Record<string, { media: Media[] }>>(q, { ...Object.fromEntries(part.map((t, i) => [`s${i}`, t.title])), isAdult: null });
      part.forEach((t, i) => {
        const best = (got[`t${i}`]?.media ?? [])
          .map((m) => ({ m, s: Math.max(0, ...namesOf(m).map((n) => titleScore(n, t.title))) - (m.format === 'NOVEL' ? 0.1 : 0) }))
          .sort((a, b) => b.s - a.s)[0];
        if (best && best.s >= NEEDED) found.set(t, best.m);
      });
      step(part.length);
    }
  }
  return found;
}

// ───────────── Into Lumina ─────────────
export interface Imported {
  added: number;
  already: number;
  progress: number;
  missing: BackupTitle[];
}

export function applyBackup(titles: BackupTitle[], found: Map<BackupTitle, Media>): Imported {
  const s = getState();
  const lib: Record<string, LocalEntry> = { ...s.localLibrary };
  const cats: Category[] = [...s.categories];
  const inCats = { ...s.entryCategories };
  const read = { ...s.readLocal };
  const seen = { ...s.watchLocal };
  const watch: Record<string, WatchPos> = { ...s.watch };
  const hist = new Map<string, HistoryItem>(s.history.map((h) => [h.key, h]));
  const out: Imported = { added: 0, already: 0, progress: 0, missing: [] };
  const catId = (name: string) => {
    let c = cats.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!c) cats.push((c = { id: Math.random().toString(36).slice(2, 10), name }));
    return c.id;
  };
  for (const t of titles) {
    const m = found.get(t);
    if (!m) {
      out.missing.push(t);
      continue;
    }
    const key = alKey(m.id);
    const title = m.title.english ?? m.title.userPreferred ?? m.title.romaji ?? t.title;
    const cover = m.coverImage.large ?? undefined;
    const total = t.kind === 'manga' ? m.chapters : m.episodes;
    const done = Math.floor(total ? Math.min(t.done, total) : t.done);
    if (t.saved) {
      if (lib[key]) out.already++;
      else {
        const list = total && done >= total ? 'COMPLETED' : done > 0 || t.last ? 'CURRENT' : 'PLANNING';
        lib[key] = { key, kind: t.kind, title, cover, mediaId: m.id, status: m.status ?? undefined, nsfw: m.isAdult, list, addedAt: t.added || Date.now() };
        out.added++;
      }
      const ids = t.categories.map(catId);
      if (ids.length) inCats[key] = [...new Set([...(inCats[key] ?? []), ...ids])];
    }
    const marks = t.kind === 'manga' ? read : seen;
    if (done > (marks[m.id] ?? 0)) {
      marks[m.id] = done;
      out.progress++;
    }
    for (const p of t.spots) watch[`${m.id}:${p.number}`] ??= { t: p.t, d: p.d, at: t.last?.at ?? Date.now() };
    const hk = `${m.id}:${t.kind}`;
    if (t.last && t.last.at > (hist.get(hk)?.at ?? 0)) hist.set(hk, { key: hk, mediaId: m.id, kind: t.kind, title, cover, number: t.last.number, at: Math.min(t.last.at, Date.now()) });
  }
  setState('localLibrary', lib);
  if (cats.length !== s.categories.length) setState('categories', cats);
  setState('entryCategories', inCats);
  setState('readLocal', read);
  setState('watchLocal', seen);
  setState('watch', watch);
  setState('history', [...hist.values()].sort((a, b) => b.at - a.at).slice(0, 300));
  return out;
}
