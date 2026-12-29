import { useState } from 'react';
import { deleteEntry, gql, saveEntry, statusLabel, syncProgress, type ListEntry, type ListStatus } from '../lib/anilist';
import { addToLibrary, removeFromLibrary, setLocalList } from '../lib/library';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { getState, markWatchedLocal, removeHistory, setState, updateSettings, useAppState, type LocalEntry, type MediaKind } from '../state';
import { IBook, ICheck, IClock, IExternal, IEye, ILibrary, ILink, IRefresh, ITrash, IX } from './icons';
import { Modal, Spinner } from './ui';

export interface MenuTitle {
  key: string;
  kind: MediaKind;
  mediaId: number;
  title: string;
  cover?: string;
  status?: string;
  nsfw?: boolean;
  extId?: string;
  itemId?: string;
  /** Episodes or chapters there are, when known. */
  total?: number | null;
  /** On your AniList list, as far as the page knows. */
  listed?: boolean;
}

const LISTS: ListStatus[] = ['CURRENT', 'PLANNING', 'COMPLETED', 'PAUSED', 'DROPPED'];
const without = <T,>(all: Record<string, T>, gone: (k: string) => boolean) => Object.fromEntries(Object.entries(all).filter(([k]) => !gone(k)));

/** Forgets on this device how far you were, and the spots to go on from. */
export function forgetProgress(mediaId: number) {
  const s = getState();
  const mine = (k: string) => k === String(mediaId) || k.startsWith(`${mediaId}:`);
  setState('watch', without(s.watch, mine));
  setState('readPos', without(s.readPos, mine));
  setState('watchLocal', without(s.watchLocal, mine));
  setState('readLocal', without(s.readLocal, mine));
}

/** Everything you can do with a title: from its page, a right click on its cover, or a long press. */
export function TitleMenu({ t, onClose, onEntry }: { t: MenuTitle; onClose: () => void; onEntry?: (e: ListEntry | null) => void }) {
  const auth = useAppState((s) => !!s.auth);
  const saved = useAppState((s) => s.localLibrary[t.key]) as LocalEntry | undefined;
  const inHistory = useAppState((s) => s.history.some((h) => h.mediaId === t.mediaId));
  const hiddenAt = useAppState((s) => s.settings.contHidden?.[t.mediaId]);
  const openedAt = useAppState((s) => s.history.find((h) => h.mediaId === t.mediaId)?.at ?? 0);
  const unwanted = useAppState((s) => !!s.settings.notInterested?.[t.mediaId]);
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState<'library' | 'progress' | null>(null);
  const manga = t.kind === 'manga';
  const ani = t.mediaId > 0;
  const online = auth && ani;
  const inLibrary = !!saved || !!t.listed;
  const offRow = hiddenAt !== undefined && hiddenAt >= openedAt;

  const run = async (id: string, fn: () => void | Promise<void>, said?: string) => {
    setBusy(id);
    try {
      await fn();
      if (said) toast(said, 'success');
      onClose();
    } catch (e: any) {
      toast(e?.message ?? String(e), 'error');
      setBusy('');
    }
  };
  const save = () => addToLibrary({ key: t.key, kind: t.kind, title: t.title, cover: t.cover, mediaId: t.mediaId, extId: t.extId, itemId: t.itemId, status: t.status, nsfw: t.nsfw });
  const put = (st: ListStatus) =>
    run(st, async () => {
      if (online) {
        const e = await saveEntry(t.mediaId, { status: st });
        onEntry?.(e);
        window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId: t.mediaId, entry: e } }));
      } else {
        if (!saved) save();
        setLocalList(t.key, st);
      }
    }, `Added to ${statusLabel(st, t.kind)}`);
  const removeLibrary = () =>
    run('library', async () => {
      if (online) {
        // Asked now: the list this cover came from may be old.
        const d = await gql<{ Media: { mediaListEntry: { id: number } | null } }>(`query ($id: Int) { Media(id: $id) { mediaListEntry { id } } }`, { id: t.mediaId }, { useCache: false, priority: true });
        if (d.Media.mediaListEntry) await deleteEntry(d.Media.mediaListEntry.id);
        onEntry?.(null);
      }
      if (saved) removeFromLibrary(t.key);
    }, 'Removed from your library');
  const setRowHidden = (at?: number) => {
    const all = { ...getState().settings.contHidden };
    if (at) all[t.mediaId] = at;
    else delete all[t.mediaId];
    updateSettings({ contHidden: all });
  };
  const setUnwanted = (on: boolean) => {
    const all = { ...getState().settings.notInterested };
    if (on) all[t.mediaId] = Date.now();
    else delete all[t.mediaId];
    updateSettings({ notInterested: all });
  };
  const site = `https://anilist.co/${manga ? 'manga' : 'anime'}/${t.mediaId}`;
  const Item = ({ id, icon, label, on, danger }: { id: string; icon: React.ReactNode; label: string; on: () => void; danger?: boolean }) => (
    <button className={cx('tm-item', danger && 'danger')} disabled={!!busy} onClick={on}>
      {busy === id ? <Spinner size={16} /> : icon} <span>{label}</span>
    </button>
  );

  if (ask)
    return (
      <Modal title={ask === 'library' ? 'Remove from your library?' : 'Start over?'} onClose={onClose}>
        <p>
          {ask === 'library'
            ? online
              ? `${t.title} is taken off your AniList list too, with its progress, score and dates. That can't be undone.`
              : `${t.title} leaves your library. Your progress and history stay.`
            : `Lumina forgets which ${manga ? 'chapters you read' : 'episodes you watched'} of ${t.title} on this device, and where you stopped. That can't be undone. AniList isn't changed, and your other linked devices may send their progress back.`}
        </p>
        <div className="form-actions">
          <button className="btn glass" onClick={() => setAsk(null)}>Cancel</button>
          <button className="btn danger" disabled={!!busy} onClick={() => (ask === 'library' ? removeLibrary() : run('progress', () => forgetProgress(t.mediaId), 'Progress forgotten'))}>
            {ask === 'library' ? 'Remove' : 'Forget progress'}
          </button>
        </div>
      </Modal>
    );

  return (
    <Modal title={t.title} onClose={onClose}>
      <div className="tm-lists">
        {LISTS.map((st) => (
          <button key={st} className={cx('pill', !online && saved?.list === st && 'on')} disabled={!!busy} onClick={() => put(st)}>{statusLabel(st, t.kind)}</button>
        ))}
      </div>
      <div className="tm">
        {inLibrary ? (
          <Item id="library" icon={<ITrash size={17} />} label="Remove from library" on={() => setAsk('library')} danger />
        ) : (
          <Item id="save" icon={<ILibrary size={17} />} label="Add to library" on={() => (online ? put('PLANNING') : run('save', save, 'Added to library'))} />
        )}
        {inHistory && <Item id="history" icon={<IClock size={17} />} label="Remove from history" on={() => run('history', () => removeHistory((h) => h.mediaId === t.mediaId), 'Removed from history')} />}
        {(inHistory || t.listed) && !offRow && <Item id="row" icon={<IX size={17} />} label={manga ? 'Take off Continue reading' : 'Take off Continue watching'} on={() => run('row', () => setRowHidden(Date.now()), 'Off the row until you open it again')} />}
        {offRow && <Item id="row" icon={<IRefresh size={17} />} label={manga ? 'Back on Continue reading' : 'Back on Continue watching'} on={() => run('row', () => setRowHidden(), 'Back on the row')} />}
        {!!t.total && (
          <Item
            id="done"
            icon={manga ? <IBook size={17} /> : <IEye size={17} />}
            label={manga ? 'Mark all chapters read' : 'Mark all episodes watched'}
            on={() =>
              run('done', async () => {
                const n = t.total!;
                if (manga) setState('readLocal', { ...getState().readLocal, [t.mediaId]: Math.max(n, getState().readLocal[t.mediaId] ?? 0) });
                else markWatchedLocal(t.mediaId, n);
                if (ani) await syncProgress(t.mediaId, n, n);
              }, manga ? 'Marked as read' : 'Marked as watched')
            }
          />
        )}
        <Item id="progress" icon={<IRefresh size={17} />} label="Start over (forget progress)" on={() => setAsk('progress')} />
        {ani && <Item id="unwanted" icon={unwanted ? <ICheck size={17} /> : <IX size={17} />} label={unwanted ? 'Show on Home again' : "Not interested: don't show on Home"} on={() => run('unwanted', () => setUnwanted(!unwanted), unwanted ? 'It can show on Home again' : "Home won't show it any more")} />}
        {ani && <Item id="link" icon={<ILink size={17} />} label="Copy link" on={() => run('link', () => navigator.clipboard.writeText(site), 'Link copied')} />}
        {ani && <Item id="open" icon={<IExternal size={17} />} label="Open on AniList" on={() => run('open', () => window.lumina.openExternal(site))} />}
      </div>
    </Modal>
  );
}
