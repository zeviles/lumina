// Episode and chapter lists for a title on a source (used by the AniList title page and the source title page).
import { useEffect, useMemo, useState } from 'react';
import { openPlayer, openReader } from '../nav';
import { sortStreams, sourceChapters, sourceEpisodes, sourcePages, sourceStreams } from '../lib/extensions';
import { takePartyJump } from '../lib/party';
import { episodeLabel, episodeMeta, isGenericEpisodeTitle, peekEpisodeMeta, type EpisodeMetaMap } from '../lib/episodeMeta';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { useAppState } from '../state';
import type { ExtChapter, ExtEpisode } from '../types';
import { ErrorBox, Spinner } from './ui';
import { IBook, ICheck, IDownload, IPlay, ISearch } from './icons';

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
  const [episodes, setEpisodes] = useState<ExtEpisode[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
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
    setEpisodes(null);
    setError('');
    sourceEpisodes(t.extId, t.itemId, audio)
      .then((eps) => alive && setEpisodes([...(eps ?? [])].sort((a, b) => a.number - b.number)))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [t.extId, t.itemId, audio, reload]);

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

  const download = async (ep: ExtEpisode, quiet = false) => {
    try {
      const streams = sortStreams((await sourceStreams(t.extId, ep.id, audio)) ?? [], audio);
      if (!streams.length) throw new Error('No streams found');
      await window.lumina.dl.start({
        mediaId: t.mediaId,
        mediaType: 'anime',
        title: t.title,
        episode: ep.number,
        episodeTitle: ep.title,
        cover: t.cover,
        audio: streams[0].audio ?? audio,
        totalEpisodes: t.total,
        stream: streams[0],
      });
      if (!quiet) toast(`Downloading episode ${ep.number}`, 'success');
    } catch (e: any) {
      toast(`Episode ${ep.number}: ${e.message}`, 'error');
    }
  };
  const downloadMany = async (all: boolean) => {
    const todo = (episodes ?? []).filter((e) => all || e.number > t.progress);
    if (!todo.length) return toast(all ? 'No episodes to download' : 'No unwatched episodes to download');
    toast(`Queuing ${todo.length} episode${todo.length === 1 ? '' : 's'}…`, 'success');
    await inParallel(todo, 3, (ep) => download(ep, true));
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
  return (
    <>
      <div className="unit-actions">
        {nextIdx >= 0 && (
          <button className="btn sm primary" onClick={() => play(nextIdx)}>
            <IPlay size={14} /> {t.progress ? `Continue: Ep ${episodes[nextIdx].number}` : 'Start watching'}
          </button>
        )}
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
          const watched = ep.number <= t.progress;
          const missingAudio = ep.audio && !ep.audio.includes(audio);
          return (
            <div key={ep.id} className={cx('ep glass', watched && 'watched', missingAudio && 'dim')} onClick={() => play(i)}>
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
              <button
                className="icon-btn"
                title="Download for offline"
                onClick={(e) => {
                  e.stopPropagation();
                  void download(ep);
                }}
              >
                <IDownload size={17} />
              </button>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function ChapterList({ t }: { t: UnitTarget }) {
  const readPos = useAppState((s) => s.readPos);
  const [chapters, setChapters] = useState<ExtChapter[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [desc, setDesc] = useState(true);
  const [find, setFind] = useState('');
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    let alive = true;
    setChapters(null);
    setError('');
    sourceChapters(t.extId, t.itemId)
      .then((ch) => alive && setChapters([...(ch ?? [])].sort((a, b) => a.number - b.number)))
      .catch((e) => alive && setError(e.message));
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

  const download = async (ch: ExtChapter, quiet = false) => {
    try {
      const pages = await sourcePages(t.extId, ch.id);
      if (!pages?.length) throw new Error('No pages found');
      await window.lumina.dl.start({
        mediaId: t.mediaId,
        mediaType: 'manga',
        title: t.title,
        episode: ch.number,
        episodeTitle: ch.title,
        cover: t.cover,
        totalEpisodes: t.total,
        pages,
      });
      if (!quiet) toast(`Downloading chapter ${ch.number}`, 'success');
    } catch (e: any) {
      toast(`Chapter ${ch.number}: ${e.message}`, 'error');
    }
  };
  const downloadMany = async (all: boolean) => {
    const todo = (chapters ?? []).filter((c) => all || c.number > t.progress);
    if (!todo.length) return toast(all ? 'No chapters to download' : 'No unread chapters to download');
    toast(`Queuing ${todo.length} chapter${todo.length === 1 ? '' : 's'}…`, 'success');
    await inParallel(todo, 3, (c) => download(c, true));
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
  const LIMIT = 100;
  const shown = showAll || q ? matching : matching.slice(0, LIMIT);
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
      <div className="ch-list">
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
              {isRead ? (
                <span className="ch-read" title="Read">
                  <ICheck size={15} />
                </span>
              ) : (
                <button
                  className="icon-btn ch-dl"
                  title="Download for offline"
                  onClick={(e) => {
                    e.stopPropagation();
                    void download(ch);
                  }}
                >
                  <IDownload size={16} />
                </button>
              )}
            </div>
          );
        })}
        {!shown.length && <div className="center-pad muted">No chapter matches “{find}”.</div>}
        {!q && !showAll && matching.length > LIMIT && (
          <button className="btn sm glass ch-more" onClick={() => setShowAll(true)}>
            Show all {matching.length} chapters
          </button>
        )}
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
