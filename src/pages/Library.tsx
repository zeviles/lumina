import { useCallback, useEffect, useMemo, useState } from 'react';
import { fetchLibrary, STATUS_LABEL, titleOf, visible, type LibraryEntry, type ListStatus } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { Empty, ErrorBox, Spinner } from '../components/ui';
import { ILibrary, IRefresh } from '../components/icons';
import { navigate } from '../nav';
import { useAppState } from '../state';
import { cx } from '../lib/util';

const ORDER: ListStatus[] = ['CURRENT', 'REPEATING', 'PLANNING', 'PAUSED', 'COMPLETED', 'DROPPED'];

export function Library() {
  const auth = useAppState((s) => s.auth);
  useAppState((s) => s.settings.showAdult);
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<ListStatus>('CURRENT');
  const [filter, setFilter] = useState('');

  const load = useCallback(
    (fresh = false) => {
      if (!auth) return;
      setError('');
      fetchLibrary(undefined, fresh).then(setEntries, (e) => setError(e.message));
    },
    [auth],
  );
  useEffect(() => load(), [load]);

  const counts = useMemo(() => {
    const c: Partial<Record<ListStatus, number>> = {};
    for (const e of entries ?? []) if (visible(e.media)) c[e.status] = (c[e.status] ?? 0) + 1;
    return c;
  }, [entries]);

  if (!auth)
    return (
      <Empty title="Log in with AniList to see your library" icon={<ILibrary size={34} />}>
        Your lists, progress and scores sync from AniList, so they're the same on every device.
        <div style={{ marginTop: 16 }}>
          <button className="btn primary" onClick={() => navigate({ name: 'settings' })}>
            Go to Settings
          </button>
        </div>
      </Empty>
    );
  if (error) return <ErrorBox error={error} onRetry={() => load(true)} />;
  if (!entries) return <div className="center-fill"><Spinner /></div>;

  const f = filter.trim().toLowerCase();
  const list = entries.filter((e) => e.status === tab && visible(e.media) && (!f || titleOf(e.media).toLowerCase().includes(f)));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Library</h1>
        <div className="row-actions">
          <input className="input glass" placeholder="Filter…" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <button className="icon-btn glass" onClick={() => load(true)} title="Sync from AniList">
            <IRefresh size={18} />
          </button>
        </div>
      </div>
      <div className="tabs glass">
        {ORDER.map((s) => (
          <button key={s} className={cx(tab === s && 'on')} onClick={() => setTab(s)}>
            {STATUS_LABEL[s]} <span className="count">{counts[s] ?? 0}</span>
          </button>
        ))}
      </div>
      {list.length ? (
        <div className="grid">
          {list.map((e) => (
            <AnimeCard key={e.id} media={e.media} progress={e.progress} />
          ))}
        </div>
      ) : (
        <div className="center-pad muted">Nothing here yet.</div>
      )}
    </div>
  );
}
