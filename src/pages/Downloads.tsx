import { useEffect, useMemo, useState } from 'react';
import type { DownloadTask } from '../types';
import { openPlayer, openReader } from '../nav';
import { formatBytes, cx } from '../lib/util';
import { Empty } from '../components/ui';
import { IBook, IDownload, IFolder, IPlay, ITrash, IX } from '../components/icons';

export function useDownloads() {
  const [tasks, setTasks] = useState<DownloadTask[]>([]);
  useEffect(() => {
    window.lumina.dl.list().then(setTasks);
    return window.lumina.dl.onUpdate((t) =>
      setTasks((prev) => (prev.some((p) => p.id === t.id) ? prev.map((p) => (p.id === t.id ? t : p)) : [t, ...prev])),
    );
  }, []);
  return [tasks, setTasks] as const;
}

const STATUS_TEXT: Record<DownloadTask['status'], string> = {
  queued: 'Queued',
  downloading: 'Downloading',
  done: 'Ready offline',
  error: 'Failed',
  canceled: 'Canceled',
};

export function Downloads() {
  const [tasks, setTasks] = useDownloads();

  const groups = useMemo(() => {
    const m = new Map<number, DownloadTask[]>();
    for (const t of tasks) m.set(t.mediaId, [...(m.get(t.mediaId) ?? []), t]);
    for (const list of m.values()) list.sort((a, b) => a.episode - b.episode);
    return [...m.values()];
  }, [tasks]);

  const remove = async (t: DownloadTask) => {
    await window.lumina.dl.remove(t.id);
    setTasks((prev) => prev.filter((p) => p.id !== t.id));
  };

  return (
    <div className="page">
      <div className="page-head">
        <h1>Downloads</h1>
        {window.lumina.canOpenFolder && (
          <button className="btn glass" onClick={() => window.lumina.dl.openFolder()}>
            <IFolder size={16} /> Open folder
          </button>
        )}
      </div>
      {!tasks.length && (
        <Empty title="No downloads yet" icon={<IDownload size={34} />}>
          Use the download button next to an episode or chapter to save it for offline viewing.
        </Empty>
      )}
      {groups.map((list) => {
        const first = list[0];
        const ready = list.filter((t) => t.status === 'done');
        return (
          <section key={first.mediaId} className="dl-group glass">
            <div className="dl-head">
              {first.cover && <img src={first.cover} alt="" />}
              <div>
                <h3>{first.title}</h3>
                <div className="muted small">
                  {ready.length} of {list.length} ready · {formatBytes(list.reduce((s, t) => s + t.bytes, 0))}
                </div>
              </div>
            </div>
            {list.map((t) => (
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
                    {t.error && <span className="err-text"> · {t.error}</span>}
                  </div>
                </div>
                {(t.status === 'downloading' || t.status === 'queued') && (
                  <button className="icon-btn" title="Cancel" onClick={() => window.lumina.dl.cancel(t.id)}>
                    <IX size={18} />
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
