// Episode and chapter lists for a title on a source (used by the AniList title page and the source title page).
import { useEffect, useState } from 'react';
import { openPlayer, openReader } from '../nav';
import { sortStreams, sourceChapters, sourceEpisodes, sourcePages, sourceStreams } from '../lib/extensions';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { useAppState } from '../state';
import type { ExtChapter, ExtEpisode } from '../types';
import { ErrorBox, Spinner } from './ui';
import { IBook, ICheck, IDownload, IPlay } from './icons';

export interface UnitTarget {
  extId: string;
  itemId: string;
  mediaId: number;
  malId?: number | null;
  title: string;
  cover?: string;
  total?: number | null;
  /** Episodes watched / chapters read. */
  progress: number;
}

export function EpisodeList({ t }: { t: UnitTarget }) {
  const audio = useAppState((s) => s.settings.audio);
  const watch = useAppState((s) => s.watch);
  const [episodes, setEpisodes] = useState<ExtEpisode[] | null>(null);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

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
    if (!episodes) return;
    openPlayer({
      kind: 'online',
      mediaId: t.mediaId,
      malId: t.malId,
      title: t.title,
      cover: t.cover,
      totalEpisodes: t.total,
      extId: t.extId,
      itemId: t.itemId,
      episodes,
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
  const downloadUnwatched = async () => {
    const todo = (episodes ?? []).filter((e) => e.number > t.progress);
    if (!todo.length) return toast('No unwatched episodes to download');
    toast(`Queued ${todo.length} episodes`, 'success');
    for (const ep of todo) await download(ep, true);
  };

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
        <button className="btn sm glass" onClick={downloadUnwatched}>
          <IDownload size={14} /> Download unwatched
        </button>
      </div>
      <div className="ep-grid">
        {episodes.map((ep, i) => {
          const w = watch[`${t.mediaId}:${ep.number}`];
          const watched = ep.number <= t.progress;
          const missingAudio = ep.audio && !ep.audio.includes(audio);
          return (
            <div key={ep.id} className={cx('ep glass', watched && 'watched', missingAudio && 'dim')} onClick={() => play(i)}>
              <div className="ep-num">{ep.number}</div>
              <div className="ep-body">
                <div className="ep-title">{ep.title || `Episode ${ep.number}`}</div>
                <div className="ep-tags">
                  {(ep.audio ?? []).map((a) => (
                    <span key={a} className={cx('tag', a === audio && 'on')}>
                      {a.toUpperCase()}
                    </span>
                  ))}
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
  const downloadUnread = async () => {
    const todo = (chapters ?? []).filter((c) => c.number > t.progress);
    if (!todo.length) return toast('No unread chapters to download');
    toast(`Queued ${todo.length} chapters`, 'success');
    for (const c of todo) await download(c, true);
  };

  if (error) return <ErrorBox error={error} onRetry={() => setReload((x) => x + 1)} />;
  if (!chapters) return <div className="center-pad"><Spinner /></div>;
  if (!chapters.length) return <div className="center-pad muted">This source has no chapters for this title.</div>;

  const nextIdx = chapters.findIndex((c) => c.number > t.progress);
  const shown = desc ? [...chapters].reverse() : chapters;
  return (
    <>
      <div className="unit-actions">
        {nextIdx >= 0 && (
          <button className="btn sm primary" onClick={() => read(nextIdx)}>
            <IBook size={14} /> {t.progress ? `Continue: Ch ${chapters[nextIdx].number}` : 'Start reading'}
          </button>
        )}
        <button className="btn sm glass" onClick={downloadUnread}>
          <IDownload size={14} /> Download unread
        </button>
        <div className="spacer" />
        <button className="btn sm glass" onClick={() => setDesc(!desc)}>
          {desc ? 'Newest first' : 'Oldest first'}
        </button>
      </div>
      <div className="ch-list">
        {shown.map((ch) => {
          const i = chapters.indexOf(ch);
          const isRead = ch.number <= t.progress;
          const pos = readPos[`${t.mediaId}:c${ch.number}`];
          return (
            <div key={ch.id} className={cx('ch glass', isRead && 'watched')} onClick={() => read(i)}>
              <div className="ch-body">
                <div className="ch-title">
                  {ch.volume ? `Vol. ${ch.volume} ` : ''}Ch. {ch.number}
                  {ch.title && ch.title !== `Chapter ${ch.number}` ? <span className="muted"> · {ch.title}</span> : null}
                </div>
                <div className="small muted">
                  {[ch.group, ch.date ? new Date(ch.date).toLocaleDateString() : null].filter(Boolean).join(' · ')}
                  {pos && !isRead && pos.page > 0 ? ` · Page ${pos.page + 1}/${pos.total}` : ''}
                </div>
              </div>
              {isRead && (
                <span className="tag ok">
                  <ICheck size={11} /> Read
                </span>
              )}
              <button
                className="icon-btn"
                title="Download for offline"
                onClick={(e) => {
                  e.stopPropagation();
                  void download(ch);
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
