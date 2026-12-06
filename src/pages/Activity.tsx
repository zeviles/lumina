// Updates (new episodes / chapters on your sources) and History (recently watched / read).
import { checkLibraryUpdates, useCheckingUpdates } from '../lib/library';
import { navigate } from '../nav';
import { setState, useAppState, type HistoryItem } from '../state';
import { Empty, Spinner } from '../components/ui';
import { IBell, IClock, IRefresh, ITrash } from '../components/icons';

const ago = (t: number) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(t).toLocaleDateString();
};

const openTitle = (mediaId: number, extId?: string, itemId?: string, title?: string, cover?: string) => {
  if (mediaId > 0) navigate({ name: 'anime', id: mediaId });
  else if (extId && itemId) navigate({ name: 'sourceItem', extId, itemId, title, cover });
};

export function Updates() {
  const updates = useAppState((s) => s.updates);
  const last = useAppState((s) => s.lastUpdateCheck);
  const local = useAppState((s) => s.localLibrary);
  const checking = useCheckingUpdates();
  return (
    <div className="page">
      <div className="page-head">
        <h1>Updates</h1>
        <div className="row-actions">
          <span className="muted small">{last ? `Checked ${ago(last)}` : 'Not checked yet'}</span>
          {updates.length > 0 && (
            <button className="btn sm glass" onClick={() => setState('updates', [])}>
              Clear
            </button>
          )}
          <button className="btn sm primary" onClick={() => checkLibraryUpdates()} disabled={checking}>
            {checking ? <Spinner size={14} /> : <IRefresh size={14} />} Check now
          </button>
        </div>
      </div>
      {!updates.length ? (
        <Empty title="No new episodes or chapters" icon={<IBell size={34} />}>
          Lumina checks the sources of titles in your library (and ones you've started) for new episodes and chapters.
          {!Object.keys(local).length && ' Add titles with “Add to library” to follow them.'}
        </Empty>
      ) : (
        <div className="activity-list">
          {updates.map((u) => {
            const src = Object.values(local).find((e) => e.key === u.key);
            return (
              <button key={`${u.mediaId}:${u.extId}`} className="activity glass" onClick={() => openTitle(u.mediaId, src?.extId, src?.itemId, u.title, u.cover)}>
                {u.cover ? <img src={u.cover} alt="" /> : <div className="img-ph" />}
                <div>
                  <b>{u.title}</b>
                  <div className="small">
                    {u.count} new {u.kind === 'manga' ? 'chapter' : 'episode'}
                    {u.count > 1 ? 's' : ''} · latest {u.kind === 'manga' ? 'Ch' : 'Ep'} {u.latest}
                  </div>
                  <div className="small muted">{ago(u.at)}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function History() {
  const history = useAppState((s) => s.history);
  const remove = (h: HistoryItem) => setState('history', history.filter((x) => x.key !== h.key));
  const groups = new Map<string, HistoryItem[]>();
  for (const h of history) {
    const d = new Date(h.at);
    const label = d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    groups.set(label, [...(groups.get(label) ?? []), h]);
  }
  return (
    <div className="page">
      <div className="page-head">
        <h1>History</h1>
        {history.length > 0 && (
          <button className="btn sm glass" onClick={() => confirm('Clear all history?') && setState('history', [])}>
            Clear all
          </button>
        )}
      </div>
      {!history.length && (
        <Empty title="Nothing watched or read yet" icon={<IClock size={34} />}>
          Episodes you watch and chapters you read show up here.
        </Empty>
      )}
      {[...groups.entries()].map(([label, items]) => (
        <section key={label}>
          <h3 className="group-head">{label}</h3>
          <div className="activity-list">
            {items.map((h) => (
                <div key={h.key} className="activity glass" onClick={() => openTitle(h.mediaId, h.extId, h.itemId, h.title, h.cover)}>
                  {h.cover ? <img src={h.cover} alt="" /> : <div className="img-ph" />}
                  <div>
                    <b>{h.title}</b>
                    <div className="small">
                      {h.kind === 'manga' ? 'Chapter' : 'Episode'} {h.number}
                      {h.label ? ` · ${h.label}` : ''}
                    </div>
                    <div className="small muted">{new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div>
                  </div>
                  <div className="spacer" />
                  <button
                    className="icon-btn"
                    title="Remove from history"
                    onClick={(e) => {
                      e.stopPropagation();
                      remove(h);
                    }}
                  >
                    <ITrash size={16} />
                  </button>
                </div>
              ))}
          </div>
        </section>
      ))}
    </div>
  );
}
