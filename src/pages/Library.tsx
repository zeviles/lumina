import { SourceImg } from '../components/Cover';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '../lib/toast';
import { fetchLibrary, GENRES, loginAniList, unitCount, statusLabel, titleOf, visible, type LibraryEntry, type ListStatus } from '../lib/anilist';
import { deleteCategory, moveCategory, createCategory, updateCategory } from '../lib/library';
import { requirePin, usePinUnlocked, lockNow, pinEnabled } from '../lib/pin';
import { AnimeCard } from '../components/AnimeCard';
import { ErrorBox, Modal, Segmented, SkeletonCards, Toggle } from '../components/ui';
import { openShares } from '../lib/share';
import { IChevronL, IChevronR, IFilm, ILock, IPlus, IRefresh, ISettings, ITrash } from '../components/icons';
import { navigate, useKept } from '../nav';
import { getState, updateSettings, useAppState, type LocalEntry, type MediaKind } from '../state';
import { cx } from '../lib/util';
import { useDownloads } from './Downloads';
import { usePersisted } from '../lib/persist';
import { applySort, autoSort, planSort, type SortPlan } from '../lib/autoSort';

const ORDER: ListStatus[] = ['CURRENT', 'REPEATING', 'PLANNING', 'PAUSED', 'COMPLETED', 'DROPPED'];
type Filter = 'all' | 'downloaded' | 'ongoing' | 'completed' | 'tracked';
type Order = 'recent' | 'title' | 'score' | 'mine' | 'left';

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
  const hiddenTabs = useAppState((s) => s.settings.hiddenLibraryTabs) ?? [];
  const [tab, setTab] = useKept('tab', () => (getState().settings.hiddenLibraryTabs ?? []).includes('st:CURRENT') ? 'saved' : 'st:CURRENT');
  const [text, setText] = useKept('text', '');
  const [order, setOrder] = usePersisted<Order>('library.order', 'recent');
  const [genre, setGenre] = useKept('genre', '');
  const [filter, setFilter] = useKept<Filter>('filter', 'all');
  const [manage, setManage] = useState(false);
  const [tasks] = useDownloads();

  const asked = useRef(0);
  const load = useCallback(
    (fresh = false) => {
      if (!auth) {
        asked.current++;
        return setEntries([]);
      }
      setError('');
      setEntries(null);
      // Switched between anime and manga meanwhile: that answer is for the other one.
      const n = ++asked.current;
      fetchLibrary(kind, undefined, fresh).then(
        (l) => n === asked.current && setEntries(l),
        (e) => n === asked.current && setError(e.message),
      );
    },
    [auth, kind],
  );
  useEffect(() => load(), [load]);
  const autoOn = useAppState((s) => s.settings.autoCategories);
  const [sorting, setSorting] = useState(false);
  const localCount = Object.keys(local).length;
  useEffect(() => {
    if (!autoOn || !entries) return;
    void autoSort(kind, entries).then((n) => n && (setEntries((e) => e && [...e]), toast(`Sorted ${n} title${n > 1 ? 's' : ''} into your categories`, 'success')));
  }, [autoOn, entries === null, localCount, categories.length, kind]);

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
    if (!x.ani && x.local?.nsfw && !settingsNow().showAdult) return false;
    // Any of its names: "shingeki" finds Attack on Titan.
    const t = x.ani?.media.title;
    if (f && ![nameOf(x), t?.english, t?.romaji, t?.native, ...(x.ani?.media.synonyms ?? [])].some((n) => n?.toLowerCase().includes(f))) return false;
    if (genre && !(x.ani?.media.genres ?? []).includes(genre)) return false;
    const mediaId = x.ani?.media.id ?? x.local?.mediaId ?? 0;
    const status = x.ani?.media.status ?? x.local?.status;
    if (filter === 'downloaded' && !downloaded.has(mediaId)) return false;
    if (filter === 'ongoing' && status !== 'RELEASING') return false;
    if (filter === 'completed' && status !== 'FINISHED') return false;
    if (filter === 'tracked' && !x.ani) return false;
    return true;
  };

  const list = [...all.values()].filter((x) => {
    if (tab.startsWith('st:')) return listOf(x) === tab.slice(3);
    if (tab.startsWith('list:')) return x.ani?.lists.includes(tab.slice(5));
    if (tab === 'saved') return !!x.local && !listOf(x);
    if (tab.startsWith('cat:')) return (entryCats[x.key] ?? []).includes(tab.slice(4));
    return false;
  });
  const shown = list.filter(pass);
  const left = (x: { ani?: LibraryEntry }) => ((x.ani && unitCount(x.ani.media)) || Infinity) - (x.ani?.progress ?? 0);
  if (order === 'title') shown.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));
  if (order === 'score') shown.sort((a, b) => (b.ani?.media.averageScore ?? 0) - (a.ani?.media.averageScore ?? 0));
  if (order === 'mine') shown.sort((a, b) => (b.ani?.score ?? 0) - (a.ani?.score ?? 0));
  if (order === 'left') shown.sort((a, b) => (left(a) === left(b) ? 0 : left(a) - left(b)));
  const filtered = !!f || filter !== 'all' || !!genre;
  const clear = () => (setText(''), setFilter('all'), setGenre(''));

  const count = (pred: (x: { key: string; ani?: LibraryEntry; local?: LocalEntry }) => boolean) => [...all.values()].filter((x) => pred(x) && pass(x)).length;

  const openTab = async (id: string) => {
    if (id.startsWith('cat:') && hiddenCats.has(id.slice(4)) && !(await requirePin('Enter your PIN to open this hidden category'))) return;
    setTab(id);
  };

  const login = () =>
    loginAniList('window').then(
      (u) => toast(`Logged in as ${u.name}`, 'success'),
      (e) => toast(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error'),
    );
  const shows = (id: string) => !hiddenTabs.includes(id);

  return (
    <div className="page">
      <div className="page-head">
        <h1>Library</h1>
        <div className="row-actions">
          <KindSwitch kind={kind} />
          <button className="icon-btn glass" onClick={openShares} title="From your videos: YouTube, TikTok and Instagram" aria-label="From your videos"><IFilm size={18} /></button>
          <input className="input glass" placeholder="Filter…" value={text} onChange={(e) => setText(e.target.value)} />
          <select className="input glass" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All</option>
            <option value="downloaded">Downloaded</option>
            <option value="ongoing">{kind === 'manga' ? 'Publishing' : 'Airing'}</option>
            <option value="completed">Finished</option>
            <option value="tracked">Tracked on AniList</option>
          </select>
          <select className="input glass" value={genre} onChange={(e) => setGenre(e.target.value)} aria-label="Genre">
            <option value="">Any genre</option>
            {GENRES.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
          <select className="input glass" value={order} onChange={(e) => setOrder(e.target.value as Order)} aria-label="Sort">
            <option value="recent">Recently updated</option>
            <option value="title">A–Z</option>
            <option value="score">Top rated</option>
            <option value="mine">Your score</option>
            <option value="left">Least left</option>
          </select>
          {pinEnabled() && unlocked && hiddenCats.size > 0 && (
            <button className="icon-btn glass" onClick={() => (lockNow(), tab.startsWith('cat:') && hiddenCats.has(tab.slice(4)) && setTab('saved'))} title="Lock hidden categories">
              <ILock size={18} />
            </button>
          )}
          <button className="btn glass sm" disabled={!entries} onClick={() => setSorting(true)} title="Put titles into the categories they fit">
            Auto-sort
          </button>
          <button className="icon-btn glass" onClick={() => setManage(true)} title="Manage lists">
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
        {ORDER.filter((st) => shows(`st:${st}`)).map((st) => (
          <button key={st} className={cx(tab === `st:${st}` && 'on')} onClick={() => openTab(`st:${st}`)}>
            {statusLabel(st, kind)} <span className="count">{count((x) => listOf(x) === st)}</span>
          </button>
        ))}
        {customLists.map((l) => (
          <button key={l} className={cx(tab === `list:${l}` && 'on')} onClick={() => openTab(`list:${l}`)}>
            {l} <span className="count">{count((x) => !!x.ani?.lists.includes(l))}</span>
          </button>
        ))}
        {shows('saved') && (
          <button className={cx(tab === 'saved' && 'on')} onClick={() => openTab('saved')}>
            Saved <span className="count">{count((x) => !!x.local && !listOf(x))}</span>
          </button>
        )}
        {categories.map((c) => (
          <button key={c.id} className={cx(tab === `cat:${c.id}` && 'on')} onClick={() => openTab(`cat:${c.id}`)}>
            {c.hidden && <ILock size={13} />} {c.name}
            {(!c.hidden || unlocked) && <span className="count">{count((x) => (entryCats[x.key] ?? []).includes(c.id))}</span>}
          </button>
        ))}
        <button className="tab-add" onClick={() => setManage(true)} title="Add, hide or delete lists">
          <IPlus size={15} /> <span>List</span>
        </button>
      </div>
      {!auth && (
        <div className="lib-login muted small">
          Your lists are saved on this device. <button className="link" onClick={() => void login()}>Log in with AniList</button> to sync them everywhere.
        </div>
      )}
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
        <div className="center-pad muted">
          {filtered ? (
            <>
              Nothing in this list matches your filters.{' '}
              <button className="link-btn" onClick={clear}>
                Clear filters
              </button>
            </>
          ) : <>Nothing here yet. Use “Add to library” on any title to put it in a list.</>}
        </div>
      )}
      {manage && <ManageCategories onClose={() => setManage(false)} />}
      {sorting && entries && <AutoSort kind={kind} entries={entries} onClose={() => (setSorting(false), setEntries((e) => e && [...e]))} />}
    </div>
  );
}

/** Shows what would go where, then does it. */
function AutoSort({ kind, entries, onClose }: { kind: MediaKind; entries: LibraryEntry[]; onClose: () => void }) {
  const auto = useAppState((s) => s.settings.autoCategories);
  const [plan, setPlan] = useState<SortPlan | null>(null);
  const [off, setOff] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    planSort(kind, entries).then(setPlan, (e) => setError(String(e?.message ?? e)));
  }, []);
  const picked = plan?.cats.filter((c) => c.add.length && !off.includes(c.id)) ?? [];
  const total = new Set(picked.flatMap((c) => c.add.map((a) => a.key))).size;
  const run = async () => {
    setBusy('Sorting…');
    try {
      const n = await applySort({ ...plan!, cats: picked }, (d, of) => setBusy(`Saving to AniList: ${d} of ${of}`));
      toast(`Sorted ${n} title${n === 1 ? '' : 's'}`, 'success');
      onClose();
    } catch (e: any) {
      setBusy('');
      setError(`Stopped part way: ${e?.message ?? e}. What was sorted so far is saved.`);
    }
  };
  return (
    <Modal title="Auto-sort into categories" onClose={onClose}>
      <p className="muted small">
        Goes by your categories' names: genres and themes (Isekai, Horror), types (Manhwa, Movies, Light novels), status (Airing, Finished) and years. Titles are only added, never taken out.
      </p>
      {error && <ErrorBox error={error} />}
      {!plan && !error && <p className="muted small">Checking your titles…</p>}
      <div className="cat-pick">
        {plan?.cats.map((c) => (
          <label key={`${c.aniList}:${c.id}`} className="cat-row glass sort-row">
            <input type="checkbox" disabled={!c.add.length || !!busy} checked={!!c.add.length && !off.includes(c.id)} onChange={(e) => setOff(e.target.checked ? off.filter((x) => x !== c.id) : [...off, c.id])} />
            <span className="sort-row-body">
              <b>{c.name}</b>
              <span className="muted small">{c.add.length ? c.add.slice(0, 4).map((a) => a.title).join(', ') + (c.add.length > 4 ? ` and ${c.add.length - 4} more` : '') : 'Nothing new to add'}</span>
            </span>
            <span className="count">{c.add.length || ''}</span>
          </label>
        ))}
      </div>
      {plan && !plan.cats.length && !plan.unclear.length && <p className="muted small">You have no categories yet. Make some first with “+ List”, for example “Manhwa” or “Romance”.</p>}
      {!!plan?.unclear.length && <p className="muted small">Left alone, because the name doesn't say what belongs in it: {plan.unclear.join(', ')}.</p>}
      <label className="device-tray">
        <span>
          <b>Sort new titles automatically</b>
          <span className="muted small">When you open the library. A title you take out of a category stays out.</span>
        </span>
        <Toggle checked={!!auto} onChange={(v) => updateSettings({ autoCategories: v })} />
      </label>
      <button className="btn primary" disabled={!total || !!busy} onClick={() => void run()}>
        {busy || (total ? `Sort ${total} title${total > 1 ? 's' : ''}` : 'Nothing to sort')}
      </button>
    </Modal>
  );
}

const nameOf = (x: { ani?: LibraryEntry; local?: LocalEntry }) => (x.ani ? titleOf(x.ani.media) : x.local?.title ?? '');
/** The list a title is in: its AniList status, or the list picked on this device. */
const listOf = (x: { ani?: LibraryEntry; local?: LocalEntry }): ListStatus | undefined => x.ani?.status ?? x.local?.list;

// Reads the current setting inside the filter callback (not a hook).
const settingsNow = () => getState().settings;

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
        <SourceImg src={e.cover} />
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
  const kind = useAppState((s) => s.settings.kind);
  const hidden = useAppState((s) => s.settings.hiddenLibraryTabs) ?? [];
  const [name, setName] = useState('');
  const builtIn: { id: string; label: string }[] = [...ORDER.map((st) => ({ id: `st:${st}`, label: statusLabel(st, kind) })), { id: 'saved', label: 'Saved' }];
  const toggle = (id: string, on: boolean) => updateSettings({ hiddenLibraryTabs: on ? hidden.filter((x) => x !== id) : [...new Set([...hidden, id])] });
  return (
    <Modal title="Lists" onClose={onClose}>
      <h4 className="lib-manage-head">Built-in lists</h4>
      <div className="lib-builtin">
        {builtIn.map((b) => (
          <label key={b.id} className="lib-builtin-row">
            <span>{b.label}</span>
            <Toggle checked={!hidden.includes(b.id)} onChange={(v) => toggle(b.id, v)} label={hidden.includes(b.id) ? 'Show' : 'Hide'} />
          </label>
        ))}
      </div>
      <h4 className="lib-manage-head">Your lists</h4>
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
        {!categories.length && <div className="muted small">None yet. Add one below.</div>}
      </div>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) createCategory(name);
          setName('');
        }}
      >
        <input className="input glass" placeholder="New list name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Add</button>
      </form>
      <p className="muted small">Put titles in your own lists from their page (“Categories” button). A locked list needs your PIN to open.</p>
    </Modal>
  );
}
