import { useEffect, useMemo, useState } from 'react';
import type { DownloadTask } from '../types';
import { navigate, openPlayer, openReader } from '../nav';
import { formatBytes, cx } from '../lib/util';
import { downloadGroup, downloadPace, downloadProblem, willRetry, isActive, isFailed, kindOf, pauseDownload, retryDownload, retryFailed, useDownloadTasks } from '../lib/downloads';
import { deletionOf, finishedAt, setKeep } from '../lib/downloadRules';
import { episodeMeta, isGenericEpisodeTitle, peekEpisodeMeta, type EpisodeMetaMap } from '../lib/episodeMeta';
import { usePersisted } from '../lib/persist';
import { toast } from '../lib/toast';
import { Empty, Segmented, Spinner } from '../components/ui';
import { DeleteDialog, DeletionCalendar, DownloadOptions, ScheduleDialog, shortDay, sizeOf, unitName, whenText } from '../components/DownloadDialogs';
import { SeriesDialog } from '../components/SeriesDialog';
import { dropSeries, pauseSeries, resumeSeries } from '../lib/seriesDownload';
import { fetchMedia, type Media } from '../lib/anilist';
import { getState, useAppState, type SeriesJob } from '../state';
import { seenUpTo } from '../lib/offlineProgress';
import { IBack, IBook, ICalendar, ICheck, IDownload, IExternal, IFilm, IFolder, ILock, IPause, IPlay, IRefresh, ISearch, ISliders, ITrash, IX } from '../components/icons';

export function useDownloads() {
  return [useDownloadTasks()] as const;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const isManga = (t: DownloadTask) => kindOf(t) === 'manga';

const retryToast = (r: { ok: number; failed: number; errors: string[] }) => {
  if (r.ok) toast(`Resuming ${plural(r.ok, 'download')}: what was already saved is kept`, 'success');
  if (r.failed) toast(r.errors[0] + (r.failed > 1 ? ` (and ${r.failed - 1} more)` : ''), 'error');
};

function timeLeft(s: number) {
  if (s < 60) return 'less than a minute left';
  if (s < 3600) return `${Math.round(s / 60)} min left`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min left`;
}

interface Group {
  key: string;
  tasks: DownloadTask[];
  first: DownloadTask;
  manga: boolean;
  ready: DownloadTask[];
  bytes: number;
  newest: number;
}

type Dialog = { kind: 'schedule' | 'delete'; tasks: DownloadTask[]; title?: string } | { kind: 'calendar' } | { kind: 'options' } | null;

/** Cover art, or the title's first letter while offline without it. */
function Art({ src, title }: { src?: string; title: string }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return src && !failed ? (
    <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
  ) : (
    <span className="dlx-noart" aria-hidden="true">{title.trim().charAt(0).toUpperCase() || '?'}</span>
  );
}

/** Finished marks and automatic deletions of every download, worked out together. */
function useFacts(tasks: DownloadTask[]) {
  const watch = useAppState((s) => s.watch);
  const readPos = useAppState((s) => s.readPos);
  const settings = useAppState((s) => s.settings);
  const downloadRules = useAppState((s) => s.downloadRules);
  const aniSeen = useAppState((s) => s.aniSeen);
  const pendingSync = useAppState((s) => s.pendingSync);
  const readLocal = useAppState((s) => s.readLocal);
  const watchLocal = useAppState((s) => s.watchLocal);
  return useMemo(() => {
    const s = { watch, readPos, settings, downloadRules };
    const upTo = new Map<string, number>();
    return new Map(
      tasks.map((t) => {
        const g = downloadGroup(t);
        if (!upTo.has(g)) upTo.set(g, seenUpTo(t, getState()));
        const w = isManga(t) ? null : watch[`${t.mediaId}:${t.episode}`];
        const p = isManga(t) ? readPos[`${t.mediaId}:c${t.episode}`] : null;
        // Watched or read here, or elsewhere according to AniList and your other devices.
        const finished = t.status === 'done' && (finishedAt(t, s) > 0 || t.episode <= upTo.get(g)!);
        const own = w?.d ? Math.min(1, w.t / w.d) : p?.total ? Math.min(1, p.page / p.total) : 0;
        const seen = finished ? 1 : own;
        /** Stopped halfway, also when it was finished once before. */
        const halfway = own > 0.02 && own < 0.85;
        return [t.id, { finished, seen, halfway, deletion: deletionOf(t, s), keep: !!downloadRules[t.id]?.keep }] as const;
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, watch, readPos, settings, downloadRules, aniSeen, pendingSync, readLocal, watchLocal]);
}
type Facts = ReturnType<typeof useFacts>;

export function Downloads({ group }: { group?: string }) {
  const tasks = useDownloadTasks();
  const facts = useFacts(tasks);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Selected download ids; null while not selecting. */
  const [picked, setPicked] = useState<Set<string> | null>(null);
  useEffect(() => setPicked(null), [group]);

  const groups = useMemo(() => {
    const m = new Map<string, DownloadTask[]>();
    for (const t of tasks) {
      const k = downloadGroup(t);
      const l = m.get(k);
      if (l) l.push(t);
      else m.set(k, [t]);
    }
    return [...m].map(([key, list]): Group => {
      list.sort((a, b) => a.episode - b.episode);
      return {
        key,
        tasks: list,
        first: list[0],
        manga: isManga(list[0]),
        ready: list.filter((t) => t.status === 'done'),
        bytes: sizeOf(list),
        newest: list.reduce((n, t) => Math.max(n, t.createdAt), 0),
      };
    });
  }, [tasks]);

  const retry = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    try {
      await run();
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const retryOne = (t: DownloadTask) => void retry(t.id, () => retryDownload(t));
  const retryAll = (mediaId?: number) => void retry('all', async () => retryToast(await retryFailed(mediaId)));
  const toggle = (ids: string[]) =>
    setPicked((p) => {
      const next = new Set(p ?? []);
      const all = ids.every((id) => next.has(id));
      for (const id of ids) {
        if (all) next.delete(id);
        else next.add(id);
      }
      return next;
    });

  const open = group ? groups.find((g) => g.key === group) : undefined;
  const chosen = picked ? tasks.filter((t) => picked.has(t.id)) : [];
  const allKept = chosen.length > 0 && chosen.every((t) => facts.get(t.id)?.keep);
  const shared = { facts, picked, setPicked, toggle, setDialog, retryOne, retryAll, busy };
  return (
    <div className={cx('page dlx', picked && 'selecting')}>
      {open ? <TitleView g={open} {...shared} /> : <Shelf tasks={tasks} groups={groups} {...shared} />}
      {picked && (
        <div className="dlx-bar glass strong" role="toolbar" aria-label="Selected downloads">
          <button className="icon-btn" onClick={() => setPicked(null)} aria-label="Stop selecting">
            <IX size={18} />
          </button>
          <div className="dlx-bar-text">
            <b>{chosen.length} selected</b>
            <span className="muted small">{formatBytes(sizeOf(chosen))}</span>
          </div>
          <button className="btn sm glass" aria-label="Schedule" disabled={!chosen.length} onClick={() => setDialog({ kind: 'schedule', tasks: chosen })}>
            <ICalendar size={15} /> <span>Schedule</span>
          </button>
          <button
            className="btn sm glass"
            aria-label={allKept ? "Don't keep" : 'Keep'}
            disabled={!chosen.length}
            onClick={() => {
              setKeep(chosen.map((t) => t.id), !allKept);
              toast(allKept ? 'No longer kept' : 'Kept: these are never cleaned up by themselves', 'success');
              setPicked(null);
            }}
          >
            <ILock size={15} /> <span>{allKept ? "Don't keep" : 'Keep'}</span>
          </button>
          <button className="btn sm danger" aria-label="Delete" disabled={!chosen.length} onClick={() => setDialog({ kind: 'delete', tasks: chosen })}>
            <ITrash size={15} /> <span>Delete</span>
          </button>
        </div>
      )}
      {dialog?.kind === 'schedule' && <ScheduleDialog tasks={dialog.tasks} title={dialog.title} onClose={() => setDialog(null)} onDone={() => setPicked(null)} />}
      {dialog?.kind === 'delete' && <DeleteDialog tasks={dialog.tasks} title={dialog.title} onClose={() => setDialog(null)} onDone={() => setPicked(null)} />}
      {dialog?.kind === 'calendar' && <DeletionCalendar tasks={tasks} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'options' && <DownloadOptions tasks={tasks} onClose={() => setDialog(null)} />}
    </div>
  );
}

interface Shared {
  facts: Facts;
  picked: Set<string> | null;
  setPicked: (p: Set<string> | null) => void;
  toggle: (ids: string[]) => void;
  setDialog: (d: Dialog) => void;
  retryOne: (t: DownloadTask) => void;
  retryAll: (mediaId?: number) => void;
  busy: string | null;
}

/** When the first of these goes away by itself (now, if it's overdue), and how many do. */
function firstDeletion(list: DownloadTask[], facts: Facts) {
  const dates = list.map((t) => facts.get(t.id)?.deletion?.at ?? 0).filter(Boolean);
  return { count: dates.length, at: dates.length ? Math.max(Date.now(), Math.min(...dates)) : 0 };
}

// ───────────── Every title ─────────────

function Shelf({ tasks, groups, facts, picked, setPicked, toggle, setDialog, retryAll, busy }: Shared & { tasks: DownloadTask[]; groups: Group[] }) {
  const [tab, setTab] = usePersisted<string>('dl.tab', 'all', (v) => ['all', 'anime', 'manga'].includes(v));
  const [sort, setSort] = usePersisted<string>('dl.sort', 'recent', (v) => ['recent', 'title', 'size'].includes(v));
  const [q, setQ] = useState('');
  const running = tasks
    .filter(isActive)
    .sort((a, b) => Number(b.status === 'downloading') - Number(a.status === 'downloading') || a.createdAt - b.createdAt);
  const stopped = tasks.filter(isFailed);
  const finished = tasks.filter((t) => facts.get(t.id)?.finished && !facts.get(t.id)?.keep);
  const next = firstDeletion(tasks, facts);
  const queue = useAppState((s) => s.downloadQueue);
  const waiting = queue.some((j) => j.paused == null);
  const both = groups.some((g) => g.manga) && groups.some((g) => !g.manga);
  const shown = useMemo(() => {
    const words = q.trim().toLowerCase();
    return groups
      .filter((g) => (!both || tab === 'all' || g.manga === (tab === 'manga')) && (!words || g.first.title.toLowerCase().includes(words)))
      .sort((a, b) => (sort === 'title' ? a.first.title.localeCompare(b.first.title) : sort === 'size' ? b.bytes - a.bytes : b.newest - a.newest));
  }, [groups, tab, q, sort, both]);

  const episodes = tasks.filter((t) => !isManga(t));
  const chapters = tasks.filter(isManga);
  const anime = sizeOf(episodes);
  const manga = sizeOf(chapters);
  return (
    <>
      <div className="page-head">
        <h1>Downloads</h1>
        <div className="row-actions">
          {window.lumina.canOpenFolder && (
            <button className="btn glass" onClick={() => void window.lumina.dl.openFolder()}>
              <IFolder size={16} /> Open folder
            </button>
          )}
          <button className="btn glass" onClick={() => setDialog({ kind: 'calendar' })}>
            <ICalendar size={16} /> Calendar {next.count > 0 && <span className="count">{next.count}</span>}
          </button>
          <button className="icon-btn glass" onClick={() => setDialog({ kind: 'options' })} title="Download options" aria-label="Download options">
            <ISliders size={18} />
          </button>
        </div>
      </div>

      {!tasks.length && !queue.length && (
        <Empty title="No downloads yet" icon={<IDownload size={34} />}>
          Open a title and choose Download for a season or the whole series, or use the button next to one episode or chapter.
        </Empty>
      )}

      {tasks.length > 0 && (
        <section className="dlx-store glass">
          <div className="dlx-store-top">
            <div className="dlx-total">
              <strong>{formatBytes(anime + manga)}</strong>
              <span className="muted">on this device</span>
            </div>
            {finished.length > 0 && (
              <button className="btn sm glass" onClick={() => setDialog({ kind: 'delete', tasks: finished, title: 'Everything you finished' })}>
                <ITrash size={14} /> Free {formatBytes(sizeOf(finished))} of finished
              </button>
            )}
          </div>
          <div className="dlx-meter" aria-hidden="true">
            {anime > 0 && <span className="anime" style={{ flexGrow: anime }} />}
            {manga > 0 && <span className="manga" style={{ flexGrow: manga }} />}
          </div>
          <div className="dlx-legend small">
            {episodes.length > 0 && (
              <span>
                <i className="anime" /> Anime <b>{formatBytes(anime)}</b> · {plural(episodes.length, 'episode')}
              </span>
            )}
            {chapters.length > 0 && (
              <span>
                <i className="manga" /> Manga <b>{formatBytes(manga)}</b> · {plural(chapters.length, 'chapter')}
              </span>
            )}
            {next.at > 0 && (
              <button className="dlx-next" onClick={() => setDialog({ kind: 'calendar' })}>
                <ICalendar size={13} /> Next deletion {whenText(next.at)}
              </button>
            )}
          </div>
        </section>
      )}

      {(running.length > 0 || stopped.length > 0 || queue.length > 0) && (
        <section className="dlx-now">
          <div className="dlx-now-head">
            <h2>{running.length ? 'Downloading now' : queue.length ? 'Waiting to download' : 'Stopped'}</h2>
            <div className="spacer" />
            {stopped.length > 0 && (
              <button
                className="btn sm primary"
                disabled={busy === 'all'}
                onClick={() => retryAll()}
                title="Continue every download that stopped (saved parts aren't downloaded again)"
              >
                {busy === 'all' ? <Spinner size={14} /> : <IRefresh size={14} />} Resume {stopped.length} stopped
              </button>
            )}
            {(running.length > 1 || waiting) && (
              <button
                className="btn sm glass"
                onClick={() => {
                  // The queue first, or it would fill the places that come free.
                  pauseSeries();
                  running.forEach(pauseDownload);
                  // Failed ones about to try again by themselves are paused too.
                  tasks.filter(willRetry).forEach(pauseDownload);
                }}
              >
                <IPause size={14} /> Pause all
              </button>
            )}
          </div>
          {(running.length > 0 || queue.length > 0) && (
            <div className="dlx-now-list glass">
              {running.slice(0, 5).map((t) => (
                <NowRow key={t.id} t={t} />
              ))}
              {running.length > 5 && <div className="muted small center pad">{running.length - 5} more waiting</div>}
              {queue.map((j) => (
                <QueueRow key={j.key} j={j} turn={j.key === queue.find((x) => x.paused == null)?.key} />
              ))}
            </div>
          )}
        </section>
      )}

      {tasks.length > 0 && (
        <div className="dlx-tools">
          {both && (
            <Segmented<string>
              size="sm"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'all', label: 'All' },
                { value: 'anime', label: 'Anime' },
                { value: 'manga', label: 'Manga' },
              ]}
            />
          )}
          <label className="dlx-search input glass">
            <ISearch size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a title" aria-label="Find a downloaded title" />
          </label>
          <select className="input glass" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort by">
            <option value="recent">Newest first</option>
            <option value="title">Title</option>
            <option value="size">Largest first</option>
          </select>
          <button className="btn sm glass" onClick={() => setPicked(picked ? null : new Set())}>
            <ICheck size={14} /> {picked ? 'Done' : 'Select'}
          </button>
        </div>
      )}

      <div className="dlx-shelf">
        {shown.map((g) => {
          const ids = g.tasks.map((t) => t.id);
          const n = picked ? ids.filter((id) => picked.has(id)).length : 0;
          const live = g.tasks.some(isActive);
          const failed = g.tasks.filter(isFailed).length;
          const seen = g.ready.filter((t) => facts.get(t.id)?.finished).length;
          const gone = firstDeletion(g.tasks, facts);
          const state = live
            ? `${g.ready.length} of ${g.tasks.length} ready`
            : failed
              ? `${failed} stopped`
              : seen === g.ready.length
                ? 'Finished'
                : `${g.ready.length - seen} ${g.manga ? 'unread' : 'unwatched'}`;
          return (
            <button
              key={g.key}
              className={cx('dlx-card', n > 0 && 'picked')}
              aria-pressed={picked ? n === ids.length : undefined}
              onClick={() => (picked ? toggle(ids) : navigate({ name: 'downloads', group: g.key }))}
            >
              <div className="dlx-poster">
                <Art src={g.first.cover} title={g.first.title} />
                <span className="dlx-badge">
                  {g.manga ? <IBook size={12} /> : <IFilm size={12} />} {g.tasks.length}
                </span>
                {picked && <span className={cx('dlx-check', n > 0 && 'on')}>{n === ids.length ? <ICheck size={14} /> : n || ''}</span>}
                {gone.at > 0 && (
                  <span className="dlx-due" title={`Deletes ${whenText(gone.at)}`}>
                    <ICalendar size={12} /> {shortDay(gone.at)}
                  </span>
                )}
                {live ? (
                  <div className="dlx-line busy">
                    <span style={{ width: `${(g.tasks.reduce((s, t) => s + t.progress, 0) / g.tasks.length) * 100}%` }} />
                  </div>
                ) : (
                  seen > 0 && (
                    <div className="dlx-line">
                      <span style={{ width: `${(seen / g.ready.length) * 100}%` }} />
                    </div>
                  )
                )}
              </div>
              <b className="dlx-title">{g.first.title}</b>
              <span className="muted small">
                {state} · {formatBytes(g.bytes)}
              </span>
            </button>
          );
        })}
      </div>
      {tasks.length > 0 && !shown.length && <div className="muted center pad">No downloaded title matches.</div>}
    </>
  );
}

/** A title in the queue: what is left of it, and stopping or dropping it. */
function QueueRow({ j, turn }: { j: SeriesJob; turn: boolean }) {
  const word = j.kind === 'manga' ? 'chapter' : 'episode';
  const left = j.units?.length;
  const what = left ? `${plural(left, word)} still to start` : left === 0 ? 'Almost done' : j.note || !turn ? `${j.total ? plural(j.total, word) : 'Waiting'} · next in line` : 'Finding a source…';
  const note = j.paused ? `Paused. ${j.paused}` : j.paused === '' ? `Paused${left ? ` · ${what}` : ''}` : j.note ? `${what}. ${j.note}, trying again soon` : what;
  return (
    <div className="dlx-now-row">
      <div className="dlx-now-art">
        <Art src={j.cover} title={j.title} />
      </div>
      <div className="dlx-now-body">
        <div className="dlx-now-name">
          <b>{j.title}</b>
        </div>
        <div className={cx('small', j.paused ? 'err-text' : 'muted')}>
          {note}
          {j.failed.length > 0 && ` · ${plural(j.failed.length, word)} not available`}
        </div>
      </div>
      {j.paused == null ? (
        <button className="icon-btn" title="Pause this title" aria-label={`Pause ${j.title}`} onClick={() => pauseSeries([j.key])}>
          <IPause size={18} />
        </button>
      ) : (
        <button className="icon-btn" title="Continue" aria-label={`Continue ${j.title}`} onClick={() => resumeSeries([j.key])}>
          <IPlay size={18} />
        </button>
      )}
      <button className="icon-btn" title="Don't download the rest" aria-label={`Don't download the rest of ${j.title}`} onClick={() => dropSeries([j.key])}>
        <IX size={18} />
      </button>
    </div>
  );
}

function NowRow({ t }: { t: DownloadTask }) {
  const pace = downloadPace(t);
  const pct = Math.round(t.progress * 100);
  const line = [`${pct}%`, formatBytes(t.bytes), pace && `${formatBytes(Math.round(pace.bps))}/s`, pace?.left != null && timeLeft(pace.left)];
  return (
    <div className="dlx-now-row">
      <div className="dlx-now-art">
        <Art src={t.cover} title={t.title} />
      </div>
      <div className="dlx-now-body">
        <div className="dlx-now-name">
          <b>{t.title}</b> <span className="muted">{unitName(t)}</span>
        </div>
        <div className="dlx-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${t.title} ${unitName(t)}`}>
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="muted small">{t.status === 'queued' ? 'Waiting for its turn' : line.filter(Boolean).join(' · ')}</div>
      </div>
      <button className="icon-btn" title="Pause: Continue carries on where it stopped" aria-label="Pause" onClick={() => pauseDownload(t)}>
        <IPause size={18} />
      </button>
    </div>
  );
}

// ───────────── One title ─────────────

function TitleView({ g, facts, picked, setPicked, toggle, setDialog, retryOne, retryAll, busy }: Shared & { g: Group }) {
  const { first, manga, ready } = g;
  const history = useAppState((s) => s.history);
  const [meta, setMeta] = useState<EpisodeMetaMap>(() => (manga ? {} : peekEpisodeMeta(first.mediaId)));
  useEffect(() => {
    if (manga || first.mediaId <= 0 || navigator.onLine === false) return;
    let alive = true;
    void episodeMeta(first.mediaId).then(
      (m) => alive && setMeta(m),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [manga, first.mediaId]);

  const stopped = g.tasks.filter(isFailed);
  const play = (t: DownloadTask) =>
    t.kind === 'images' ? openReader({ kind: 'offline', task: t, queue: ready }) : openPlayer({ kind: 'offline', task: t, queue: ready });
  // Where you are: the last one opened unless it's finished, then the next unfinished one after it.
  const last = history.find((h) => h.mediaId === first.mediaId && h.kind === (manga ? 'manga' : 'anime'))?.number ?? 0;
  const open = (t: DownloadTask) => !facts.get(t.id)?.finished;
  const resume = ready.find((t) => t.episode === last && facts.get(t.id)?.halfway) ?? ready.find((t) => t.episode >= last && open(t)) ?? ready.find(open) ?? ready[0];
  const started = !!resume && (last > 0 || (facts.get(resume.id)?.seen ?? 0) > 0);
  const ids = g.tasks.map((t) => t.id);
  const allPicked = !!picked && ids.every((id) => picked.has(id));
  const allKept = g.tasks.every((t) => facts.get(t.id)?.keep);
  const gone = firstDeletion(g.tasks, facts);

  const [more, setMore] = useState<Media | null>(null);
  const [opening, setOpening] = useState(false);
  const openMore = async () => {
    setOpening(true);
    try {
      setMore(await fetchMedia(first.mediaId));
    } catch (e: any) {
      toast(`Can't look up the series right now: ${e.message}`, 'error');
    } finally {
      setOpening(false);
    }
  };
  const [saving, setSaving] = useState(false);
  const saveBook = async () => {
    setSaving(true);
    try {
      const where = await window.lumina.dl.exportBook!(ready.map((t) => t.id), first.title);
      if (where) toast(`Saved ${plural(ready.length, 'chapter')} as one book: ${where}`, 'success');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <button className="btn sm ghost dlx-back" onClick={() => navigate({ name: 'downloads' }, true)}>
        <IBack size={16} /> All downloads
      </button>
      {more && <SeriesDialog kind={manga ? 'manga' : 'anime'} media={more} start="seasons" onClose={() => setMore(null)} />}
      <section className="dlx-hero">
        <div className="dlx-hero-bg" aria-hidden="true">
          {first.cover && <img src={first.cover} alt="" referrerPolicy="no-referrer" />}
        </div>
        <div className="dlx-hero-art">
          <Art src={first.cover} title={first.title} />
        </div>
        <div className="dlx-hero-body">
          <h1>{first.title}</h1>
          <div className="muted">
            {ready.length} of {plural(g.tasks.length, manga ? 'chapter' : 'episode')} ready · {formatBytes(g.bytes)}
          </div>
          {gone.at > 0 && (
            <button className="dlx-next" onClick={() => setDialog({ kind: 'calendar' })}>
              <ICalendar size={13} /> {gone.count === g.tasks.length ? 'Deletes' : `${gone.count} of ${g.tasks.length} will be deleted, first`} {whenText(gone.at)}
            </button>
          )}
          <div className="dlx-hero-acts">
            {resume && (
              <button className="btn primary" onClick={() => play(resume)}>
                {manga ? <IBook size={16} /> : <IPlay size={16} />} {started ? 'Continue' : manga ? 'Read' : 'Play'} {unitName(resume).toLowerCase()}
              </button>
            )}
            <button className="btn glass" onClick={() => setDialog({ kind: 'schedule', tasks: g.tasks, title: first.title })}>
              <ICalendar size={16} /> Schedule
            </button>
            <button className="btn glass" aria-pressed={allKept} onClick={() => setKeep(ids, !allKept)} title="Kept downloads are never cleaned up by themselves">
              <ILock size={16} /> {allKept ? 'Kept' : 'Keep'}
            </button>
            {manga && ready.length > 0 && window.lumina.dl.exportBook && (
              <button className="btn glass" disabled={saving} onClick={() => void saveBook()} title="Save every downloaded chapter as one .cbz book (opens in any comic reader)">
                {saving ? <Spinner size={16} /> : <IDownload size={16} />} Save as .cbz
              </button>
            )}
            {first.mediaId > 0 && (
              <button className="btn glass" disabled={opening} onClick={() => void openMore()} title="The rest of this season, every season, or the whole series">
                {opening ? <Spinner size={16} /> : <IDownload size={16} />} Download more
              </button>
            )}
            {first.mediaId > 0 && (
              <button className="btn glass" onClick={() => navigate({ name: 'anime', id: first.mediaId })}>
                <IExternal size={16} /> Title page
              </button>
            )}
            <button
              className="icon-btn danger"
              title="Delete all"
              aria-label="Delete every download of this title"
              onClick={() => setDialog({ kind: 'delete', tasks: g.tasks, title: first.title })}
            >
              <ITrash size={18} />
            </button>
          </div>
        </div>
      </section>

      <div className="dlx-tools">
        <h2>{manga ? 'Chapters' : 'Episodes'}</h2>
        <div className="spacer" />
        {stopped.length > 0 && (
          <button className="btn sm primary" disabled={busy === 'all'} onClick={() => retryAll(first.mediaId)}>
            {busy === 'all' ? <Spinner size={14} /> : <IRefresh size={14} />} Resume {stopped.length}
          </button>
        )}
        {picked && (
          <button className="btn sm glass" onClick={() => setPicked(new Set(allPicked ? [] : ids))}>
            {allPicked ? 'Select none' : 'Select all'}
          </button>
        )}
        <button className="btn sm glass" onClick={() => setPicked(picked ? null : new Set())}>
          <ICheck size={14} /> {picked ? 'Done' : 'Select'}
        </button>
      </div>

      <div className={cx('dlx-units', manga && 'manga')}>
        {g.tasks.map((t) => {
          const f = facts.get(t.id)!;
          const m = meta[Math.floor(t.episode)];
          const own = t.episodeTitle && !isGenericEpisodeTitle(t.episodeTitle, t.episode) && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(t.episodeTitle.trim());
          const name = own ? t.episodeTitle : m?.title;
          const pct = Math.round(t.progress * 100);
          const on = !!picked?.has(t.id);
          const quality = /\d{3,4}p|4k/i.exec(t.quality ?? '')?.[0];
          const note = {
            queued: 'Waiting for its turn',
            downloading: `Downloading · ${pct}%`,
            canceled: `Paused at ${pct}%`,
            error: willRetry(t) ? `Stopped at ${pct}% · trying again by itself` : `Stopped at ${pct}%`,
            done: [formatBytes(t.bytes), !!t.pages?.length && plural(t.pages.length, 'page'), f.finished && (manga ? 'Read' : 'Watched')].filter(Boolean).join(' · '),
          }[t.status];
          return (
            <div key={t.id} className={cx('dlx-unit glass', t.status, on && 'picked', f.finished && 'finished')}>
              <button className="dlx-unit-main" disabled={!picked && t.status !== 'done'} aria-pressed={picked ? on : undefined} onClick={() => (picked ? toggle([t.id]) : play(t))}>
                {manga ? (
                  <span className="dlx-num">{t.episode}</span>
                ) : (
                  <span className={cx('dlx-thumb', !m?.thumbnail && 'cover')}>
                    <Art src={m?.thumbnail ?? t.cover} title={t.title} />
                    {t.status === 'done' && !picked && (
                      <i>
                        <IPlay size={18} />
                      </i>
                    )}
                    {f.seen > 0 && (
                      <span className="dlx-line">
                        <span style={{ width: `${f.seen * 100}%` }} />
                      </span>
                    )}
                  </span>
                )}
                {picked && <span className={cx('dlx-check', on && 'on')}>{on && <ICheck size={14} />}</span>}
                <span className="dlx-unit-body">
                  <b>{unitName(t)}</b>
                  {name && <span className="dlx-unit-name">{name}</span>}
                  <span className="muted small">{note}</span>
                  {t.status === 'error' && t.error && !willRetry(t) && <span className="err-text small">{downloadProblem(t)}</span>}
                  {t.status !== 'done' && (
                    <span className="dlx-prog">
                      <span style={{ width: `${pct}%` }} />
                    </span>
                  )}
                  <span className="dlx-tags">
                    {t.audio && <span className="tag on">{t.audio.toUpperCase()}</span>}
                    {quality && <span className="tag">{quality}</span>}
                    {f.keep && (
                      <span className="tag">
                        <ILock size={10} /> Kept
                      </span>
                    )}
                    {f.deletion && (
                      <span className="tag due">
                        <ICalendar size={10} /> {f.deletion.at <= Date.now() ? 'Deletes soon' : `Deletes ${whenText(f.deletion.at)}`}
                      </span>
                    )}
                  </span>
                </span>
              </button>
              {!picked && (
                <div className="dlx-unit-acts">
                  {(isActive(t) || willRetry(t)) && (
                    <button className="icon-btn" title="Pause" aria-label={`Pause ${unitName(t)}`} onClick={() => pauseDownload(t)}>
                      <IPause size={17} />
                    </button>
                  )}
                  {isFailed(t) && (
                    <button className="icon-btn" title="Continue: carries on where it stopped" aria-label={`Continue ${unitName(t)}`} disabled={busy === t.id} onClick={() => retryOne(t)}>
                      {busy === t.id ? <Spinner size={16} /> : <IRefresh size={17} />}
                    </button>
                  )}
                  <button
                    className="icon-btn"
                    title="Schedule deletion"
                    aria-label={`Schedule deletion of ${unitName(t)}`}
                    onClick={() => setDialog({ kind: 'schedule', tasks: [t], title: t.title })}
                  >
                    <ICalendar size={17} />
                  </button>
                  <button className="icon-btn danger" title="Delete" aria-label={`Delete ${unitName(t)}`} onClick={() => setDialog({ kind: 'delete', tasks: [t], title: t.title })}>
                    <ITrash size={17} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}
