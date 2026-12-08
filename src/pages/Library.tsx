import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from '../lib/toast';
import { fetchLibrary, loginAniList, statusLabel, titleOf, visible, type LibraryEntry, type ListStatus } from '../lib/anilist';
import { deleteCategory, moveCategory, createCategory, updateCategory } from '../lib/library';
import { requirePin, usePinUnlocked, lockNow, pinEnabled } from '../lib/pin';
import { AnimeCard } from '../components/AnimeCard';
import { Empty, ErrorBox, Modal, Segmented, SkeletonCards } from '../components/ui';
import { IChevronL, IChevronR, ILibrary, ILock, IRefresh, ISettings, ITrash } from '../components/icons';
import { navigate } from '../nav';
import { getState, updateSettings, useAppState, type LocalEntry, type MediaKind } from '../state';
import { cx } from '../lib/util';
import { useDownloads } from './Downloads';
import { usePersisted } from '../lib/persist';

const ORDER: ListStatus[] = ['CURRENT', 'REPEATING', 'PLANNING', 'PAUSED', 'COMPLETED', 'DROPPED'];
type Filter = 'all' | 'downloaded' | 'ongoing' | 'completed' | 'tracked';

/** Tab ids: 'st:<STATUS>', 'list:<custom list>', 'saved', 'cat:<id>' */
export function Library() {
  const auth = useAppState((s) => s.auth);
  const kind = useAppState((s) => s.settings.kind);
  const local = useAppState((s) => s.localLibrary);
  const categories = useAppState((s) => s.categories);
  const entryCats = useAppState((s) => s.entryCategories);
  const unlocked = usePinUnlocked();
  useAppState((s) => s.settings.showAdult);
  useAppState((s) => s.settings.blockedTags);
  const [entries, setEntries] = useState<LibraryEntry[] | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState(auth ? 'st:CURRENT' : 'saved');
  const [text, setText] = useState('');
  const [filter, setFilter] = usePersisted<Filter>('library.filter', 'all');
  const [manage, setManage] = useState(false);
  const [tasks] = useDownloads();

  const load = useCallback(
    (fresh = false) => {
      if (!auth) return setEntries([]);
      setError('');
      setEntries(null);
      fetchLibrary(kind, undefined, fresh).then(setEntries, (e) => setError(e.message));
    },
    [auth, kind],
  );
  useEffect(() => load(), [load]);

  const hiddenCats = useMemo(() => new Set(categories.filter((c) => c.hidden).map((c) => c.id)), [categories]);
  const isHiddenKey = (key: string) => !unlocked && (entryCats[key] ?? []).some((c) => hiddenCats.has(c));
  const downloaded = useMemo(() => new Set(tasks.filter((t) => t.status === 'done').map((t) => t.mediaId)), [tasks]);
  const customLists = useMemo(() => [...new Set((entries ?? []).flatMap((e) => e.lists))].sort(), [entries]);
  const localOfKind = Object.values(local).filter((e) => e.kind === kind);

  // Everything we can show, keyed by library key.
  const all = useMemo(() => {
    const m = new Map<string, { key: string; ani?: LibraryEntry; local?: LocalEntry }>();
    for (const e of entries ?? []) m.set(`al:${e.media.id}`, { key: `al:${e.media.id}`, ani: e });
    for (const e of localOfKind) m.set(e.key, { ...(m.get(e.key) ?? { key: e.key }), local: e });
    return m;
  }, [entries, localOfKind]);

  const f = text.trim().toLowerCase();
  const pass = (x: { key: string; ani?: LibraryEntry; local?: LocalEntry }) => {
    if (isHiddenKey(x.key)) return false;
    if (x.ani && !visible(x.ani.media)) return false;
    if (!x.ani && x.local?.nsfw && !useAppStateSnapshot().showAdult) return false;
    const title = x.ani ? titleOf(x.ani.media) : x.local?.title ?? '';
    if (f && !title.toLowerCase().includes(f)) return false;
    const mediaId = x.ani?.media.id ?? x.local?.mediaId ?? 0;
    const status = x.ani?.media.status ?? x.local?.status;
    if (filter === 'downloaded' && !downloaded.has(mediaId)) return false;
    if (filter === 'ongoing' && status !== 'RELEASING') return false;
    if (filter === 'completed' && status !== 'FINISHED') return false;
    if (filter === 'tracked' && !x.ani) return false;
    return true;
  };

  const list = [...all.values()].filter((x) => {
    if (tab.startsWith('st:')) return x.ani?.status === tab.slice(3);
    if (tab.startsWith('list:')) return x.ani?.lists.includes(tab.slice(5));
    if (tab === 'saved') return !!x.local;
    if (tab.startsWith('cat:')) return (entryCats[x.key] ?? []).includes(tab.slice(4));
    return false;
  });
  const shown = list.filter(pass);

  const count = (pred: (x: { key: string; ani?: LibraryEntry; local?: LocalEntry }) => boolean) => [...all.values()].filter((x) => pred(x) && pass(x)).length;

  const openTab = async (id: string) => {
    if (id.startsWith('cat:') && hiddenCats.has(id.slice(4)) && !(await requirePin('Enter your PIN to open this hidden category'))) return;
    setTab(id);
  };

  if (!auth && !localOfKind.length && !categories.length)
    return (
      <div className="page">
        <KindSwitch kind={kind} />
        <Empty title="Your library is empty" icon={<ILibrary size={34} />}>
          Log in with AniList to sync your lists, or use “Add to library” on any title to save it here.
          <div style={{ marginTop: 16 }}>
            <button
              className="btn primary"
              onClick={() =>
                loginAniList('window').then(
                  (u) => toast(`Logged in as ${u.name}`, 'success'),
                  (e) => toast(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error'),
                )
              }
            >
              Log in with AniList
            </button>
          </div>
        </Empty>
      </div>
    );

  return (
    <div className="page">
      <div className="page-head">
        <h1>Library</h1>
        <div className="row-actions">
          <KindSwitch kind={kind} />
          <input className="input glass" placeholder="Filter…" value={text} onChange={(e) => setText(e.target.value)} />
          <select className="input glass" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All</option>
            <option value="downloaded">Downloaded</option>
            <option value="ongoing">{kind === 'manga' ? 'Publishing' : 'Airing'}</option>
            <option value="completed">Finished</option>
            <option value="tracked">Tracked on AniList</option>
          </select>
          {pinEnabled() && unlocked && hiddenCats.size > 0 && (
            <button className="icon-btn glass" onClick={() => (lockNow(), tab.startsWith('cat:') && hiddenCats.has(tab.slice(4)) && setTab('saved'))} title="Lock hidden categories">
              <ILock size={18} />
            </button>
          )}
          <button className="icon-btn glass" onClick={() => setManage(true)} title="Manage categories">
            <ISettings size={18} />
          </button>
          {auth && (
            <button className="icon-btn glass" onClick={() => load(true)} title="Sync from AniList">
              <IRefresh size={18} />
            </button>
          )}
        </div>
      </div>
      <div className="tabs glass">
        {auth &&
          ORDER.map((st) => (
            <button key={st} className={cx(tab === `st:${st}` && 'on')} onClick={() => openTab(`st:${st}`)}>
              {statusLabel(st, kind)} <span className="count">{count((x) => x.ani?.status === st)}</span>
            </button>
          ))}
        {customLists.map((l) => (
          <button key={l} className={cx(tab === `list:${l}` && 'on')} onClick={() => openTab(`list:${l}`)}>
            {l} <span className="count">{count((x) => !!x.ani?.lists.includes(l))}</span>
          </button>
        ))}
        <button className={cx(tab === 'saved' && 'on')} onClick={() => openTab('saved')}>
          Saved <span className="count">{count((x) => !!x.local)}</span>
        </button>
        {categories.map((c) => (
          <button key={c.id} className={cx(tab === `cat:${c.id}` && 'on')} onClick={() => openTab(`cat:${c.id}`)}>
            {c.hidden && <ILock size={13} />} {c.name}
            {(!c.hidden || unlocked) && <span className="count">{count((x) => (entryCats[x.key] ?? []).includes(c.id))}</span>}
          </button>
        ))}
      </div>
      {error && <ErrorBox error={error} onRetry={() => load(true)} />}
      {auth && !entries && !error && tab.startsWith('st:') ? (
        <SkeletonCards count={12} />
      ) : shown.length ? (
        <div className="grid">
          {shown.map((x) =>
            x.ani ? (
              <AnimeCard key={x.key} media={x.ani.media} progress={x.ani.progress} />
            ) : (
              <LocalCard key={x.key} e={x.local!} />
            ),
          )}
        </div>
      ) : (
        <div className="center-pad muted">Nothing here yet.</div>
      )}
      {manage && <ManageCategories onClose={() => setManage(false)} />}
    </div>
  );
}

// Reads the current setting inside the filter callback (not a hook).
const useAppStateSnapshot = () => getState().settings;

function KindSwitch({ kind }: { kind: MediaKind }) {
  return (
    <Segmented<MediaKind>
      size="sm"
      value={kind}
      onChange={(k) => updateSettings({ kind: k })}
      options={[
        { value: 'anime', label: 'Anime' },
        { value: 'manga', label: 'Manga' },
      ]}
    />
  );
}

function LocalCard({ e }: { e: LocalEntry }) {
  const blur = useAppState((s) => s.settings.blurAdult) && !!e.nsfw;
  const open = () =>
    e.mediaId > 0 ? navigate({ name: 'anime', id: e.mediaId }) : navigate({ name: 'sourceItem', extId: e.extId!, itemId: e.itemId!, title: e.title, cover: e.cover });
  return (
    <div className="card" onClick={open}>
      <div className={blur ? 'card-img blur-adult' : 'card-img'}>
        {e.cover ? <img src={e.cover} alt="" loading="lazy" draggable={false} /> : <div className="img-ph" />}
        <div className="card-shine" />
        {e.nsfw && <span className="chip adult">18+</span>}
        {e.mediaId < 0 && <span className="chip badge">Source</span>}
      </div>
      <div className="card-title">{e.title}</div>
      <div className="card-sub">{e.kind === 'manga' ? 'Manga' : 'Anime'}</div>
    </div>
  );
}

function ManageCategories({ onClose }: { onClose: () => void }) {
  const categories = useAppState((s) => s.categories);
  const hasPin = !!useAppState((s) => s.settings.pinHash);
  const [name, setName] = useState('');
  return (
    <Modal title="Categories" onClose={onClose}>
      <div className="cat-pick">
        {categories.map((c, i) => (
          <div key={c.id} className="cat-row glass">
            <input className="input" value={c.name} onChange={(e) => updateCategory(c.id, { name: e.target.value })} />
            <button
              className={cx('icon-btn', c.hidden && 'active')}
              title={hasPin ? (c.hidden ? 'Hidden (needs PIN)' : 'Hide behind PIN') : 'Set a PIN in Settings to hide categories'}
              disabled={!hasPin && !c.hidden}
              onClick={async () => {
                if (c.hidden && !(await requirePin('Enter your PIN to unhide this category'))) return;
                updateCategory(c.id, { hidden: !c.hidden });
              }}
            >
              <ILock size={16} />
            </button>
            <button className="icon-btn" disabled={i === 0} onClick={() => moveCategory(c.id, -1)} title="Move up">
              <IChevronL size={16} style={{ transform: 'rotate(90deg)' }} />
            </button>
            <button className="icon-btn" disabled={i === categories.length - 1} onClick={() => moveCategory(c.id, 1)} title="Move down">
              <IChevronR size={16} style={{ transform: 'rotate(90deg)' }} />
            </button>
            <button className="icon-btn danger" onClick={() => deleteCategory(c.id)} title="Delete category">
              <ITrash size={16} />
            </button>
          </div>
        ))}
        {!categories.length && <div className="muted small">No categories yet.</div>}
      </div>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) createCategory(name);
          setName('');
        }}
      >
        <input className="input glass" placeholder="New category" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Add</button>
      </form>
      <p className="muted small">Add titles to categories from their page (“Categories” button). Hidden categories need your PIN to open.</p>
    </Modal>
  );
}
