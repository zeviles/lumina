import { SourceImg } from './Cover';
import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchMedia, peekMedia, titleOf } from '../lib/anilist';
import { nextInStory, peekStory, storyOf, type Kin, type Season, type Story, type StoryEntry } from '../lib/seasons';
import { looseTie } from '../lib/story';
import { cx } from '../lib/util';
import { navigate } from '../nav';
import { useAppState, watchedUpTo } from '../state';
import { formName } from '../lib/world';
import { ICheck, INext } from './icons';
import { RowScroller } from './Row';
import { Segmented } from './ui';

/** The series a title belongs to, kept up to date: seasons, and everything in watch order. */
export function useStory(id: number): Story | null {
  const lang = useAppState((s) => s.settings.titleLang);
  const [got, setGot] = useState<{ id: number; lang: string; story: Story | null } | null>(null);
  useEffect(() => {
    let alive = true;
    const set = (story: Story | null) => alive && setGot({ id, lang, story });
    let tries = 0;
    let timer = 0;
    // Offline or AniList busy: asked again a few times, and whenever the connection comes back.
    const ask = () =>
      storyOf(id, set).then(set, () => {
        if (alive && tries++ < 4) timer = window.setTimeout(ask, 4000 * tries);
      });
    void ask();
    const online = () => void ask();
    window.addEventListener('online', online);
    return () => {
      alive = false;
      clearTimeout(timer);
      window.removeEventListener('online', online);
    };
  }, [id, lang]);
  const saved = useMemo(() => peekStory(id), [id, lang]); // eslint-disable-line react-hooks/exhaustive-deps
  return got && got.id === id && got.lang === lang ? got.story : saved;
}

/** The same, but a spin-off or side story of a comic gets the order of the comic it belongs to, with itself in it. */
export function useWholeStory(id: number): Story | null {
  const own = useStory(id);
  const up = useStory(own?.parent ?? 0);
  return up?.entries.some((e) => e.id === id) ? up : own;
}
/** A novel's line in a reading order. */
const novelRow = (k: Kin): StoryEntry => ({ id: k.id, kind: 'spinoff', main: false, label: formName(k), title: titleOf(k), cover: k.cover, year: k.year, status: k.status, format: k.format, country: k.country, isAdult: k.isAdult });

interface Group {
  name: string;
  items: Season[];
}
/** Parts of one season ("Season 3" + "Season 3 Part 2" on AniList) are one card. */
function groupSeasons(list: Season[]): Group[] {
  const out: Group[] = [];
  for (const s of list) {
    const last = out[out.length - 1];
    if (last && s.part && s.part > 1 && last.name === s.group) last.items.push(s);
    else out.push({ name: s.group, items: [s] });
  }
  return out;
}
const ONE: Record<string, string> = { movie: 'movie', ova: 'OVA', special: 'special' };

/** "Seasons" and "Watch order" on a title's page. Switching keeps you on the same page (no extra Back step). */
export function SeriesSection({ id, manga, story, progress }: { id: number; manga: boolean; story: Story | null; progress: number }) {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const app = useAppState((s) => s);
  const [view, setView] = useState<'seasons' | 'order'>('seasons');
  const [all, setAll] = useState(false);
  const boxRef = useRef<HTMLElement>(null);
  const visible = (e: { isAdult?: boolean; id: number }) => showAdult || !e.isAdult || e.id === id;
  const seasons = (story?.seasons ?? []).filter(visible);
  const entries = (story?.entries ?? []).filter(visible);
  const main = entries.filter((e) => e.main);
  // A comic's reading order has everything there is to read: the novels too, each where it came out.
  const reading = useMemo(() => {
    if (!manga || !story) return [];
    const rows = [...story.entries.filter(visible)];
    for (const k of (story.kin ?? []).filter((x) => x.type === 'MANGA' && x.format === 'NOVEL' && !looseTie(x.rel) && visible({ id: x.id, isAdult: x.isAdult })).sort((a, b) => a.date - b.date)) {
      const at = rows.findIndex((e) => (e.year ?? 9999) > (k.year ?? 9999));
      rows.splice(at < 0 ? rows.length : at, 0, novelRow(k));
    }
    return rows;
  }, [story, manga, showAdult, id]); // eslint-disable-line react-hooks/exhaustive-deps
  const every = manga ? reading : entries;
  const extras = every.length - main.length;

  // Bring the current season into view when the list is long (phones). Only sideways: the page stays put.
  useEffect(() => {
    const card = boxRef.current?.querySelector<HTMLElement>('.season-card.on');
    const strip = card?.closest<HTMLElement>('.row-scroll');
    if (card && strip) strip.scrollLeft = card.offsetLeft - strip.clientWidth / 2 + card.offsetWidth / 2;
  }, [story, view, id]);

  if (!story || (main.length < 2 && seasons.length < 2 && !(manga && every.length > 1))) return null;
  const groups = groupSeasons(seasons);
  const tabs = groups.length > 1 || seasons.length > 1;
  const shownView = tabs ? view : 'order';

  const seen = (e: { id: number }) => {
    const known = peekMedia(e.id)?.mediaListEntry;
    const here = manga ? (app.readLocal[e.id] ?? 0) : watchedUpTo(app, e.id);
    return Math.max(here, e.id === id ? progress : 0, known?.status === 'COMPLETED' ? Infinity : (known?.progress ?? 0));
  };
  const total = (e: { id: number; episodes?: number | null; chapters?: number | null }) => (manga ? (e as StoryEntry).chapters : e.episodes) ?? 0;
  const done = (e: StoryEntry | Season) => {
    const n = seen(e);
    return n === Infinity || (total(e) > 0 && n >= total(e));
  };
  const go = (to: number) => to !== id && navigate({ name: 'anime', id: to }, true);
  const warm = (to: number) => to !== id && void fetchMedia(to).catch(() => {});
  const coverOf = (x: number) => entries.find((e) => e.id === x)?.cover;

  const here = groups.find((g) => g.items.some((s) => s.id === id));
  const entry = entries.find((e) => e.id === id);
  const finished = !!entry && done(entry);
  const next = nextInStory(story, id, visible);
  // The first thing in the story you haven't finished, for the watch order's "Up next" mark.
  const started = main.some((e) => seen(e) > 0);
  const upNext = started ? main.find((e) => !done(e) && e.status !== 'NOT_YET_RELEASED')?.id : undefined;

  // One main story and things around it: they are what there is to see, so a few show at once.
  const lone = main.length < 2;
  const count = (kind: string) => main.filter((e) => e.kind === kind).length;
  const summary = [
    lone && `Reading order · ${every.length} to read`,
    !lone && groups.length > 0 && `${groups.length} ${manga ? (groups.length > 1 ? 'parts' : 'part') : groups.length > 1 ? 'seasons' : 'season'}`,
    ...Object.entries(ONE).map(([k, word]) => count(k) > 0 && `${count(k)} ${word}${count(k) > 1 ? 's' : ''}`),
  ].filter(Boolean);
  const state = (s?: string | null) => (s === 'NOT_YET_RELEASED' ? 'Upcoming' : s === 'RELEASING' ? (manga ? 'Publishing' : 'Airing') : '');
  const info = (items: Season[]) => {
    const eps = items.every((s) => s.episodes) ? items.reduce((n, s) => n + (s.episodes ?? 0), 0) : 0;
    const last = items[items.length - 1];
    return [items[0].year, eps ? `${eps} eps` : null, state(last.status)].filter(Boolean).join(' · ');
  };
  const few = every.slice(0, 4);
  const list = all ? every : lone ? (every.length < 6 || few.some((e) => e.id === id) ? every.slice(0, every.length < 6 ? 5 : 4) : [...few.slice(0, 3), ...every.filter((e) => e.id === id)]) : main;
  const hidden = every.length - list.length;

  return (
    <section className="seasons glass" aria-label={manga ? 'Series' : 'Seasons'} ref={boxRef}>
      <div className="seasons-head">
        <div className="seasons-title">
          <h3>{story.name}</h3>
          <span className="muted small">{summary.join(' · ')}</span>
        </div>
        {tabs && (
          <Segmented
            size="sm"
            value={view}
            onChange={setView}
            options={[
              { value: 'seasons', label: manga ? 'Parts' : 'Seasons' },
              { value: 'order', label: manga ? 'Reading order' : 'Watch order' },
            ]}
          />
        )}
      </div>

      {shownView === 'seasons' ? (
        <>
          {groups.length > 1 && (
            <RowScroller>
              {groups.map((g) => {
                const on = g === here;
                const eps = g.items.reduce((n, s) => n + (s.episodes ?? 0), 0);
                const watched = g.items.reduce((n, s) => n + Math.min(seen(s), s.episodes ?? 0), 0);
                const all = g.items.every(done);
                // Opens the part you're up to.
                const to = g.items.find((s) => !done(s) && s.status !== 'NOT_YET_RELEASED') ?? g.items[0];
                const arc = g.items[0].arc;
                return (
                  <button
                    key={g.items[0].id}
                    className={cx('season-card', on && 'on', g.items[0].status === 'NOT_YET_RELEASED' && 'soon')}
                    aria-current={on}
                    title={g.items.map((s) => s.title).join('\n')}
                    onPointerEnter={() => !on && warm(to.id)}
                    onClick={() => !on && go(to.id)}
                  >
                    <span className="season-cover">
                      <SourceImg src={coverOf(g.items[0].id)} wide={110} none={<i />} />
                      {all && (
                        <em className="season-done" title="Finished">
                          <ICheck size={13} />
                        </em>
                      )}
                      {!all && watched > 0 && eps > 0 && (
                        <span className="season-bar">
                          <span style={{ width: `${Math.min(100, (watched / eps) * 100)}%` }} />
                        </span>
                      )}
                    </span>
                    <b>{g.items.length > 1 ? g.name : g.items[0].label}</b>
                    {arc && arc !== g.name && <span className="season-arc">{arc}</span>}
                    <small>{info(g.items)}</small>
                  </button>
                );
              })}
            </RowScroller>
          )}
          {here && here.items.length > 1 && (
            <div className="season-parts" role="tablist" aria-label={`${here.name} parts`}>
              {here.items.map((s, i) => (
                <button key={s.id} role="tab" aria-selected={s.id === id} className={cx('pill', s.id === id && 'on')} title={s.title} onPointerEnter={() => warm(s.id)} onClick={() => go(s.id)}>
                  {done(s) && <ICheck size={12} />} Part {s.part ?? i + 1}
                  <span className="muted"> · {s.episodes ? `${s.episodes} eps` : state(s.status) || s.year}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <ol className="story-list">
            {list.map((e) => {
              const here = e.id === id;
              const n = seen(e);
              const t = total(e);
              const fin = done(e);
              const at = main.indexOf(e);
              return (
                <li key={e.id}>
                  <button className={cx('story-row', here && 'on', !e.main && 'side', fin && 'fin')} aria-current={here} onPointerEnter={() => warm(e.id)} onClick={() => go(e.id)}>
                    <span className="story-no">{fin ? <ICheck size={14} /> : at >= 0 ? at + 1 : '·'}</span>
                    <SourceImg src={e.cover} wide={38} none={<i className="story-ph" />} />
                    <span className="story-text">
                      <b>{e.title}</b>
                      <small>
                        {[e.year ?? null, t ? (t === 1 && !manga ? (e.duration ? `${e.duration} min` : '1 episode') : `${t} ${manga ? (t === 1 ? 'chapter' : 'chapters') : 'episodes'}`) : null, state(e.status) || null, !fin && n > 0 ? `${n} ${manga ? 'read' : 'watched'}` : null].filter(Boolean).join(' · ')}
                      </small>
                    </span>
                    {e.id === upNext && <span className="story-tag next">Up next</span>}
                    <span className={cx('story-tag', e.kind)}>{e.label}</span>
                  </button>
                </li>
              );
            })}
          </ol>
          {manga && every.some((e) => !e.main) && (all || lone) && <p className="muted small story-hint">The numbers are the main story, in the order to read it. The rest is extra: read it whenever you like, best after the part it stands next to.</p>}
          {(hidden > 0 || (all && extras > 0 && every.length > 6)) && (
            <button className="btn sm glass story-more" onClick={() => setAll(!all)}>
              {all ? (lone ? 'Show fewer' : 'Only the main story') : lone ? `Show ${hidden} more` : manga ? `Show ${extras} side ${extras > 1 ? 'stories' : 'story'}, novels and spin-offs` : `Show ${extras} side ${extras > 1 ? 'stories' : 'story'}, recaps and spin-offs`}
            </button>
          )}
        </>
      )}

      {finished && next && (
        <button className="btn primary sm story-next" onPointerEnter={() => warm(next.id)} onClick={() => go(next.id)}>
          <INext size={15} /> Next: {next.kind === 'season' ? next.label : next.title}
        </button>
      )}
    </section>
  );
}
