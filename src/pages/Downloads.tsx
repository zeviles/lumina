import { useMemo, useState } from 'react';
import type { DownloadTask } from '../types';
import { openPlayer, openReader } from '../nav';
import { formatBytes, cx } from '../lib/util';
import { forgetTask, isFailed, retryDownload, retryFailed, useDownloadTasks } from '../lib/downloads';
import { toast } from '../lib/toast';
import { Empty, Spinner } from '../components/ui';
import { useAppState } from '../state';
import { IBook, IDownload, IFolder, IPlay, IRefresh, ITrash, IX } from '../components/icons';

export function useDownloads() {
  return [useDownloadTasks()] as const;
}

const retryToast = (r: { ok: number; failed: number; errors: string[] }) => {
  if (r.ok) toast(`Retrying ${r.ok} download${r.ok > 1 ? 's' : ''}: what was already saved is kept`, 'success');
  if (r.failed) toast(r.errors[0] + (r.failed > 1 ? ` (and ${r.failed - 1} more)` : ''), 'error');
};

const STATUS_TEXT: Record<DownloadTask['status'], string> = {
  queued: 'Queued',
  downloading: 'Downloading',
  done: 'Ready offline',
  error: 'Failed',
  canceled: 'Canceled',
};

export function Downloads() {
  const tasks = useDownloadTasks();
  const history = useAppState((s) => s.history);
  const [busy, setBusy] = useState<string | null>(null);
  /** Manga books whose chapter list is open. */
  const [openBooks, setOpenBooks] = useState<Record<number, boolean>>({});
  const saveBook = async (list: DownloadTask[]) => {
    const done = list.filter((t) => t.status === 'done');
    setBusy(`b${list[0].mediaId}`);
    try {
      const where = await window.lumina.dl.exportBook!(done.map((t) => t.id), list[0].title);
      if (where) toast(`Saved ${done.length} chapter${done.length > 1 ? 's' : ''} as one book: ${where}`, 'success');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };
  const failedCount = tasks.filter(isFailed).length;
  const retryAll = async (mediaId?: number) => {
    setBusy(mediaId == null ? 'all' : `m${mediaId}`);
    try {
      retryToast(await retryFailed(mediaId));
    } finally {
      setBusy(null);
    }
  };
  const retryOne = async (t: DownloadTask) => {
    setBusy(t.id);
    try {
      await retryDownload(t);
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const groups = useMemo(() => {
    const m = new Map<number, DownloadTask[]>();
    for (const t of tasks) m.set(t.mediaId, [...(m.get(t.mediaId) ?? []), t]);
    for (const list of m.values()) list.sort((a, b) => a.episode - b.episode);
    return [...m.values()];
  }, [tasks]);

  const remove = async (t: DownloadTask) => {
    await window.lumina.dl.remove(t.id);
    forgetTask(t.id);
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Downloads</h1>
        <div className="row-actions">
          {failedCount > 0 && (
            <button className="btn primary" disabled={busy === 'all'} onClick={() => retryAll()} title="Resume every download that stopped (pages and parts already saved aren't downloaded again)">
              {busy === 'all' ? <Spinner size={16} /> : <IRefresh size={16} />} Retry failed ({failedCount})
            </button>
          )}
          {window.lumina.canOpenFolder && (
            <button className="btn glass" onClick={() => window.lumina.dl.openFolder()}>
              <IFolder size={16} /> Open folder
            </button>
          )}
        </div>
      </div>
      {!tasks.length && (
        <Empty title="No downloads yet" icon={<IDownload size={34} />}>
          Use the download button next to an episode or chapter to save it for offline viewing.
        </Empty>
      )}
      {groups.map((list) => {
        const first = list[0];
        const ready = list.filter((t) => t.status === 'done');
        const failed = list.filter(isFailed);
        const isBook = first.kind === 'images';
        // A manga is one book: Continue opens the chapter you're on (or the next downloaded one).
        const lastRead = isBook ? history.find((h) => h.mediaId === first.mediaId && h.kind === 'manga')?.number ?? 0 : 0;
        const resume = ready.find((t) => t.episode === lastRead) ?? ready.find((t) => t.episode > lastRead) ?? ready[0];
        const showList = !isBook || list.length <= 3 || !!openBooks[first.mediaId];
        const visible = showList ? list : list.filter((t) => t.status !== 'done');
        return (
          <section key={first.mediaId} className="dl-group glass">
            <div className="dl-head">
              {first.cover && <img src={first.cover} alt="" />}
              <div>
                <h3>{first.title}</h3>
                <div className="muted small">
                  {ready.length} of {list.length} ready{failed.length ? ` · ${failed.length} stopped` : ''} · {formatBytes(list.reduce((s, t) => s + t.bytes, 0))}
                </div>
              </div>
              <div className="spacer" />
              {isBook && resume && (
                <button className="btn sm primary" onClick={() => openReader({ kind: 'offline', task: resume, queue: ready })}>
                  <IBook size={14} /> {lastRead && resume.episode >= lastRead ? `Continue Ch ${resume.episode}` : 'Read'}
                </button>
              )}
              {isBook && ready.length > 0 && window.lumina.dl.exportBook && (
                <button className="btn sm glass" disabled={busy === `b${first.mediaId}`} onClick={() => saveBook(list)} title="Save every downloaded chapter as one .cbz book (opens in any comic reader)">
                  {busy === `b${first.mediaId}` ? <Spinner size={14} /> : <IDownload size={14} />} Save as .cbz
                </button>
              )}
              {failed.length > 0 && (
                <button className="btn sm glass" disabled={busy === `m${first.mediaId}`} onClick={() => retryAll(first.mediaId)}>
                  {busy === `m${first.mediaId}` ? <Spinner size={14} /> : <IRefresh size={14} />} Retry {failed.length}
                </button>
              )}
            </div>
            {isBook && list.length > 3 && (
              <button className="btn sm ghost dl-toggle" onClick={() => setOpenBooks((o) => ({ ...o, [first.mediaId]: !o[first.mediaId] }))}>
                {showList ? 'Hide chapters' : `Show all ${list.length} chapters`}
              </button>
            )}
            {visible.map((t) => (
              <div key={t.id} className={cx('dl-item', t.status)}>
                <button
                  className="icon-btn"
                  disabled={t.status !== 'done'}
                  title={t.kind === 'images' ? 'Read offline' : 'Play offline'}
                  onClick={() =>
                    t.kind === 'images'
                      ? openReader({ kind: 'offline', task: t, queue: ready })
                      : openPlayer({ kind: 'offline', task: t, queue: ready })
                  }
                >
                  {t.kind === 'images' ? <IBook size={18} /> : <IPlay size={18} />}
                </button>
                <div className="dl-body">
                  <div>
                    <b>{t.kind === 'images' ? 'Chapter' : 'Episode'} {t.episode}</b>
                    {t.episodeTitle && <span className="muted"> · {t.episodeTitle}</span>}
                    {t.audio && <span className="tag on">{t.audio.toUpperCase()}</span>}
                  </div>
                  <div className="dl-bar">
                    <span style={{ width: `${Math.round(t.progress * 100)}%` }} />
                  </div>
                  <div className="muted small">
                    {STATUS_TEXT[t.status]}
                    {t.status === 'downloading' && ` · ${Math.round(t.progress * 100)}%`} · {formatBytes(t.bytes)}
                    {t.error && t.status === 'error' && <span className="err-text"> · {t.error}</span>}
                  </div>
                </div>
                {(t.status === 'downloading' || t.status === 'queued') && (
                  <button className="icon-btn" title="Cancel" onClick={() => window.lumina.dl.cancel(t.id)}>
                    <IX size={18} />
                  </button>
                )}
                {isFailed(t) && (
                  <button className="icon-btn" title="Retry: continues where it stopped" disabled={busy === t.id} onClick={() => retryOne(t)}>
                    {busy === t.id ? <Spinner size={16} /> : <IRefresh size={18} />}
                  </button>
                )}
                <button className="icon-btn danger" title="Delete" onClick={() => remove(t)}>
                  <ITrash size={18} />
                </button>
              </div>
            ))}
          </section>
        );
      })}
    </div>
  );
}
