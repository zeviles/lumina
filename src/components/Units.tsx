// Episode and chapter lists for a title on a source (used by the AniList title page and the source title page).
import { useEffect, useMemo, useRef, useState } from 'react';
import { openPlayer, openReader } from '../nav';
import { cacheKeys, peekSaved, playableUrl, sourceChapters, sourceEpisodes, sourceStreams } from '../lib/extensions';
import { prepareEpisode } from '../lib/autoSource';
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
import type { Media } from '../lib/anilist';
import { useVolumeData, volumeCover, volumeOf } from '../lib/volumes';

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
    // Its links, and (not on mobile data) which of its servers plays best right now.
    const thrifty = (navigator as any).connection?.saveData || (navigator as any).connection?.type === 'cellular';
    const timer = setTimeout(() => void (thrifty ? sourceStreams(t.extId, next.id, audio) : prepareEpisode(t.extId, next, audio)).catch(() => {}), 100);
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

type ChSort = 'newest' | 'oldest' | 'released' | 'unread';
const CH_VIEW_KEY = 'lumina.chView';
const CH_SORT_KEY = 'lumina.chSort';
const SORTS: { id: ChSort; label: string }[] = [
  { id: 'newest', label: 'Newest first' },
  { id: 'oldest', label: 'Oldest first' },
  { id: 'released', label: 'Latest released' },
  { id: 'unread', label: 'Unread first' },
];
export function ChapterList({ t, media }: { t: UnitTarget; media?: Media }) {
  const readPos = useAppState((s) => s.readPos);
  const [chapters, setChapters] = useState<ExtChapter[] | null>(() => sortByNumber(peekSaved<ExtChapter[]>(cacheKeys.chapters(t.extId, t.itemId))));
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const dlTasks = useDownloadTasks();
  const [sort, setSortState] = useState<ChSort>(() => (localStorage.getItem(CH_SORT_KEY) as ChSort) || 'newest');
  const setSort = (x: ChSort) => (setSortState(x), localStorage.setItem(CH_SORT_KEY, x));
  const [view, setViewState] = useState<'chapters' | 'volumes'>(() => (localStorage.getItem(CH_VIEW_KEY) === 'volumes' ? 'volumes' : 'chapters'));
  const setView = (x: 'chapters' | 'volumes') => (setViewState(x), localStorage.setItem(CH_VIEW_KEY, x));
  const [openVol, setOpenVol] = useState<string | null>(null);
  const volsRef = useRef<HTMLDivElement>(null);
  const mangaLang = useAppState((s) => s.settings.mangaLang);
  const [find, setFind] = useState('');
  const [chPage, setChPage] = useState<number | null>(null);
  const [dlMenu, setDlMenu] = useState(false);
  // Volume numbers and covers (cached on the device): looked up once you open the Volumes view, or straight
  // away when the source has no volume numbers of its own, so the switch can say whether volumes exist.
  const vols = useVolumeData(media, view === 'volumes' || !!chapters?.length);
  // Bring the open volume (the one you're reading, at first) into view in the strip.
  useEffect(() => {
    const el = volsRef.current?.querySelector<HTMLElement>('.chx-vol.on');
    if (el && volsRef.current) volsRef.current.scrollLeft = el.offsetLeft - volsRef.current.clientWidth / 2 + el.clientWidth / 2;
  }, [view, vols, chapters, openVol]);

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
  const isRead = (c: ExtChapter) => c.number <= t.progress;
  const sorters: Record<ChSort, (x: ExtChapter, y: ExtChapter) => number> = {
    newest: (x, y) => y.number - x.number,
    oldest: (x, y) => x.number - y.number,
    released: (x, y) => (y.date ?? 0) - (x.date ?? 0) || y.number - x.number,
    unread: (x, y) => Number(isRead(x)) - Number(isRead(y)) || x.number - y.number,
  };
  const ordered = [...chapters].sort(sorters[sort]);
  const named = (c: ExtChapter) => !!c.title && !/^(chapter|ch\.?)\s*[\d.]+$/i.test(c.title.trim());
  // "13" finds chapter 13 first, then 130–139; words search the chapters' own titles.
  const qNum = q.replace(/^(ch(apter)?\.?\s*)/, '');
  const matching = q
    ? ordered
        .filter((c) => String(c.number).startsWith(qNum) || (named(c) && c.title!.toLowerCase().includes(q)))
        .sort((a, b) => Number(String(b.number) === qNum) - Number(String(a.number) === qNum))
    : ordered;
  // Pages of 50, picked from range chips. Opens on the page with the next chapter.
  const PER = 50;
  const pages = Math.max(1, Math.ceil(matching.length / PER));
  const nextPos = nextIdx >= 0 ? matching.indexOf(chapters[nextIdx]) : -1;
  const curPage = q ? 0 : Math.min(pages - 1, chPage ?? (nextPos >= 0 ? Math.floor(nextPos / PER) : 0));
  const shown = q ? matching : matching.slice(curPage * PER, curPage * PER + PER);
  const rangeLabel = (p: number) => {
    const a = matching[p * PER];
    const b = matching[Math.min(matching.length, p * PER + PER) - 1];
    return a && b ? `${a.number} – ${b.number}` : '';
  };
  const realGroup = (g?: string) => (g && !/^(unknown|none|n\/a)$/i.test(g.trim()) ? g : '');
  // The group (scanlator) only says something when the source has more than one.
  const groupCount = new Set(chapters.map((c) => realGroup(c.group)).filter(Boolean)).size;
  const thisYear = new Date().getFullYear();
  const shortDate = (ms: number) => {
    const d = new Date(ms);
    return d.toLocaleDateString(undefined, d.getFullYear() === thisYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  };

  // ── Volumes: chapters grouped by volume (the source's numbers, else MangaDex's), with covers and progress.
  const NO_VOL = '';
  const volMap = new Map<string, ExtChapter[]>();
  for (const c of chapters) {
    const v = volumeOf(c, vols) ?? NO_VOL;
    let list = volMap.get(v);
    if (!list) volMap.set(v, (list = []));
    list.push(c);
  }
  const hasVolumes = [...volMap.keys()].some((v) => v !== NO_VOL);
  const volNum = (v: string) => (v === NO_VOL ? Infinity : parseFloat(v) || 0);
  const volList = [...volMap.entries()]
    .map(([v, list]) => {
      const sorted = [...list].sort((x, y) => x.number - y.number);
      const read = sorted.filter(isRead).length;
      return { v, list: sorted, read, done: read === sorted.length, from: sorted[0].number, to: sorted[sorted.length - 1].number };
    })
    .sort((x, y) => (sort === 'oldest' || sort === 'unread' ? volNum(x.v) - volNum(y.v) : volNum(y.v) - volNum(x.v)));
  const nextVol = nextIdx >= 0 ? (volumeOf(chapters[nextIdx], vols) ?? NO_VOL) : null;
  const curVol = openVol !== null && volMap.has(openVol) ? openVol : (nextVol ?? volList[0]?.v ?? NO_VOL);
  const volumeMode = view === 'volumes' && hasVolumes && !q;

  const row = (ch: ExtChapter) => {
    const i = chapters.indexOf(ch);
    const read = isRead(ch);
    const pos = readPos[`${t.mediaId}:c${ch.number}`];
    const started = pos && !read && pos.page > 0;
    const group = groupCount > 1 ? realGroup(ch.group) : '';
    const sub = [named(ch) ? ch.title : null, group, started ? `Page ${pos.page + 1} of ${pos.total}` : null].filter(Boolean).join(' · ');
    return (
      <div key={ch.id} className={cx('ch', read && 'watched', i === nextIdx && 'next')} onClick={() => read_(i)} title={ch.title || `Chapter ${ch.number}`}>
        <div className="ch-body">
          <span className="ch-num">
            {ch.volume && !volumeMode ? `Vol. ${ch.volume} · ` : ''}Ch. {ch.number}
            {i === nextIdx && <span className="chx-next">Up next</span>}
          </span>
          {sub && <div className="small muted ch-sub">{sub}</div>}
        </div>
        {ch.date ? <span className="ch-date small muted">{shortDate(ch.date)}</span> : null}
        {read && (
          <span className="ch-read" title="Read">
            <ICheck size={15} />
          </span>
        )}
        <UnitDownload task={dlTasks && findDownload(t.mediaId, 'manga', ch.number)} onClick={() => void download(ch)} />
        {started && (
          <span className="ch-progress" aria-hidden>
            <span style={{ width: `${Math.round(((pos.page + 1) / Math.max(1, pos.total)) * 100)}%` }} />
          </span>
        )}
      </div>
    );
  };
  const read_ = read;
  const open = volList.find((x) => x.v === curVol);

  return (
    <>
      <div className="unit-actions chx-bar">
        {nextIdx >= 0 && (
          <button className="btn sm primary" onClick={() => read(nextIdx)}>
            <IBook size={14} /> {t.progress ? `Continue Ch. ${chapters[nextIdx].number}` : 'Start reading'}
          </button>
        )}
        {chapters.length > 12 && (
          <label className="ch-find">
            <ISearch size={14} />
            <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find in ${chapters.length} chapters`} />
          </label>
        )}
        <div className="spacer" />
        {hasVolumes && (
          <div className="chx-seg" role="tablist" aria-label="Show">
            <button role="tab" aria-selected={view === 'chapters'} className={cx(view === 'chapters' && 'on')} onClick={() => setView('chapters')}>
              Chapters
            </button>
            <button role="tab" aria-selected={view === 'volumes'} className={cx(view === 'volumes' && 'on')} onClick={() => setView('volumes')}>
              Volumes
            </button>
          </div>
        )}
        <select className="chx-sort" value={sort} onChange={(e) => (setSort(e.target.value as ChSort), setChPage(null))} aria-label="Sort chapters">
          {SORTS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
        <div className="chx-menu-wrap">
          <button className="btn sm ghost" onClick={() => setDlMenu(!dlMenu)} aria-expanded={dlMenu} title="Download chapters to read offline">
            <IDownload size={14} /> <span className="chx-dl-label">Download ▾</span>
          </button>
          {dlMenu && (
            <div className="chx-menu glass strong" role="menu" onMouseLeave={() => setDlMenu(false)}>
              <button role="menuitem" onClick={() => (setDlMenu(false), void downloadMany(false))}>
                Unread chapters
              </button>
              {volumeMode && open && (
                <button
                  role="menuitem"
                  onClick={() => {
                    setDlMenu(false);
                    void inParallel(open.list, 3, (c) => download(c, true).then(() => {}));
                    toast(`Queuing ${open.v ? `volume ${open.v}` : 'these chapters'}…`, 'success');
                  }}
                >
                  {open.v ? `Volume ${open.v}` : 'Chapters without volume info'}
                </button>
              )}
              <button role="menuitem" onClick={() => (setDlMenu(false), void downloadMany(true))}>
                All {chapters.length} chapters
              </button>
            </div>
          )}
        </div>
      </div>

      {volumeMode ? (
        <>
          <div className="chx-vols" role="tablist" aria-label="Volumes" ref={volsRef}>
            {volList.map((x) => {
              const cover = x.v !== NO_VOL ? volumeCover(vols, x.v, mangaLang, media?.countryOfOrigin) : null;
              return (
                <button
                  key={x.v || 'none'}
                  role="tab"
                  aria-selected={x.v === curVol}
                  className={cx('chx-vol', x.v === curVol && 'on', x.done && 'done', x.v === nextVol && 'next')}
                  onClick={() => setOpenVol(x.v)}
                  title={x.v ? `Volume ${x.v}: chapters ${x.from}–${x.to}` : 'Neither the source nor MangaDex says which volume these chapters are in (newer chapters, or a series MangaDex can only partly list)'}
                >
                  <span className="chx-vol-cover">
                    {cover ? <VolCover url={cover} /> : <b>{x.v || '?'}</b>}
                    {x.done && (
                      <span className="chx-vol-done" title="Read">
                        <ICheck size={13} />
                      </span>
                    )}
                  </span>
                  <span className="chx-vol-name">{x.v ? `Vol. ${x.v}` : 'No volume info'}</span>
                  <span className="chx-vol-meta">
                    Ch. {x.from}
                    {x.to !== x.from ? `–${x.to}` : ''}
                  </span>
                  <span className="chx-vol-bar" aria-label={`${x.read} of ${x.list.length} read`}>
                    <span style={{ width: `${Math.round((x.read / x.list.length) * 100)}%` }} />
                  </span>
                </button>
              );
            })}
          </div>
          {open && (
            <>
              <div className="chx-vol-head">
                <b>{open.v ? `Volume ${open.v}` : 'No volume info'}</b>
                <span className="muted small">
                  {open.read} of {open.list.length} read
                </span>
              </div>
              <div className="ch-list ch-grid chx-list">{[...open.list].sort(sorters[sort]).map(row)}</div>
            </>
          )}
        </>
      ) : (
        <>
          {!q && pages > 1 && (
            <div className="chx-ranges" role="tablist" aria-label="Chapter ranges">
              {Array.from({ length: pages }, (_, p) => (
                <button key={p} role="tab" aria-selected={p === curPage} className={cx('chx-range', p === curPage && 'on')} onClick={() => setChPage(p)}>
                  {rangeLabel(p)}
                </button>
              ))}
            </div>
          )}
          <div className="ch-list ch-grid chx-list">
            {shown.map(row)}
            {!shown.length && <div className="center-pad muted">No chapter matches “{find}”.</div>}
          </div>
        </>
      )}
    </>
  );
}

/**
 * A volume cover, through the app's media proxy: MangaDex's image host turns away web views (a bot check),
 * and the proxy keeps images in memory, so covers seen once come back instantly.
 */
const volCoverUrls = new Map<string, Promise<string>>();
function VolCover({ url }: { url: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let alive = true;
    let p = volCoverUrls.get(url);
    if (!p) volCoverUrls.set(url, (p = playableUrl(url, { 'User-Agent': 'Lumina', Referer: 'https://mangadex.org/' }).catch(() => url)));
    void p.then((u) => alive && setSrc(u));
    return () => {
      alive = false;
    };
  }, [url]);
  return src ? <img src={src} alt="" loading="lazy" decoding="async" /> : null;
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
