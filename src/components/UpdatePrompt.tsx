import type { ReactElement } from 'react';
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
            <b className="update-notes-title">What’s new</b>
            <Notes text={u.notes.slice(0, 4000)} />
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
        {st.phase === 'error' && (
          <div className="update-error small" role="alert">
            <span className="update-error-mark">!</span>
            <div>
              <div>{st.error}</div>
              {u.url && <div className="muted">If it keeps failing, “Download from GitHub” gets the installer in your browser. Run it and your library stays as it is.</div>}
            </div>
          </div>
        )}
        {!canInstall && !busy && <div className="muted small">This copy can’t update itself. “Update now” opens the download page.</div>}
        <div className="update-actions">
          {!busy && (
            <button className="btn primary update-main" onClick={() => void installUpdate()}>
              {st.phase === 'error' ? 'Try again' : 'Update now'}
            </button>
          )}
          {st.phase === 'error' && u.url && (
            <button className="btn glass" onClick={() => void window.lumina.openExternal(u.url!)}>
              Download from GitHub
            </button>
          )}
          <div className="update-links">
            <button className="btn-link" onClick={() => dismissUpdate(false)}>
              {busy ? 'Hide' : 'Later'}
            </button>
            {u.page && (
              <button className="btn-link" onClick={() => void window.lumina.openExternal(u.page!)}>
                Release page
              </button>
            )}
            {!busy && (
              <button className="btn-link" onClick={() => dismissUpdate(true)} title="Don't remind me about this version">
                Skip this version
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The release notes, written in GitHub's Markdown: headings, bullets and **bold**, shown as such (not as raw marks). */
function Notes({ text }: { text: string }) {
  const bold = (line: string) =>
    line.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (/^\*\*[^*]+\*\*$/.test(part) ? <b key={i}>{part.slice(2, -2)}</b> : part));
  const out: ReactElement[] = [];
  let list: ReactElement[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={`l${out.length}`}>{list}</ul>);
    list = [];
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const item = line.match(/^[-*•]\s+(.*)$/);
    if (item) {
      list.push(<li key={list.length}>{bold(item[1])}</li>);
      continue;
    }
    flush();
    if (/^#{1,6}\s/.test(line)) {
      // The "## Lumina 0.9.1" title repeats the heading above: skip it.
      if (!/^#{1,6}\s+Lumina\s+v?[\d.]+\s*$/i.test(line)) out.push(<h4 key={out.length}>{bold(line.replace(/^#+\s*/, ''))}</h4>);
    } else if (/^\*\*[^*]+\*\*$/.test(line)) out.push(<h4 key={out.length}>{line.slice(2, -2)}</h4>);
    else out.push(<p key={out.length}>{bold(line)}</p>);
  }
  flush();
  return <div className="update-notes-body">{out}</div>;
}
