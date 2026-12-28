// Sorts titles into the categories you already made, going by the category's name: "Manhwa", "Isekai anime",
// "Horror & thriller", "Finished movies", "2024"… Nothing is created, renamed or removed, only added to, and a
// title you take out of a category by hand isn't put back automatically.
import { fetchCustomLists, mediaByIds, saveEntry, titleOf, type LibraryEntry, type ListStatus, type Media } from './anilist';
import { getState, setState, type LocalEntry, type MediaKind } from '../state';

/** What is known about a title. */
interface Facts {
  key: string;
  title: string;
  kind: MediaKind;
  media?: Media;
  list?: ListStatus;
  status?: string;
  adult: boolean;
  /** Genres and fitting tags, normalized. */
  words: Set<string>;
}
type Test = (f: Facts) => boolean;

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ'’]/g, '')
    .replace(/[^\p{L}\p{N}+]+/gu, ' ')
    .trim();

const any =
  (...w: string[]): Test =>
  (f) =>
    w.some((x) => f.words.has(x));
const format =
  (...x: string[]): Test =>
  (f) =>
    !!f.media?.format && x.includes(f.media.format);
const from =
  (kind: MediaKind, ...c: string[]): Test =>
  (f) =>
    f.kind === kind && !!f.media?.countryOfOrigin && c.includes(f.media.countryOfOrigin);
const status =
  (s: string): Test =>
  (f) =>
    (f.media?.status ?? f.status) === s;
const inList =
  (...l: ListStatus[]): Test =>
  (f) =>
    !!f.list && l.includes(f.list);

const WORDS: Record<string, Test> = {
  anime: (f) => f.kind === 'anime',
  manhwa: from('manga', 'KR'),
  webtoon: from('manga', 'KR'),
  korean: (f) => f.media?.countryOfOrigin === 'KR',
  manhua: from('manga', 'CN', 'TW', 'HK'),
  donghua: from('anime', 'CN', 'TW', 'HK'),
  chinese: (f) => ['CN', 'TW', 'HK'].includes(f.media?.countryOfOrigin ?? ''),
  manga: (f) => f.kind === 'manga' && f.media?.format !== 'NOVEL' && (f.media?.countryOfOrigin ?? 'JP') === 'JP',
  japanese: (f) => f.media?.countryOfOrigin === 'JP',
  novel: format('NOVEL'),
  'light novel': format('NOVEL'),
  ln: format('NOVEL'),
  'one shot': format('ONE_SHOT'),
  oneshot: format('ONE_SHOT'),
  movie: format('MOVIE'),
  film: format('MOVIE'),
  'anime movie': format('MOVIE'),
  ova: format('OVA'),
  ona: format('ONA'),
  special: format('SPECIAL'),
  tv: format('TV', 'TV_SHORT'),
  'tv show': format('TV', 'TV_SHORT'),
  'tv series': format('TV', 'TV_SHORT'),
  'music video': format('MUSIC'),
  airing: status('RELEASING'),
  ongoing: status('RELEASING'),
  releasing: status('RELEASING'),
  publishing: status('RELEASING'),
  finished: status('FINISHED'),
  ended: status('FINISHED'),
  hiatus: status('HIATUS'),
  'on hiatus': status('HIATUS'),
  upcoming: status('NOT_YET_RELEASED'),
  'not yet released': status('NOT_YET_RELEASED'),
  cancelled: status('CANCELLED'),
  completed: inList('COMPLETED'),
  watched: inList('COMPLETED'),
  watching: inList('CURRENT', 'REPEATING'),
  reading: inList('CURRENT', 'REPEATING'),
  dropped: inList('DROPPED'),
  paused: inList('PAUSED'),
  'on hold': inList('PAUSED'),
  planning: inList('PLANNING'),
  'plan to watch': inList('PLANNING'),
  'plan to read': inList('PLANNING'),
  'watch later': inList('PLANNING'),
  'read later': inList('PLANNING'),
  hentai: any('hentai'),
  adult: (f) => f.adult,
  nsfw: (f) => f.adult,
  '18+': (f) => f.adult,
  'top rated': (f) => (f.media?.averageScore ?? 0) >= 80,
  'highly rated': (f) => (f.media?.averageScore ?? 0) >= 80,
  romcom: (f) => f.words.has('romance') && f.words.has('comedy'),
  'rom com': (f) => f.words.has('romance') && f.words.has('comedy'),
  'romantic comedy': (f) => f.words.has('romance') && f.words.has('comedy'),
  love: any('romance'),
  romantic: any('romance'),
  funny: any('comedy'),
  scary: any('horror'),
  spooky: any('horror'),
  scifi: any('sci fi'),
  'science fiction': any('sci fi'),
  sol: any('slice of life'),
  sad: any('tragedy'),
  tragic: any('tragedy'),
  bl: any('boys love'),
  yaoi: any('boys love'),
  gl: any('yuri'),
  'girls love': any('yuri'),
  harem: any('female harem', 'male harem', 'mixed gender harem'),
  murim: any('martial arts', 'wuxia', 'cultivation'),
  wuxia: any('wuxia', 'cultivation'),
  robot: any('mecha', 'robots'),
  magic: any('magic', 'mahou shoujo'),
  'magical girl': any('mahou shoujo'),
  mahou: any('mahou shoujo'),
  idol: any('idol'),
  game: any('video games', 'virtual world'),
  gaming: any('video games', 'virtual world'),
  reincarnation: any('reincarnation'),
  regression: any('time loop', 'time manipulation'),
  villainess: any('villainess'),
  battle: any('action'),
  fighting: any('action', 'martial arts'),
  sport: any('sports'),
  school: any('school', 'school club'),
  historical: any('historical'),
  psychological: any('psychological'),
};
/** Genres and the tags people name categories after. Checked as they are ("isekai", "slice of life"…). */
const KNOWN = new Set(
  ('action,adventure,comedy,drama,ecchi,fantasy,horror,mahou shoujo,mecha,music,mystery,psychological,romance,sci fi,slice of life,sports,supernatural,thriller,' +
    'isekai,shounen,shoujo,seinen,josei,kids,yuri,boys love,tragedy,revenge,martial arts,cultivation,vampire,zombie,demons,dragons,ghost,gods,military,war,samurai,ninja,police,detective,crime,' +
    'survival,post apocalyptic,dystopian,cyberpunk,steampunk,space,time travel,time loop,reincarnation,villainess,super power,superhero,urban fantasy,dungeon,school,historical,food,iyashikei,' +
    'coming of age,found family,workplace,idol,band,football,basketball,volleyball,baseball,boxing,swordplay,gore,memory manipulation,virtual world,video games,assassins,pirates,medicine,parody,' +
    'anti hero,tsundere,yandere,kuudere,family life,travel,robots,monster girl,monster boy,magic,witch,wuxia,cute girls doing cute things,love triangle,gambling,philosophy,delinquents').split(','),
);
/** Words that don't narrow anything down. */
const FILLER = new Set('my the a an of to in best good great nice cool list lists series show shows title titles stuff things collection all only genre type currently'.split(' '));

/** A word or phrase as a test, singular or plural. */
function wordTest(p: string): Test | null {
  for (const w of [p, p.replace(/ies$/, 'y'), p.replace(/es$/, ''), p.replace(/s$/, '')]) {
    if (Object.hasOwn(WORDS, w)) return WORDS[w];
    if (KNOWN.has(w)) return any(w);
  }
  if (/^(19|20)\d\d$/.test(p)) return (f) => (f.media?.seasonYear || f.media?.startDate?.year) === Number(p);
  const dec = /^(?:(19|20)?(\d)0)s$/.exec(p);
  if (dec) {
    const start = Number((dec[1] ?? (Number(dec[2]) >= 5 ? '19' : '20')) + dec[2] + '0');
    return (f) => {
      const y = f.media?.seasonYear || f.media?.startDate?.year || 0;
      return y >= start && y < start + 10;
    };
  }
  return null;
}
/** "Isekai anime": every part has to fit. Null when a word isn't understood (then nothing is guessed). */
function allOf(text: string): Test | null {
  const words = norm(text).split(' ').filter(Boolean);
  const tests: Test[] = [];
  for (let i = 0; i < words.length; ) {
    let hit = 0;
    for (let n = Math.min(5, words.length - i); n > 0 && !hit; n--) {
      const t = wordTest(words.slice(i, i + n).join(' '));
      if (t) (tests.push(t), (hit = n));
    }
    if (!hit && !FILLER.has(words[i])) return null;
    i += hit || 1;
  }
  return tests.length ? (f) => tests.every((t) => t(f)) : null;
}
/** What a category's name asks for, or null when it can't be told ("Favourites", "Watch with Sam"). */
export function categoryRule(name: string): Test | null {
  const whole = allOf(name);
  if (whole) return whole;
  // "Horror & thriller", "BL / GL": any part fits.
  const parts = name.split(/\s*(?:[&,/|+]|\band\b|\bor\b)\s*/i).filter((p) => norm(p));
  if (parts.length < 2) return null;
  const tests = parts.map(allOf);
  return tests.every(Boolean) ? (f) => tests.some((t) => t!(f)) : null;
}

function factsOf(key: string, media: Media | undefined, entry?: LibraryEntry, local?: LocalEntry): Facts {
  return {
    key,
    title: media ? titleOf(media) : local?.title ?? '',
    kind: media?.type ? (media.type === 'MANGA' ? 'manga' : 'anime') : local?.kind ?? 'anime',
    media,
    list: entry?.status ?? local?.list,
    status: local?.status,
    adult: !!(media?.isAdult ?? local?.nsfw),
    // A tag most people didn't agree on says little about a title.
    words: new Set([...(media?.genres ?? []), ...(media?.tags ?? []).filter((t) => (t.rank ?? 100) >= 55).map((t) => t.name)].map(norm)),
  };
}

export interface SortPlan {
  /** A category on this device, or an AniList custom list. */
  cats: { id: string; name: string; aniList: boolean; add: { key: string; title: string }[] }[];
  /** Categories whose name says nothing to go by. */
  unclear: string[];
  entries: Map<string, LibraryEntry>;
}
const DONE_KEY = 'lumina.autoSorted.v1';
/** Where each title was put before: automatic sorting doesn't do it twice, so taking one out sticks. */
function doneBefore(): Record<string, string[]> {
  try {
    return JSON.parse(localStorage.getItem(DONE_KEY) ?? '{}') ?? {};
  } catch {
    return {};
  }
}

/** Works out what would go where. `auto` leaves out everything that was sorted before. */
export async function planSort(kind: MediaKind, entries: LibraryEntry[], auto = false): Promise<SortPlan> {
  const s = getState();
  const byKey = new Map(entries.map((e) => [`al:${e.media.id}`, e]));
  const local = Object.values(s.localLibrary).filter((e) => e.kind === kind);
  const lists = s.auth ? await fetchCustomLists(kind).catch(() => []) : [];
  // Hidden (PIN) categories hide their titles everywhere: never filled on their own.
  const cats = [...s.categories.filter((c) => !c.hidden).map((c) => ({ id: c.id, name: c.name, aniList: false })), ...lists.map((name) => ({ id: name, name, aniList: true }))];
  const plan: SortPlan = { cats: [], unclear: [], entries: byKey };
  const rules = cats.map((c) => ({ ...c, rule: categoryRule(c.name) }));
  plan.unclear = [...new Set(rules.filter((r) => !r.rule).map((r) => r.name))];
  if (!rules.some((r) => r.rule)) return plan;

  // Titles only on this device: their genres come from AniList (30 at a time).
  const need = local.filter((e) => e.mediaId > 0 && !byKey.has(e.key)).map((e) => e.mediaId);
  const media = new Map<number, Media>();
  for (let i = 0; i < need.length; i += 30) for (const m of await mediaByIds({ kind, ids: need.slice(i, i + 30) })) media.set(m.id, m);
  const facts = [
    ...entries.map((e) => factsOf(`al:${e.media.id}`, e.media, e, s.localLibrary[`al:${e.media.id}`])),
    ...local.filter((e) => !byKey.has(e.key)).map((e) => factsOf(e.key, media.get(e.mediaId), undefined, e)),
  ];
  const before = auto ? doneBefore() : {};
  for (const r of rules) {
    if (!r.rule) continue;
    const add = facts.filter((f) => {
      if (before[f.key]?.includes(r.id) || !r.rule!(f)) return false;
      return r.aniList ? byKey.has(f.key) && !byKey.get(f.key)!.lists.includes(r.name) : !(getState().entryCategories[f.key] ?? []).includes(r.id);
    });
    plan.cats.push({ id: r.id, name: r.name, aniList: r.aniList, add: add.map((f) => ({ key: f.key, title: f.title })) });
  }
  return plan;
}

/** Carries out a plan. AniList lists are saved one title at a time (its request limit sets the pace). */
export async function applySort(plan: SortPlan, onProgress?: (done: number, of: number) => void): Promise<number> {
  const done = doneBefore();
  const mark = (key: string, id: string) => (done[key] = [...new Set([...(done[key] ?? []), id])]);
  const ec = { ...getState().entryCategories };
  const placed = new Set<string>();
  const remote = new Map<string, string[]>();
  for (const c of plan.cats)
    for (const { key } of c.add) {
      if (c.aniList) remote.set(key, [...(remote.get(key) ?? []), c.name]);
      else {
        ec[key] = [...new Set([...(ec[key] ?? []), c.id])];
        mark(key, c.id);
        placed.add(key);
      }
    }
  if (placed.size) setState('entryCategories', ec);
  const save = () => {
    try {
      localStorage.setItem(DONE_KEY, JSON.stringify(done));
    } catch {
      /* storage full */
    }
  };
  save();
  let n = 0;
  for (const [key, names] of remote) {
    const e = plan.entries.get(key)!;
    await saveEntry(e.media.id, { customLists: [...new Set([...e.lists, ...names])] }, e.media.mediaListEntry ?? null);
    e.lists = [...new Set([...e.lists, ...names])];
    for (const name of names) mark(key, name);
    placed.add(key);
    save();
    onProgress?.(++n, remote.size);
  }
  return placed.size;
}

let running = false;
/** Automatic sorting (a setting): new titles only. Quiet, and never two at once. */
export async function autoSort(kind: MediaKind, entries: LibraryEntry[]): Promise<number> {
  if (running || !getState().settings.autoCategories) return 0;
  running = true;
  try {
    return await applySort(await planSort(kind, entries, true));
  } catch {
    return 0; // offline or AniList busy: next time
  } finally {
    running = false;
  }
}
