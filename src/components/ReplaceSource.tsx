import { useEffect, useRef, useState } from 'react';
import { noteExtension } from '../lib/cloudSync';
import { findReplacement, type Replacement } from '../lib/replaceSource';
import { dropTrial, keepTrial } from '../lib/sourceFinder';
import { toast } from '../lib/toast';
import { navigate } from '../nav';
import { getState, isExtOff, setState } from '../state';
import type { ExtMeta } from '../types';
import { SourceIcon, extIconCandidates } from './SourceIcon';
import { Modal, Spinner, Toggle } from './ui';

/** For a source that doesn't work: tries similar ones until one does, and offers it. */
export function ReplaceSource({ source, onClose }: { source: ExtMeta; onClose: () => void }) {
  const [round, setRound] = useState(0);
  const [now, setNow] = useState<{ name: string; n: number; of: number } | null>(null);
  const [found, setFound] = useState<Replacement | null>(null);
  const [none, setNone] = useState('');
  const [turnOff, setTurnOff] = useState(true);
  const skip = useRef(new Set<string>());
  /** Trial-installed and not decided on yet. */
  const pending = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    setFound(null);
    setNone('');
    setNow(null);
    void findReplacement(source, {
      alive: () => alive,
      skip: skip.current,
      onTry: (e, n, of) => alive && setNow({ name: e.name, n, of }),
    })
      .catch(() => null)
      .then((r) => {
        if (!alive) {
          if (r && !r.mine) void dropTrial(r.ext.id);
          return;
        }
        if (r && !r.mine) pending.current = r.ext.id;
        setFound(r);
        if (!r) setNone(navigator.onLine ? 'None of the similar sources in your repositories works right now. Adding another repository gives more to try.' : "You're offline. Try again once you're connected.");
      });
    return () => {
      alive = false;
      if (pending.current) void dropTrial(pending.current);
      pending.current = null;
    };
  }, [source, round]);

  const use = () => {
    if (!found) return;
    pending.current = null;
    if (!found.mine) {
      keepTrial(found.ext.id);
      setState('installed', { ...getState().installed, [found.ext.id]: found.ext });
      noteExtension(found.ext.id, true);
    }
    // Only here: a site that refuses Lumina on this device may work on your others.
    const s = getState();
    if (turnOff && !isExtOff(s, source.id)) setState('offHere', [...s.offHere, source.id]);
    toast(turnOff ? `${found.ext.name} replaces ${source.name}` : `${found.ext.name} is ready`, 'success');
    onClose();
    navigate({ name: 'source', extId: found.ext.id });
  };

  return (
    <Modal title={`Replace ${source.name}`} onClose={onClose}>
      {found ? (
        <div className="replace-src">
          <div className="replace-hit">
            <SourceIcon className="ext-icon" name={found.ext.name} candidates={extIconCandidates(found.ext)} />
            <div>
              <b>{found.ext.name}</b>
              <div className="muted small">
                {found.ext.lang.toUpperCase()} · {found.mine ? 'one of your sources' : `from ${found.ext.repoName ?? 'your repositories'}`}
              </div>
            </div>
          </div>
          <p className="muted">
            It works: Lumina opened “{found.title}” on it and {found.ext.type === 'manga' ? 'its page loaded' : 'its video played'}.
          </p>
          <label className="replace-off">
            <span>Turn off {source.name} on this device</span>
            <Toggle checked={turnOff} onChange={setTurnOff} label={`Turn off ${source.name} on this device`} />
          </label>
          <div className="row-actions">
            <button className="btn primary" onClick={use}>
              {found.mine ? 'Use it' : 'Install it'}
            </button>
            <button className="btn glass" onClick={() => setRound((n) => n + 1)}>
              Find another
            </button>
          </div>
        </div>
      ) : none ? (
        <div className="replace-src">
          <p>{none}</p>
          <div className="row-actions">
            <button
              className="btn primary"
              onClick={() => {
                skip.current.clear();
                setRound((n) => n + 1);
              }}
            >
              Try them again
            </button>
          </div>
        </div>
      ) : (
        <div className="replace-src" aria-live="polite">
          <div className="replace-hit">
            <Spinner />
            <div>
              <b>{now ? `Trying ${now.name}…` : 'Looking for similar sources…'}</b>
              <div className="muted small">{now ? `${now.n} of up to ${now.of}. ` : ''}Lumina opens something on each one to see that it really works.</div>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}
