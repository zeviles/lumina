import { useEffect, useRef, useState } from 'react';
import { backupIsEncrypted, restoreBackup } from '../lib/library';
import { toast } from '../lib/toast';
import { usePlayer, useReader } from '../nav';
import { Modal, Spinner } from './ui';

const MOVED_KEY = 'lumina.movedFromOld';

/**
 * Android: versions up to 1.0.5 have another app ID, so this one was installed next to them. Brings the library
 * over from a backup made in the old app, then asks Android to uninstall the old app. Comes back at the next
 * start for as long as the old app is there.
 */
export function MoveFromOld() {
  const api = window.lumina.oldApp;
  const player = usePlayer();
  const reader = useReader();
  const fileRef = useRef<HTMLInputElement>(null);
  const was = useRef(false);
  const [version, setVersion] = useState('');
  const [open, setOpen] = useState(true);
  const [moved, setMoved] = useState(() => !!localStorage.getItem(MOVED_KEY));
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState<string | null>(null);
  const [pw, setPw] = useState('');

  // Looked at again whenever Lumina comes back to the front: that's when an uninstall has just happened (or not).
  useEffect(() => {
    if (!api) return;
    const look = () => {
      if (document.visibilityState !== 'visible') return;
      void api.version().then(
        (v) => {
          if (was.current && !v) toast('The old Lumina is uninstalled', 'success');
          was.current = !!v;
          setVersion(v);
        },
        () => {},
      );
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => document.removeEventListener('visibilitychange', look);
  }, [api]);

  if (!api || !version || !open || player || reader) return null;

  const restore = async (text: string, password?: string) => {
    setBusy(true);
    try {
      const r = await restoreBackup(text, password);
      localStorage.setItem(MOVED_KEY, '1');
      setMoved(true);
      setLocked(null);
      toast(`Everything from the backup is here (${r.extensions} extensions reinstalled)`, 'success');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
      setPw('');
    }
  };
  const fail = (e: any) => toast(String(e?.message ?? e), 'error');
  const uninstall = () => {
    if (!moved && !confirm("You haven't restored a backup here. Uninstalling deletes everything in the old Lumina for good. Uninstall it anyway?")) return;
    api.uninstall().catch(fail);
  };

  return (
    <Modal title="Move from your old Lumina" onClose={() => setOpen(false)}>
      <p className="muted small">
        Lumina {version} is still on this phone as a separate app. It can't update any more. This one replaces it and updates normally.
      </p>
      <ol className="move-steps">
        <li>
          <b>Make a backup in the old app</b>
          <div className="muted small">Settings → Backup and restore → Create backup. It's saved in Download/Lumina. Then come back here.</div>
          <button className="btn glass" disabled={busy} onClick={() => void api.open().catch(fail)}>Open the old Lumina</button>
        </li>
        <li>
          <b>{moved ? '✓ Backup restored' : 'Restore it here'}</b>
          <div className="muted small">Brings over your library, history, settings and extensions. Log in to AniList again afterwards.</div>
          {locked ? (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                void restore(locked, pw);
              }}
            >
              <input className="input glass" type="password" autoFocus placeholder="Backup password" value={pw} onChange={(e) => setPw(e.target.value)} />
              <button className="btn primary" disabled={busy}>Restore</button>
            </form>
          ) : (
            <button className={moved ? 'btn glass' : 'btn primary'} disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? <Spinner size={16} /> : moved ? 'Restore another' : 'Choose the backup'}
            </button>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f) return;
              const text = await f.text();
              if (backupIsEncrypted(text)) setLocked(text);
              else void restore(text);
            }}
          />
        </li>
        <li>
          <b>Uninstall the old app</b>
          <div className="muted small">Android asks you to confirm. Episodes and chapters downloaded in the old app are deleted with it.</div>
          <button className={moved ? 'btn primary' : 'btn glass'} disabled={busy} onClick={uninstall}>Uninstall the old Lumina</button>
        </li>
      </ol>
      <div className="form-actions">
        <button className="btn-link" onClick={() => setOpen(false)}>Later</button>
      </div>
    </Modal>
  );
}
