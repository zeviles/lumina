import { SourceImg } from '../components/Cover';
import { inWords, pushReminders } from '../lib/reminders';
// Updates (new episodes / chapters on your sources) and History (recently watched / read).
import { checkLibraryUpdates, useCheckingUpdates } from '../lib/library';
import { navigate, useKept } from '../nav';
import { useMemo, useState } from 'react';
import { removeHistory, setState, updateSettings, useAppState, type HistoryItem } from '../state';
import { cx } from '../lib/util';
import { spell, watchStats } from '../lib/watchStats';
import { episodeLabel } from '../lib/episodeMeta';
import { AiringWeek } from '../components/AiringWeek';
import { Empty, Segmented, Spinner } from '../components/ui';
import { IBell, IChart, IClock, IEye, IRefresh, ITrash } from '../components/icons';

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

/** Everything you asked to be reminded of, the soonest first; what came out stays on top for two weeks. */
function Reminders() {
  const all = useAppState((s) => s.settings.reminders) ?? {};
  const list = Object.entries(all).map(([id, r]) => ({ id: Number(id), ...r })).sort((a, b) => Number(!!b.out) - Number(!!a.out) || (a.due ?? Infinity) - (b.due ?? Infinity) || b.at - a.at);
  if (!list.length)
    return (
      <Empty title="No reminders" icon={<IBell size={34} />}>
        Open a title that isn't out yet, or one that is airing, and press “Remind me”. Lumina tells you when it's there, on your phone also while it's closed.
      </Empty>
    );
  const drop = (id: number) => {
    const next = { ...all };
    delete next[id];
    updateSettings({ reminders: next });
    void pushReminders();
  };
  return (
    <div className="activity-list">
      {list.map((r) => (
        <div className="activity-row" key={r.id}>
          <button className="activity glass" onClick={() => navigate({ name: 'anime', id: r.id })}>
            <SourceImg src={r.cover} wide={46} />
            <div>
              <b>{r.title}</b>
              <div className="small">{r.out ? 'Out now' : r.due ? `${r.ep && r.what === 'each' ? `Episode ${r.ep}` : 'Out'} ${inWords(r.due, r.day)}` : r.what === 'each' ? 'Every new episode' : 'No date yet'}</div>
              <div className="small muted">{r.due ? new Date(r.due).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) : `Asked for ${ago(r.at)}`}</div>
            </div>
          </button>
          <button className="icon-btn" onClick={() => drop(r.id)} aria-label={`Remove the reminder for ${r.title}`} title="Remove"><ITrash size={16} /></button>
        </div>
      ))}
    </div>
  );
}

export function Updates() {
  const updates = useAppState((s) => s.updates);
  const last = useAppState((s) => s.lastUpdateCheck);
  const local = useAppState((s) => s.localLibrary);
  const checking = useCheckingUpdates();
  const [tab, setTab] = useKept<'new' | 'airing' | 'remind'>('tab', 'new');
  const tabs = <Segmented<'new' | 'airing' | 'remind'> size="sm" value={tab} onChange={setTab} options={[{ value: 'new', label: 'For you' }, { value: 'airing', label: 'Airing' }, { value: 'remind', label: 'Reminders' }]} />;
  if (tab === 'remind')
    return (
      <div className="page">
        <div className="page-head">
          <h1>Updates</h1>
          <div className="row-actions">{tabs}</div>
        </div>
        <Reminders />
      </div>
    );
  if (tab === 'airing')
    return (
      <div className="page">
        <div className="page-head">
          <h1>Updates</h1>
          <div className="row-actions">{tabs}</div>
        </div>
        <AiringWeek />
      </div>
    );
  return (
    <div className="page">
      <div className="page-head">
        <h1>Updates</h1>
        <div className="row-actions">
          {tabs}
          <span className="muted small checked">{last ? `Checked ${ago(last)}` : 'Not checked yet'}</span>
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
            const src = local[u.key];
            return (
              <button key={`${u.mediaId}:${u.extId}`} className="activity glass" onClick={() => openTitle(u.mediaId, src?.extId ?? u.extId, src?.itemId ?? u.itemId, u.title, u.cover)}>
                <SourceImg src={u.cover} wide={46} />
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
  const installed = useAppState((s) => s.installed);
  const hidden = useAppState((s) => s.settings.historyHiddenExts) ?? [];
  const watch = useAppState((s) => s.watch);
  const readPos = useAppState((s) => s.readPos);
  const stats = useMemo(() => watchStats({ watch, readPos }), [watch, readPos]);
  const [manage, setManage] = useState(false);
  const [only, setOnly] = useKept('only', '');
  const [text, setText] = useKept('text', '');
  const words = text.trim().toLowerCase();
  const remove = (h: HistoryItem) => removeHistory((x) => x.key === h.key);
  const nameOf = (id?: string) => (id ? installed[id]?.name ?? id : 'Downloads / other');

  // History per source, for the "By source" panel.
  const bySource = new Map<string, number>();
  for (const h of history) bySource.set(h.extId ?? '', (bySource.get(h.extId ?? '') ?? 0) + 1);
  for (const id of hidden) if (!bySource.has(id)) bySource.set(id, 0);
  const sources = [...bySource.entries()].sort((a, b) => nameOf(a[0]).localeCompare(nameOf(b[0])));

  const clearSource = (id: string) => {
    if (!confirm(`Delete all history from ${nameOf(id)}?`)) return;
    removeHistory((h) => (h.extId ?? '') === id);
    if (only === id) setOnly('');
  };
  const toggleHidden = (id: string) =>
    updateSettings({ historyHiddenExts: hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id] });

  const shown = history.filter((h) => !(h.extId && hidden.includes(h.extId)) && (!only || (h.extId ?? '') === only) && (!words || h.title.toLowerCase().includes(words)));
  const groups = new Map<string, HistoryItem[]>();
  for (const h of shown) {
    const d = new Date(h.at);
    const label = d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    groups.set(label, [...(groups.get(label) ?? []), h]);
  }
  return (
    <div className="page">
      <div className="page-head">
        <h1>History</h1>
        <div className="row-actions">
          {history.length > 0 && <input className="input glass" placeholder="Find a title…" value={text} onChange={(e) => setText(e.target.value)} />}
          {sources.length > 0 && (
            <button className={cx('btn sm', manage ? 'primary' : 'glass')} onClick={() => setManage(!manage)}>
              <IEye size={14} /> By source
            </button>
          )}
          {history.length > 0 && (
            <button className="btn sm glass" onClick={() => confirm('Clear all history?') && removeHistory(() => true)}>
              Clear all
            </button>
          )}
        </div>
      </div>
      {(stats.seconds > 0 || stats.chapters > 0) && (
        <div className="stat-row">
          {([[spell(stats.seconds), 'watched'], [spell(stats.week), 'in the last 7 days'], [String(stats.episodes), stats.episodes === 1 ? 'episode finished' : 'episodes finished'], [String(stats.chapters), stats.chapters === 1 ? 'chapter read' : 'chapters read']] as const).map(([n, what]) => (
            <div key={what} className="stat glass">
              <b>{n}</b>
              <span className="muted small">{what}</span>
            </div>
          ))}
          <button className="stat glass stat-more" onClick={() => navigate({ name: 'stats' })}>
            <b><IChart size={20} /></b>
            <span className="small">Stats, badges and recaps</span>
          </button>
        </div>
      )}
      {manage && (
        <section className="glass card-section history-sources">
          <p className="muted small">
            Delete a source's history, or make a source private: private sources aren't shown here and nothing you watch or read on them is added.
          </p>
          {sources.map(([id, n]) => {
            const isHidden = !!id && hidden.includes(id);
            return (
              <div key={id || '_'} className={cx('hs-row', only === id && 'on')}>
                <button className="hs-name" onClick={() => setOnly(only === id ? '' : id)} title="Show only this source">
                  <b>{nameOf(id)}</b>
                  <span className="muted small">
                    {' '}· {n} {n === 1 ? 'title' : 'titles'}
                    {isHidden ? ' · private' : ''}
                  </span>
                </button>
                <div className="spacer" />
                {id && (
                  <button className={cx('btn sm', isHidden ? 'primary' : 'ghost')} onClick={() => toggleHidden(id)} title={isHidden ? 'Show this source in History again' : 'Hide this source and stop recording it'}>
                    <IEye size={14} /> {isHidden ? 'Private' : 'Hide'}
                  </button>
                )}
                <button className="btn sm ghost" disabled={!n} onClick={() => clearSource(id)} title="Delete this source's history">
                  <ITrash size={14} /> Delete
                </button>
              </div>
            );
          })}
        </section>
      )}
      {only && (
        <div className="match-line">
          <span className="muted">Showing only {nameOf(only)}.</span>
          <button className="btn sm glass" onClick={() => setOnly('')}>
            Show all
          </button>
        </div>
      )}
      {!shown.length && (
        <Empty title={history.length ? 'Nothing to show' : 'Nothing watched or read yet'} icon={<IClock size={34} />}>
          {history.length ? words ? 'No title in your history matches that.' : 'Everything here is from private sources or filtered out.' : 'Episodes you watch and chapters you read show up here.'}
        </Empty>
      )}
      {[...groups.entries()].map(([label, items]) => (
        <section key={label}>
          <h3 className="group-head">{label}</h3>
          <div className="activity-list">
            {items.map((h) => (
              <div key={h.key} className="activity glass" onClick={() => openTitle(h.mediaId, h.extId, h.itemId, h.title, h.cover)}>
                <SourceImg src={h.cover} wide={46} />
                <div>
                  <b>{h.title}</b>
                  <div className="small">
                    {h.kind === 'manga' ? `Chapter ${h.number}${h.label ? ` · ${h.label}` : ''}` : episodeLabel(h.label, h.number)}
                  </div>
                  <div className="small muted">
                    {new Date(h.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    {h.extId ? ` · ${nameOf(h.extId)}` : ''}
                  </div>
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
