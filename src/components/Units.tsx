// Episode and chapter lists for a title on a source (used by the AniList title page and the source title page).
import { useEffect, useMemo, useRef, useState } from 'react';
import { openPlayer, openReader } from '../nav';
import { cacheKeys, peekSaved, sourceChapters, sourceEpisodes, sourceStreams } from '../lib/extensions';
import { downloadChapter, downloadEpisode, findDownload, isActive, isFailed, useDownloadTasks, type StartResult } from '../lib/downloads';
import { takePartyJump } from '../lib/party';
import { episodeLabel, episodeMeta, isGenericEpisodeTitle, peekEpisodeMeta, type EpisodeMetaMap } from '../lib/episodeMeta';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { useAppState } from '../state';
import type { ExtChapter, ExtEpisode } from '../types';
import { ErrorBox, Spinner } from './ui';
import { IBook, ICheck, IDownload, IPlay, IRefresh, ISearch } from './icons';
import type { DownloadTask } from '../types';

const sortByNumber = <T extends { number: number }>(list: T[] | undefined | null) => (list ? [...list].sort((a, b) => a.number - b.number) : null);

/** The download button of one episode/chapter: shows whether it's saved, saving, or failed (tap to retry). */
function UnitDownload({ task, onClick }: { task?: DownloadTask; onClick: () => void }) {
  if (task?.status === 'done')
    return (
      <span className="unit-dl done" title="Downloaded">
        <IDownload size={15} />
      </span>
    );
  if (isActive(task))
    return (
      <span className="unit-dl busy" title={`Downloading ${Math.round((task!.progress ?? 0) * 100)}%`}>
        <Spinner size={15} />
      </span>
    );
  const failed = isFailed(task);
  return (
    <button
      className={cx('icon-btn ch-dl', failed && 'retry')}
      title={failed ? `Download failed${task?.error ? `: ${task.error}` : ''}. Retry (keeps what was saved)` : 'Download for offline'}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {failed ? <IRefresh size={16} /> : <IDownload size={16} />}
    </button>
  );
}
const queuedText = (r: StartResult[], unit: string) => {
  const started = r.filter((x) => x === 'started').length;
  const retried = r.filter((x) => x === 'retried').length;
  const skipped = r.filter((x) => x === 'skipped').length;
  return [started && `${started} ${unit}${started > 1 ? 's' : ''} queued`, retried && `${retried} resumed`, skipped && `${skipped} already downloaded`]
    .filter(Boolean)
    .join(' · ');
};

/** Runs `fn` over `items`, `n` at a time. */
async function inParallel<T>(items: T[], n: number, fn: (x: T) => Promise<unknown>) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

export interface UnitTarget {
  extId: string;
  itemId: string;
  mediaId: number;
  malId?: number | null;
  title: string;
  cover?: string;
  total?: number | null;
  /** Series art (banner or cover), used as the thumbnail for episodes nobody has a screenshot of yet. */
  art?: string;
  /** Episodes watched / chapters read. */
  progress: number;
}

export function EpisodeList({ t }: { t: UnitTarget }) {
  const audio = useAppState((s) => s.settings.audio);
  const watch = useAppState((s) => s.watch);
  const [episodes, setEpisodes] = useState<ExtEpisode[] | null>(() => sortByNumber(peekSaved<ExtEpisode[]>(cacheKeys.episodes(t.extId, t.itemId, audio))));
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const dlTasks = useDownloadTasks();
  const [meta, setMeta] = useState<EpisodeMetaMap>(() => (t.mediaId > 0 ? peekEpisodeMeta(t.mediaId) : {}));
  const maxEp = episodes?.length ? Math.floor(episodes[episodes.length - 1].number) : 0;

  useEffect(() => {
    let alive = true;
    if (t.mediaId <= 0) return setMeta({});
    setMeta(peekEpisodeMeta(t.mediaId));
    // Once we know how many episodes the source has, a missing title/thumbnail triggers a fresh lookup.
    episodeMeta(t.mediaId, t.malId, maxEp).then((m) => alive && setMeta(m), () => {});
    return () => {
      alive = false;
    };
  }, [t.mediaId, t.malId, maxEp]);

  // The source's own title/thumbnail/summary wins; AniList/Kitsu fill in placeholders like "Episode 3".
  const shown = useMemo(
    () =>
      episodes?.map((ep) => {
        const m = meta[ep.number];
        if (!m) return ep;
        return {
          ...ep,
          title: isGenericEpisodeTitle(ep.title, ep.number) && m.title ? m.title : ep.title,
          thumbnail: ep.thumbnail || m.thumbnail,
          summary: ep.summary || m.summary,
        };
      }) ?? null,
    [episodes, meta],
  );

  useEffect(() => {
    let alive = true;
    // Last time's list shows at once (fast on a slow connection); the fresh one replaces it.
    setEpisodes(sortByNumber(peekSaved<ExtEpisode[]>(cacheKeys.episodes(t.extId, t.itemId, audio))));
    setError('');
    sourceEpisodes(t.extId, t.itemId, audio)
      .then((eps) => alive && setEpisodes(sortByNumber(eps ?? [])))
      .catch((e) => alive && (setError(e.message), setEpisodes(null)));
    return () => {
      alive = false;
    };
  }, [t.extId, t.itemId, audio, reload]);

  // Video links are fetched ahead of time: the next episode once the list is here, others when you point at
  // them. Opening one then starts with the links already in hand.
  const warmTimer = useRef<number | undefined>(undefined);
  const warm = (ep: ExtEpisode | undefined, delay = 0) => {
    clearTimeout(warmTimer.current);
    if (!ep) return;
    warmTimer.current = window.setTimeout(() => void sourceStreams(t.extId, ep.id, audio).catch(() => {}), delay);
  };
  useEffect(() => () => clearTimeout(warmTimer.current), []);
  useEffect(() => {
    if (!episodes?.length) return;
    const next = episodes.find((e) => e.number > t.progress) ?? episodes[0];
    const timer = setTimeout(() => void sourceStreams(t.extId, next.id, audio).catch(() => {}), 800);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episodes, t.extId, audio]);

  const play = (index: number) => {
    if (!shown) return;
    openPlayer({
      kind: 'online',
      mediaId: t.mediaId,
      malId: t.malId,
      title: t.title,
      cover: t.cover,
      totalEpisodes: t.total,
      extId: t.extId,
      itemId: t.itemId,
      episodes: shown,
      index,
    });
  };

  const download = async (ep: ExtEpisode, quiet = false): Promise<StartResult | null> => {
    try {
      const r = await downloadEpisode(t, ep, audio);
      if (!quiet) toast(r === 'skipped' ? `Episode ${ep.number} is already downloaded` : r === 'retried' ? `Resuming episode ${ep.number}` : `Downloading episode ${ep.number}`, 'success');
      return r;
    } catch (e: any) {
      toast(`Episode ${ep.number}: ${e.message}`, 'error');
      return null;
    }
  };
  const downloadMany = async (all: boolean) => {
    // Only what isn't saved yet (failed ones are resumed), so nothing downloads twice.
    const todo = (episodes ?? []).filter((e) => (all || e.number > t.progress) && (!findDownload(t.mediaId, 'anime', e.number) || isFailed(findDownload(t.mediaId, 'anime', e.number))));
    if (!todo.length) return toast(all ? 'Every episode is already downloaded' : 'Every unwatched episode is already downloaded');
    toast(`Queuing ${todo.length} episode${todo.length === 1 ? '' : 's'}…`, 'success');
    const results: StartResult[] = [];
    await inParallel(todo, 3, async (ep) => {
      const r = await download(ep, true);
      if (r) results.push(r);
    });
    if (results.length) toast(queuedText(results, 'episode'), 'success');
  };

  // Joined a watch party and had to pick a source: jump to the episode the party is on.
  useEffect(() => {
    if (!shown?.length) return;
    const ep = takePartyJump(t.mediaId);
    if (ep == null) return;
    const i = shown.findIndex((e) => e.number === ep);
    if (i >= 0) play(i);
    else toast(`Episode ${ep} isn't on this source: try another one.`, 'error');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, t.mediaId]);

  if (error) return <ErrorBox error={error} onRetry={() => setReload((x) => x + 1)} />;
  if (!episodes) return <div className="center-pad"><Spinner /></div>;
  if (!episodes.length) return <div className="center-pad muted">This source has no episodes for this title.</div>;

  const nextIdx = episodes.findIndex((e) => e.number > t.progress);
  // The episode you stopped part-way through most recently (same rule the player uses to resume).
  let resumeIdx = -1;
  let resumeAt = 0;
  let newest = 0;
  let finishedIdx = -1;
  episodes.forEach((e, i) => {
    const w = watch[`${t.mediaId}:${e.number}`];
    if (!w || w.at <= newest) return;
    newest = w.at;
    // Only if the last thing you watched is unfinished; a finished one later means you moved on.
    const partial = w.t > 5 && w.d > 0 && w.t < w.d - 60;
    resumeIdx = partial ? i : -1;
    resumeAt = partial ? w.t : 0;
    finishedIdx = partial ? -1 : i;
  });
  // Last thing watched was finished: carry on with the episode after it (even if the count wasn't updated).
  const afterFinished = finishedIdx >= 0 && finishedIdx + 1 < episodes.length ? finishedIdx + 1 : -1;
  const nextUp = Math.max(nextIdx, afterFinished);
  const watchedAny = t.progress > 0 || finishedIdx >= 0;
  const clock = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s2 = String(Math.floor(sec % 60)).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s2}` : `${m}:${s2}`;
  };
  const main =
    resumeIdx >= 0
      ? { i: resumeIdx, label: `Resume Ep ${episodes[resumeIdx].number} · ${clock(resumeAt)}` }
      : nextUp >= 0
        ? { i: nextUp, label: watchedAny ? `Resume: Ep ${episodes[nextUp].number}` : 'Start watching' }
        : { i: 0, label: 'Watch again' };
  return (
    <>
      <div className="unit-actions">
        <button className="btn sm primary" onClick={() => play(main.i)}>
          <IPlay size={14} /> {main.label}
        </button>
        <button className="btn sm glass" onClick={() => downloadMany(true)} title="Download every episode for offline watching">
          <IDownload size={14} /> Download all ({episodes.length})
        </button>
        {t.progress > 0 && episodes.some((e) => e.number > t.progress) && (
          <button className="btn sm ghost" onClick={() => downloadMany(false)}>
            <IDownload size={14} /> Unwatched
          </button>
        )}
      </div>
      <div className="ep-grid">
        {(shown ?? episodes).map((ep, i) => {
          const w = watch[`${t.mediaId}:${ep.number}`];
          const watched = ep.number <= t.progress || !!w?.c;
          const missingAudio = ep.audio && !ep.audio.includes(audio);
          return (
            <div key={ep.id} className={cx('ep glass', watched && 'watched', missingAudio && 'dim')} onClick={() => play(i)} onPointerEnter={(e) => e.pointerType === 'mouse' && warm(ep, 180)} onPointerLeave={() => clearTimeout(warmTimer.current)} onPointerDown={() => warm(ep)}>
              <EpThumb src={ep.thumbnail} art={t.art} n={ep.number} />
              <div className="ep-body">
                <div className="ep-title" title={ep.title}>
                  {episodeLabel(ep.title, ep.number)}
                </div>
                {ep.summary && <div className="ep-summary">{ep.summary}</div>}
                <div className="ep-tags">
                  {(ep.audio ?? []).map((a) => (
                    <span key={a} className={cx('tag', a === audio && 'on')}>
                      {a.toUpperCase()}
                    </span>
                  ))}
                  {ep.filler && <span className="tag">Filler</span>}
                  {watched && (
                    <span className="tag ok">
                      <ICheck size={11} /> Watched
                    </span>
                  )}
                </div>
                {w && w.d > 0 && !watched && (
                  <div className="ep-progress">
                    <span style={{ width: `${Math.min(100, (w.t / w.d) * 100)}%` }} />
                  </div>
                )}
              </div>
              <UnitDownload task={dlTasks && findDownload(t.mediaId, 'anime', ep.number)} onClick={() => void download(ep)} />
            </div>
          );
        })}
      </div>
    </>
  );
}

export function ChapterList({ t }: { t: UnitTarget }) {
  const readPos = useAppState((s) => s.readPos);
  const [chapters, setChapters] = useState<ExtChapter[] | null>(() => sortByNumber(peekSaved<ExtChapter[]>(cacheKeys.chapters(t.extId, t.itemId))));
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const dlTasks = useDownloadTasks();
  const [desc, setDesc] = useState(true);
  const [find, setFind] = useState('');
  const [chPage, setChPage] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    setChapters(sortByNumber(peekSaved<ExtChapter[]>(cacheKeys.chapters(t.extId, t.itemId))));
    setError('');
    sourceChapters(t.extId, t.itemId)
      .then((ch) => alive && setChapters(sortByNumber(ch ?? [])))
      .catch((e) => alive && (setError(e.message), setChapters(null)));
    return () => {
      alive = false;
    };
  }, [t.extId, t.itemId, reload]);

  const read = (index: number) => {
    if (!chapters) return;
    openReader({
      kind: 'online',
      mediaId: t.mediaId,
      title: t.title,
      cover: t.cover,
      totalChapters: t.total,
      extId: t.extId,
      itemId: t.itemId,
      chapters,
      index,
    });
  };

  const download = async (ch: ExtChapter, quiet = false): Promise<StartResult | null> => {
    try {
      const r = await downloadChapter(t, ch);
      if (!quiet) toast(r === 'skipped' ? `Chapter ${ch.number} is already downloaded` : r === 'retried' ? `Resuming chapter ${ch.number}` : `Downloading chapter ${ch.number}`, 'success');
      return r;
    } catch (e: any) {
      toast(`Chapter ${ch.number}: ${e.message}`, 'error');
      return null;
    }
  };
  const downloadMany = async (all: boolean) => {
    // Only what isn't saved yet (failed ones are resumed), so nothing downloads twice.
    const todo = (chapters ?? []).filter((c) => (all || c.number > t.progress) && (!findDownload(t.mediaId, 'manga', c.number) || isFailed(findDownload(t.mediaId, 'manga', c.number))));
    if (!todo.length) return toast(all ? 'Every chapter is already downloaded' : 'Every unread chapter is already downloaded');
    toast(`Queuing ${todo.length} chapter${todo.length === 1 ? '' : 's'}…`, 'success');
    const results: StartResult[] = [];
    await inParallel(todo, 3, async (c) => {
      const r = await download(c, true);
      if (r) results.push(r);
    });
    if (results.length) toast(queuedText(results, 'chapter'), 'success');
  };

  if (error) return <ErrorBox error={error} onRetry={() => setReload((x) => x + 1)} />;
  if (!chapters) return <div className="center-pad"><Spinner /></div>;
  if (!chapters.length) return <div className="center-pad muted">This source has no chapters for this title.</div>;

  const nextIdx = chapters.findIndex((c) => c.number > t.progress);
  const q = find.trim().toLowerCase();
  const ordered = desc ? [...chapters].reverse() : chapters;
  const named = (c: ExtChapter) => !!c.title && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(c.title.trim());
  // "13" finds chapter 13 first, then 130–139; words search the chapters' own titles.
  const qNum = q.replace(/^(ch(apter)?\.?\s*)/, '');
  const matching = q
    ? ordered
        .filter((c) => String(c.number).startsWith(qNum) || (named(c) && c.title!.toLowerCase().includes(q)))
        .sort((a, b) => Number(String(b.number) === qNum) - Number(String(a.number) === qNum))
    : ordered;
  // Crunchyroll-style pages of 50, picked with arrows or the range menu. Opens on the page with the next chapter.
  const PER = 50;
  const pages = Math.max(1, Math.ceil(matching.length / PER));
  const nextPos = nextIdx >= 0 ? matching.indexOf(chapters[nextIdx]) : -1;
  const curPage = q ? 0 : Math.min(pages - 1, chPage ?? (nextPos >= 0 ? Math.floor(nextPos / PER) : 0));
  const shown = q ? matching : matching.slice(curPage * PER, curPage * PER + PER);
  const rangeLabel = (p: number) => {
    const a = matching[p * PER];
    const b = matching[Math.min(matching.length, p * PER + PER) - 1];
    return a && b ? `Ch. ${a.number} – ${b.number}` : '';
  };
  const realGroup = (g?: string) => (g && !/^(unknown|none|n\/a)$/i.test(g.trim()) ? g : '');
  return (
    <>
      <div className="unit-actions">
        {nextIdx >= 0 && (
          <button className="btn sm primary" onClick={() => read(nextIdx)}>
            <IBook size={14} /> {t.progress ? `Continue: Ch ${chapters[nextIdx].number}` : 'Start reading'}
          </button>
        )}
        {chapters.length > 12 && (
          <label className="ch-find">
            <ISearch size={14} />
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find chapter (${chapters.length})`} />
          </label>
        )}
        <div className="spacer" />
        <button className="btn sm ghost" onClick={() => setDesc(!desc)} title="Change the order">
          {desc ? 'Newest first' : 'Oldest first'}
        </button>
        <button className="btn sm ghost" onClick={() => downloadMany(false)} title="Download every unread chapter for offline reading">
          <IDownload size={14} /> Unread
        </button>
        <button className="btn sm ghost" onClick={() => downloadMany(true)} title="Download every chapter for offline reading">
          <IDownload size={14} /> All
        </button>
      </div>
      {!q && pages > 1 && (
        <div className="ch-pager">
          <button className="ch-page-arrow" disabled={curPage === 0} onClick={() => setChPage(curPage - 1)} aria-label="Previous chapters">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <select value={curPage} onChange={(e) => setChPage(Number(e.target.value))} aria-label="Chapter range">
            {Array.from({ length: pages }, (_, p) => (
              <option key={p} value={p}>
                {rangeLabel(p)}
              </option>
            ))}
          </select>
          <span className="muted small">
            {curPage + 1} / {pages}
          </span>
          <button className="ch-page-arrow" disabled={curPage >= pages - 1} onClick={() => setChPage(curPage + 1)} aria-label="Next chapters">
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
        </div>
      )}
      <div className="ch-list ch-grid">
        {shown.map((ch) => {
          const i = chapters.indexOf(ch);
          const isRead = ch.number <= t.progress;
          const pos = readPos[`${t.mediaId}:c${ch.number}`];
          const started = pos && !isRead && pos.page > 0;
          const group = realGroup(ch.group);
          return (
            <div key={ch.id} className={cx('ch', isRead && 'watched', i === nextIdx && 'next')} onClick={() => read(i)}>
              <span className="ch-num">{ch.volume ? `Vol. ${ch.volume} · ` : ''}Ch. {ch.number}</span>
              <div className="ch-body">
                {named(ch) && <div className="ch-title">{ch.title}</div>}
                {(group || started) && (
                  <div className="small muted ch-sub">
                    {[group, started ? `Page ${pos.page + 1} of ${pos.total}` : null].filter(Boolean).join(' · ')}
                  </div>
                )}
              </div>
              {started && (
                <span className="ch-progress" aria-hidden>
                  <span style={{ width: `${Math.round(((pos.page + 1) / Math.max(1, pos.total)) * 100)}%` }} />
                </span>
              )}
              {ch.date ? <span className="ch-date small muted">{new Date(ch.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span> : null}
              {isRead && (
                <span className="ch-read" title="Read">
                  <ICheck size={15} />
                </span>
              )}
              <UnitDownload task={dlTasks && findDownload(t.mediaId, 'manga', ch.number)} onClick={() => void download(ch)} />
            </div>
          );
        })}
        {!shown.length && <div className="center-pad muted">No chapter matches “{find}”.</div>}

      </div>
    </>
  );
}

/** An episode's screenshot; until one exists, the series art stands in (dimmed, with the number on top). */
function EpThumb({ src, art, n }: { src?: string; art?: string; n: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  const url = src && !failed ? src : art;
  if (!url) return <div className="ep-num">{n}</div>;
  return (
    <div className={cx('ep-thumb', url !== src && 'fallback')}>
      <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => (url === src ? setFailed(true) : undefined)} />
      <span className="ep-thumb-num">{n}</span>
    </div>
  );
}
