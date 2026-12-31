// "Remind me": says when a title comes out, or when an airing show has its next episode. The list is a setting, so it is
// the same on all your devices. One question to AniList covers every reminder, a few times a day; when the hour is
// known, the clock does it. On Android a background job does the same while Lumina is closed (ReminderWorker.java).
import { gql, titleOf, type Media } from './anilist';
import { navigate } from '../nav';
import { getState, setState, updateSettings, type MediaKind } from '../state';
import { toast } from './toast';

export interface Reminder {
  kind: MediaKind;
  title: string;
  cover?: string;
  /** When it was asked for. */
  at: number;
  /** out: once, when it comes out. each: every new episode, until the show is over. */
  what: 'out' | 'each';
  /** When it (or episode `ep`) comes out, in ms, as far as it's known. */
  due?: number;
  /** Only the day is known, not the hour. */
  day?: boolean;
  ep?: number;
  /** Said, then: it stays in the list for a while as "Out now". */
  out?: number;
}
type When = Pick<Media, 'status' | 'startDate' | 'nextAiringEpisode'>;
const HOUR = 3600_000;
const FIELDS = 'id type status episodes isAdult title { romaji english native userPreferred } coverImage { large } startDate { year month day } nextAiringEpisode { episode airingAt }';

/** When something that isn't out yet comes: the hour, the day, or only a rough "2027". */
export function comingOf(m: When): { due?: number; day?: boolean; text: string } {
  const ep = m.nextAiringEpisode;
  if (ep) return { due: ep.airingAt * 1000, text: new Date(ep.airingAt * 1000).toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' }) };
  const d = m.startDate;
  if (d?.year && d.month && d.day) {
    // Nine in the morning of that day: early enough to matter, late enough to be true in most places.
    const at = new Date(d.year, d.month - 1, d.day, 9);
    return { due: at.getTime(), day: true, text: at.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) };
  }
  if (d?.year && d.month) return { text: new Date(d.year, d.month - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' }) };
  return { text: d?.year ? String(d.year) : '' };
}
/** Not out yet, so there is nothing to look for on any source. A date that has passed counts more than a status nobody has updated. */
export function notOut(m: When): boolean {
  if (m.status !== 'NOT_YET_RELEASED') return false;
  const { due } = comingOf(m);
  return !due || due > Date.now();
}
/** "in 3 days", "tomorrow", "in 5 hours". */
export function inWords(due: number, day?: boolean): string {
  const now = new Date();
  const days = Math.round((new Date(due).setHours(0, 0, 0, 0) - now.setHours(0, 0, 0, 0)) / 864e5);
  if (days <= 0 && day) return 'today';
  const h = (due - Date.now()) / HOUR;
  if (h <= 0) return 'now';
  if (h < 1) return `in ${Math.max(1, Math.round(h * 60))} min`;
  if (days <= 0 || h < 12) return `in ${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`;
  return days === 1 ? 'tomorrow' : days < 60 ? `in ${days} days` : `in ${Math.round(days / 30.4)} months`;
}

export const reminders = () => getState().settings.reminders ?? {};
const put = (all: Record<number, Reminder>) => {
  updateSettings({ reminders: all });
  void pushReminders();
  plan();
};
export function setReminder(m: Pick<Media, 'id' | 'type' | 'title' | 'coverImage'> & When, on: boolean): void {
  const all = { ...reminders() };
  if (!on) delete all[m.id];
  else {
    const soon = m.status === 'NOT_YET_RELEASED';
    const c = comingOf(m);
    all[m.id] = { kind: m.type === 'MANGA' ? 'manga' : 'anime', title: titleOf(m), cover: m.coverImage.large ?? undefined, at: Date.now(), what: soon ? 'out' : 'each', due: c.due && c.due > Date.now() ? c.due : undefined, day: c.day, ep: m.nextAiringEpisode?.episode };
  }
  updateSettings({ reminders: all });
  void pushReminders(on);
  plan();
  if (on && window.lumina.platform !== 'android' && 'Notification' in window && Notification.permission === 'default') void Notification.requestPermission().catch(() => {});
}

/** Hands them to Android, which looks while Lumina is closed. `ask`: you just asked for one, so its question about notifications fits now. */
export async function pushReminders(ask = false): Promise<boolean> {
  const api = window.lumina.setReminders;
  if (!api) return true;
  const list = Object.entries(reminders()).filter(([, r]) => !r.out).map(([id, r]) => ({ id: Number(id), title: r.title, what: r.what, due: r.due ?? 0, ep: r.ep ?? 0, manga: r.kind === 'manga' }));
  return api(list, ask).catch(() => true);
}

function say(id: number, text: string) {
  toast(text, 'success', { label: 'Open', run: () => navigate({ name: 'anime', id }) });
  if (document.visibilityState === 'visible' && document.hasFocus()) return;
  if (window.lumina.tell) return void window.lumina.tell('Lumina', text, id).catch(() => {});
}

let busy = false;
/** Kept until a look has worked, also when the first ones fail without a connection. */
const said = new Set<string>();
let clock: ReturnType<typeof setTimeout> | undefined;
/** Known hours don't wait for the next look. */
function plan() {
  clearTimeout(clock);
  const next = Math.min(...Object.values(reminders()).flatMap((r) => (r.due && !r.out && r.due > Date.now() - 6 * HOUR ? [r.due] : [])));
  // A minute after it: AniList needs a moment as well. Far away ones wait for the regular look.
  if (Number.isFinite(next) && next - Date.now() < 26 * HOUR) clock = setTimeout(() => void checkReminders(), Math.max(10 * 60_000 * Number(next < Date.now()), next - Date.now() + 60_000));
}

/** What a fresh look says about one reminder: the reminder as it is now, and what to tell you. */
export function judge(r: Reminder, m: Pick<Media, 'status' | 'startDate' | 'nextAiringEpisode' | 'episodes'>, now = Date.now()): { r: Reminder; say?: string } {
  const c = comingOf(m);
  const later = { due: c.due && c.due > now ? c.due : undefined, day: c.day || undefined, ep: m.nextAiringEpisode?.episode };
  if (m.status === 'CANCELLED') return { r: { ...r, out: now }, say: `${r.title} was cancelled` };
  if (r.what === 'out') {
    if (m.status !== 'NOT_YET_RELEASED' || (c.due && c.due <= now)) return { r: { ...r, ...later, out: now }, say: `${r.title} is out now` };
    // The day is worth knowing too, the first time there is one.
    return { r: { ...r, ...later }, say: !r.due && later.due ? `${r.title} has a date: ${c.text}` : undefined };
  }
  const passed = !!r.ep && (later.ep ? later.ep > r.ep : m.status === 'FINISHED' || (!!r.due && r.due <= now));
  if (m.status === 'FINISHED') return { r: { ...r, ...later, out: now }, say: passed ? `The last episode of ${r.title} is out` : undefined };
  const got = later.ep && r.ep && later.ep - 1 > r.ep ? `Episodes ${r.ep} to ${later.ep - 1} of ${r.title} are out` : `Episode ${r.ep} of ${r.title} is out`;
  return { r: { ...r, ...later, ep: later.ep ?? (passed ? undefined : r.ep) }, say: passed ? got : undefined };
}

export async function checkReminders(): Promise<void> {
  const all = reminders();
  const ids = Object.keys(all).map(Number).filter((id) => !all[id].out);
  const now = Date.now();
  const old = Object.keys(all).map(Number).filter((id) => all[id].out && all[id].out! < now - 14 * 24 * HOUR);
  if (busy || (!ids.length && !old.length)) return;
  // Android may have said some of them while Lumina was closed: those are never said twice.
  for (const k of await (window.lumina.takeReminded?.() ?? Promise.resolve([])).catch(() => [])) said.add(k);
  const due = ids.some((id) => all[id].due && all[id].due! <= now);
  if (!old.length && !due && !said.size && now - (getState().remindersAt ?? 0) < 5 * HOUR) return plan();
  if (navigator.onLine === false) return;
  busy = true;
  try {
    const rows: Media[] = [];
    for (let i = 0; i < ids.length; i += 50) rows.push(...(await gql<{ Page: { media: Media[] } }>(`query ($ids: [Int]) { Page(perPage: 50) { media(id_in: $ids) { ${FIELDS} } } }`, { ids: ids.slice(i, i + 50) }, { useCache: false })).Page.media);
    const next = { ...reminders() };
    for (const id of old) delete next[id];
    for (const m of rows) {
      const r = next[m.id];
      if (!r || r.out) continue;
      const j = judge({ ...r, title: titleOf(m) || r.title }, m);
      next[m.id] = j.r;
      if (j.say && !said.has(`${m.id}:${r.what === 'out' ? (j.r.out ? 'out' : 'date') : (r.ep ?? 0)}`)) say(m.id, j.say);
    }
    said.clear();
    setState('remindersAt', Date.now());
    if (JSON.stringify(next) !== JSON.stringify(reminders())) put(next);
  } catch {
    /* AniList is busy or can't be reached: the next look */
  } finally {
    busy = false;
    plan();
  }
}
