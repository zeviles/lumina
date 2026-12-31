// Settings → About → "Check Lumina": looks at everything that can go wrong and puts right what it can by itself.
import { callExt, clearSourceDown } from './extensions';
import { aniBreak, flushPendingSync, gql } from './anilist';
import { syncDevicesNow } from './devices';
import { getDownloadTasks, isPaused, isFailed, retryFailed } from './downloads';
import { autoUpdateExtensions } from './repos';
import { daysOf, recapList } from './recap';
import { getState, isExtOff } from '../state';
import type { ExtMeta } from '../types';
import { peekStory } from './seasons';
import { checkReminders, pushReminders, reminders } from './reminders';

export type CheckState = 'busy' | 'ok' | 'fixed' | 'warn' | 'bad';
export interface Check {
  id: string;
  name: string;
  state: CheckState;
  note: string;
}

const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<T>((_, no) => setTimeout(() => no(new Error('No answer')), ms))]);
const many = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const names = (l: string[]) => (l.length > 4 ? `${l.slice(0, 4).join(', ')} and ${l.length - 4} more` : l.join(', '));

/** One answer from a source: its first page, or a search where it has none. */
async function answers(e: ExtMeta): Promise<string> {
  clearSourceDown(e.id);
  try {
    const r = await within(callExt<{ items?: unknown[] } | unknown[]>(e.id, 'getPopular', [1]), 20_000);
    if ((Array.isArray(r) ? r : (r?.items ?? [])).length) return '';
  } catch (err: any) {
    if (!/not a function|not supported|no method/i.test(String(err?.message))) return String(err?.message ?? err);
  }
  return within(callExt(e.id, 'search', ['one', 1]), 20_000).then(() => '', (err) => String(err?.message ?? err));
}

/** Runs every check, telling `show` as each one starts and ends. */
export async function checkUp(show: (list: Check[]) => void) {
  const list: Check[] = [];
  const run = async (id: string, name: string, job: (note: (t: string) => void) => Promise<[CheckState, string]>) => {
    const c: Check = { id, name, state: 'busy', note: 'Checking…' };
    list.push(c);
    show([...list]);
    const put = (state: CheckState, note: string) => (Object.assign(c, { state, note }), show(list.map((x) => ({ ...x }))));
    try {
      const [state, note] = await job((t) => put('busy', t));
      put(state, note);
    } catch (e: any) {
      put('bad', String(e?.message ?? e));
    }
    return c.state;
  };

  await run('store', 'Saving on this device', async () => {
    // Written and read back, the way your place is.
    const mark = Date.now();
    await window.lumina.store.set('checkup', mark);
    if ((await window.lumina.store.getAll()).checkup !== mark) return ['bad', 'What Lumina saves isn’t kept. Restart it, and look whether the drive is full.'];
    const { free } = await window.lumina.dl.space();
    if (free > 0 && free < 1024 ** 3) return ['warn', `Saving works, but only ${Math.max(1, Math.round(free / 1024 ** 2))} MB are free on this device.`];
    if (getState().settings.incognito) return ['warn', 'Saving works, but Incognito is on: nothing you watch or read is kept.'];
    return ['ok', 'Your place, library and settings are being saved.'];
  });

  const net = await run('net', 'AniList', async () => {
    const t = performance.now();
    try {
      await within(gql('query { Media(id: 1) { id } }', {}, { useCache: false, priority: true }), 20_000);
    } catch (e: any) {
      if (navigator.onLine === false) return ['bad', 'This device is offline.'];
      if (aniBreak()) return ['warn', `Works, but it answers 30 questions a minute and you were quicker. Goes on by itself in ${aniBreak()} s.`];
      return ['bad', `Can’t be reached: ${e?.message ?? e}. Titles seen before still work.`];
    }
    const ms = Math.round(performance.now() - t);
    const waiting = getState().pendingSync.length;
    const sent = waiting && getState().auth ? await flushPendingSync() : 0;
    if (sent) return ['fixed', `Sent ${many(sent, 'change')} that ${sent === 1 ? 'was' : 'were'} waiting.`];
    if (ms > 4000) return ['warn', `Answers, but slowly (${(ms / 1000).toFixed(1)} s). Something else may be using your internet.`];
    return ['ok', getState().auth ? 'Connected and logged in.' : 'Connected. Log in to keep your lists there.'];
  });
  if (net === 'bad' && navigator.onLine === false) return;

  await run('sources', 'Sources', async (note) => {
    const s = getState();
    const all = Object.values(s.installed).filter((e) => !isExtOff(s, e.id) && (s.settings.showAdult || !e.nsfw));
    if (!all.length) return ['warn', 'No extensions yet. Add a repository under Extensions to watch and read.'];
    note('Looking for updates…');
    const { names: updated } = await autoUpdateExtensions().catch(() => ({ names: [] as string[] }));
    const broken: string[] = [];
    let done = 0;
    const queue = [...all];
    // A few at a time: on a phone each one is a site and a script engine.
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (let e = queue.shift(); e; e = queue.shift()) {
          if (await answers(getState().installed[e.id] ?? e)) broken.push(e.name);
          note(`${++done} of ${all.length} checked`);
        }
      }),
    );
    const up = updated.length ? ` Updated: ${names(updated)}.` : '';
    if (broken.length === all.length) return ['bad', `None of your ${many(all.length, 'source')} answers.${up}`];
    if (broken.length) return ['warn', `${all.length - broken.length} of ${all.length} work. Not answering: ${names(broken)}. Lumina uses the others.${up}`];
    return [updated.length ? 'fixed' : 'ok', `${all.length === 1 ? 'Your source works' : `All ${all.length} work`}.${up}`];
  });

  await run('stats', 'Stats and recaps', async () => {
    const days = daysOf(getState());
    const list = recapList(getState());
    if (!days.size) return ['ok', 'Nothing to count yet: they fill up as you watch and read.'];
    return ['ok', `${many(days.size, 'day')} counted, ${many(list.filter((r) => r.enough).length, 'recap')} ready.`];
  });

  await run('series', 'Series and reading order', async () => {
    // Worked out from what is on this device already, so it asks nobody.
    const ids = [...new Set(getState().history.map((h) => h.mediaId))].filter((id) => id > 0).slice(0, 40);
    const known = ids.map((id) => peekStory(id)).filter((s) => !!s);
    const more = known.filter((s) => s!.entries.length > 1).length;
    if (!known.length) return ['ok', 'Nothing started yet. The order is worked out for what you watch and read.'];
    return ['ok', `${many(known.length, 'title')} looked at, ${more} with more to watch or read in the same series.`];
  });

  await run('reminders', 'Reminders', async () => {
    const live = Object.values(reminders()).filter((r) => !r.out);
    if (!live.length) return ['ok', 'None set. “Remind me” is on titles that aren’t out yet or are airing.'];
    if (!(await pushReminders())) return ['warn', `${many(live.length, 'reminder')} set, but notifications are off for Lumina in Android's settings, so you only see them in the app.`];
    await checkReminders();
    return ['ok', `${many(live.length, 'reminder')} set.`];
  });

  await run('scenes', 'Scene search', async () => {
    // Asking how many are left isn't a search and costs none.
    const me = (await within(fetch('https://api.trace.moe/me').then((r) => r.json()), 12_000).catch(() => null)) as { quota?: number; quotaUsed?: number } | null;
    if (!me?.quota) return ['warn', 'The scene search doesn’t answer right now. Shared videos are still recognised by their text, comments and characters.'];
    const left = Math.max(0, me.quota - (me.quotaUsed ?? 0));
    if (!left) return ['warn', `Today's ${me.quota} free searches of your connection are used up. With a VPN on, everyone on it shares them. A second service stands in.`];
    return ['ok', `${left} of ${me.quota} free searches left today.`];
  });

  await run('devices', 'Sync between devices', async () => {
    if (getState().settings.incognito) return ['warn', 'Paused while Incognito is on.'];
    return (await syncDevicesNow()) ? ['ok', 'Connected, and up to date.'] : ['warn', 'The sync servers don’t answer right now. Lumina keeps trying.'];
  });

  const failed = getDownloadTasks().filter((t) => isFailed(t) && !isPaused(t));
  if (failed.length)
    await run('downloads', 'Downloads', async () => {
      const r = await retryFailed(undefined, true);
      if (r.failed) return ['warn', `${many(r.failed, 'download')} can’t be started again: ${r.errors[0] ?? 'unknown reason'}`];
      return ['fixed', `Started ${many(r.ok, 'failed download')} again.`];
    });
}
