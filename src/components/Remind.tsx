// "Remind me", the panel a title gets while it isn't out yet (instead of a search that can't find anything), and the
// hint that a season has others before it.
import { useEffect, useState, type ReactNode } from 'react';
import { isManga, peekMedia, titleOf, unitCount, type Media, type MediaDetail } from '../lib/anilist';
import { comingOf, inWords, setReminder } from '../lib/reminders';
import type { Story } from '../lib/seasons';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { worldOf } from '../lib/world';
import { carryOn, navigate } from '../nav';
import { updateSettings, useAppState, watchedUpTo, type AppState } from '../state';
import { IBell, ICheck, INext } from './icons';

export function RemindButton({ media, small, primary }: { media: Media; small?: boolean; primary?: boolean }) {
  const r = useAppState((s) => s.settings.reminders?.[media.id]);
  const on = !!r && !r.out;
  const soon = media.status === 'NOT_YET_RELEASED';
  return (
    <button
      className={cx('btn', small && 'sm', primary && !on ? 'primary' : 'glass', on && 'on')}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        setReminder(media, !on);
        toast(on ? 'Reminder removed' : soon ? `You'll hear from Lumina when ${titleOf(media)} is out` : "You'll hear about every new episode", on ? 'info' : 'success');
      }}
    >
      {on ? <ICheck size={small ? 14 : 16} /> : <IBell size={small ? 14 : 16} />} {on ? 'Reminder set' : 'Remind me'}
    </button>
  );
}

/** How far you are in another title of a series, from this device and AniList's list. */
function begun(s: AppState, id: number, manga: boolean): 'no' | 'some' | 'done' {
  const m = peekMedia(id);
  const n = Math.max(m?.mediaListEntry?.progress ?? 0, manga ? (s.readLocal[id] ?? 0) : watchedUpTo(s, id));
  if (m?.mediaListEntry?.status === 'COMPLETED' || (n > 0 && !!m && n >= (unitCount(m) ?? Infinity))) return 'done';
  return n > 0 || s.history.some((h) => h.mediaId === id) ? 'some' : 'no';
}

/** Again every minute, while something counts down. */
function useMinute() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
}

/** In place of the episodes: when it comes, a reminder, and what there is until then. */
export function ComingSoon({ media, story, onSearch }: { media: MediaDetail; story: Story | null; onSearch: () => void }) {
  useMinute();
  const c = comingOf(media);
  const manga = isManga(media);
  const world = worldOf(story, media.id, { related: media.relations?.edges });
  const ready = world.filter((x) => x.media.status !== 'NOT_YET_RELEASED' && x.media.format !== 'NOVEL');
  // The first part before it that you haven't been through, and the same story in its other form.
  const app = useAppState((s) => s);
  const at = story?.entries.findIndex((e) => e.id === media.id) ?? -1;
  const before = at > 0 ? story!.entries.slice(0, at).find((e) => e.main && !e.isAdult && e.status !== 'NOT_YET_RELEASED' && begun(app, e.id, manga) !== 'done') : undefined;
  const other = ready.find((x) => x.group === (manga ? 'anime' : 'comic'));
  return (
    <section className="coming glass" aria-label="Not out yet">
      <span className="coming-bell" aria-hidden><IBell size={26} /></span>
      <div className="coming-text">
        <h3>{c.due ? `Out ${inWords(c.due, c.day)}` : 'Not out yet'}</h3>
        <p className="muted">
          {c.text ? `${c.due ? '' : 'Expected '}${c.text}.` : "There's no date yet."} There's nothing to look for on your sources until then{c.due ? '.' : ', and Lumina tells you when a date is known.'}
        </p>
        <div className="row-actions">
          <RemindButton media={media} primary />
          {before && <button className="btn glass" onClick={() => navigate({ name: 'anime', id: before.id })}><INext size={15} /> Until then: {before.kind === 'season' ? before.label : before.title}</button>}
          {other && <button className="btn glass" onClick={() => navigate({ name: 'anime', id: other.media.id })}>{manga ? 'Watch the anime' : `Read the ${other.label.toLowerCase()}`}</button>}
          <button className="btn ghost" onClick={onSearch}>Search my sources anyway</button>
        </div>
      </div>
    </section>
  );
}

/** A light novel: nothing Lumina plays or shows, but often there's a comic or an anime of it. */
export function NovelNote({ media, story }: { media: MediaDetail; story: Story | null }) {
  const world = worldOf(story, media.id, { related: media.relations?.edges }).filter((x) => x.media.status !== 'NOT_YET_RELEASED');
  const comic = world.find((x) => x.group === 'comic' || (x.group === 'story' && isManga(x.media) && x.media.format !== 'NOVEL'));
  const anime = world.find((x) => x.media.type === 'ANIME' && x.group !== 'cross');
  return (
    <section className="coming glass">
      <div className="coming-text">
        <h3>This one is a novel</h3>
        <p className="muted">Lumina plays anime and shows comics, so it doesn't look for it on your sources.{comic || anime ? ' The same story is here in another form:' : ''}</p>
        <div className="row-actions">
          {[comic, anime].map((x) => x && <button key={x.media.id} className="btn glass" onClick={() => navigate({ name: 'anime', id: x.media.id })}>{x === anime ? 'Watch the anime' : `Read the ${x.label.toLowerCase()}`}</button>)}
        </div>
      </div>
    </section>
  );
}

/** Opened in the middle of a series you haven't begun: says so once, with the way to its start. */
export function StartHere({ story, media, progress }: { story: Story | null; media: Media; progress: number }) {
  const app = useAppState((s) => s);
  if (!story || progress > 0 || media.mediaListEntry?.status === 'COMPLETED' || app.settings.startHints?.[media.id]) return null;
  const manga = isManga(media);
  const main = story.entries.filter((e) => e.main && !e.isAdult);
  const at = main.findIndex((e) => e.id === media.id);
  // One shots and shorts in front of the first real part don't count as "before this".
  const before = main.slice(0, Math.max(0, at)).filter((e) => e.kind === 'season');
  if (!before.length || before.some((e) => begun(app, e.id, manga) !== 'no')) return null;
  const first = before[0];
  const hide = () => {
    const all = { ...app.settings.startHints, [media.id]: Date.now() };
    updateSettings({ startHints: Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 100)) });
  };
  const box = (text: ReactNode) => <div className="start-hint glass">{text}</div>;
  return box(
    <>
      <span>{before.length === 1 ? 'There is one part' : `There are ${before.length} parts`} before this one, and you haven't {manga ? 'read' : 'seen'} {before.length === 1 ? 'it' : 'any of them'} here yet.</span>
      <button className="btn sm primary" onClick={() => carryOn(first.id)}>Start with {first.label === 'Main story' ? first.title : first.label}</button>
      <button className="btn sm ghost" onClick={hide}>I know, thanks</button>
    </>,
  );
}
