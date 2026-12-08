import { APP_VERSION, dismissUpdate, installUpdate, useAppUpdate } from '../lib/appUpdate';
import { formatBytes } from '../lib/util';
import { usePlayer, useReader } from '../nav';
import { Spinner } from './ui';
import { IDownload } from './icons';

/** "A new version is available" popup. Shown on startup when the update source has a newer release. */
export function UpdatePrompt() {
  const st = useAppUpdate();
  const player = usePlayer();
  const reader = useReader();
  const u = st.update;
  if (!st.open || !u) return null;
  // Don't interrupt an episode or chapter; the popup appears when it's closed.
  if ((player || reader) && st.phase === 'available') return null;
  const busy = st.phase === 'downloading' || st.phase === 'installing';
  const pct = st.total ? Math.min(100, Math.round(((st.received ?? 0) / st.total) * 100)) : 0;
  const canInstall = window.lumina.update.canInstall && !!u.url;
  const android = window.lumina.platform === 'android';
  return (
    <div className="modal-backdrop update-backdrop">
      <div className="modal glass strong update-modal" role="dialog" aria-labelledby="upd-title">
        <div className="update-head">
          <span className="update-icon">
            <IDownload size={22} />
          </span>
          <div>
            <h3 id="upd-title">{st.phase === 'error' ? 'Update didn’t finish' : 'Update available'}</h3>
            <div className="muted small">
              Lumina {u.version} is out. You have {APP_VERSION}.
            </div>
          </div>
        </div>
        {u.notes && (
          <div className="update-notes small">
            <b>What’s new</b>
            <pre>{u.notes.slice(0, 2000)}</pre>
          </div>
        )}
        {st.phase === 'downloading' && (
          <div className="update-progress">
            <div className="dl-bar">
              <span style={{ width: `${pct}%` }} />
            </div>
            <div className="muted small">
              Downloading… {st.total ? `${pct}% · ${formatBytes(st.received ?? 0)} of ${formatBytes(st.total)}` : formatBytes(st.received ?? 0)}
            </div>
          </div>
        )}
        {st.phase === 'installing' && (
          <div className="update-progress row-center">
            <Spinner size={18} />
            <span className="small">{android ? 'Opening the installer… confirm the update there.' : 'Installing… Lumina closes, an “Updating Lumina” window shows the progress, and Lumina opens again by itself.'}</span>
          </div>
        )}
        {st.phase === 'error' && <div className="err-text small">{st.error}</div>}
        {!canInstall && !busy && (
          <div className="muted small">This copy can’t update itself. “Update now” opens the download page.</div>
        )}
        <div className="form-actions">
          {!busy && (
            <button className="btn glass" onClick={() => dismissUpdate(true)} title="Don't remind me about this version">
              Skip this version
            </button>
          )}
          <div className="spacer" />
          <button className="btn glass" onClick={() => dismissUpdate(false)}>
            {busy ? 'Hide' : 'Later'}
          </button>
          {st.phase === 'error' && u.page && (
            <button className="btn glass" onClick={() => void window.lumina.openExternal(u.page!)}>
              Release page
            </button>
          )}
          {!busy && (
            <button className="btn primary" onClick={() => void installUpdate()}>
              {st.phase === 'error' ? 'Try again' : 'Update now'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
