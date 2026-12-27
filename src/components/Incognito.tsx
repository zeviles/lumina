import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { closeIncognitoAsk, forgetIncognito, keepIncognito, turnOffIncognito, useIncognitoAsk } from '../lib/incognito';
import { peekShelf } from '../lib/shelf';
import { useAppState } from '../state';
import { IIncognito } from './icons';

/** On every page while Incognito is on. */
export function IncognitoBar() {
  if (!useAppState((s) => s.settings.incognito)) return null;
  return (
    <div className="incog-bar no-drag" role="status">
      <IIncognito size={18} />
      <span>
        <b>You’re in Incognito.</b> Progress isn’t saved or synced.
      </span>
      <button className="btn sm" onClick={turnOffIncognito}>
        Turn off
      </button>
    </div>
  );
}

/** In the player and the reader. */
export function IncognitoPill() {
  if (!useAppState((s) => s.settings.incognito)) return null;
  return (
    <button className="incog-pill no-drag" onClick={(e) => (e.stopPropagation(), turnOffIncognito())} title="Incognito is on: your progress isn’t saved. Click to turn it off." aria-label="Incognito is on, turn off">
      <IIncognito size={16} /> <span>Not saving</span>
    </button>
  );
}

/** Turning it off: keep what was watched and read meanwhile, or not. */
export function IncognitoAsk() {
  const open = useIncognitoAsk();
  useEffect(() => {
    if (!open) return;
    // Before the player's and reader's own keys.
    const key = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === 'Escape') closeIncognitoAsk();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [open]);
  if (!open) return null;
  const list = Object.values(peekShelf().history).reverse();
  // The player goes full screen on its own: anything outside it would be invisible then.
  const host = document.fullscreenElement ?? document.querySelector('.app') ?? document.body;
  return createPortal(
    <div className="modal-backdrop incog-back" onMouseDown={(e) => e.target === e.currentTarget && closeIncognitoAsk()}>
      <div className="modal glass strong incog-ask" role="dialog" aria-label="Turn off Incognito">
        <IIncognito size={30} />
        <h3>Save what you did in Incognito?</h3>
        <ul>
          {list.slice(0, 4).map((h) => (
            <li key={`${h.mediaId}:${h.kind}`}>
              <b>{h.title}</b>
              <span>
                {h.kind === 'manga' ? 'Chapter' : 'Episode'} {h.number}
              </span>
            </li>
          ))}
          {list.length > 4 && <li className="muted">and {list.length - 4} more</li>}
        </ul>
        <p className="muted small">Saving adds it to your history and syncs it to your other devices.</p>
        <button className="btn primary" autoFocus onClick={keepIncognito}>
          Save and turn off
        </button>
        <button className="btn glass" onClick={forgetIncognito}>
          Forget it and turn off
        </button>
        <button className="btn ghost" onClick={closeIncognitoAsk}>
          Stay in Incognito
        </button>
      </div>
    </div>,
    host === document.documentElement ? document.body : host,
  );
}
