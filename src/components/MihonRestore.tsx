import { useEffect, useRef, useState } from 'react';
import { applyBackup, matchBackup, readMihonBackup, type BackupFile, type Imported } from '../lib/mihonBackup';
import { navigate } from '../nav';
import { updateSettings } from '../state';
import { toast } from '../lib/toast';
import { Modal, Spinner } from './ui';

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** Settings, Backup: brings a library over from Mihon, Tachiyomi or Aniyomi. */
export function MihonRestore() {
  const pick = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<BackupFile | null>(null);
  const [done, setDone] = useState<number | null>(null);
  const [result, setResult] = useState<Imported | null>(null);
  // Counts up with every start and close: an older run that is still asking AniList ends without changing anything.
  const now = useRef(0);
  useEffect(() => () => void now.current++, []);
  const close = () => {
    now.current++;
    setFile(null);
    setDone(null);
    setResult(null);
  };
  const start = async () => {
    if (!file) return;
    const mine = ++now.current;
    const over = () => now.current !== mine;
    setDone(0);
    try {
      const found = await matchBackup(file.titles, (n) => !over() && setDone(n), over);
      if (over()) return;
      setResult(applyBackup(file.titles, found));
    } catch (e: any) {
      if (over()) return;
      toast(`Nothing was brought over: ${e.message}`, 'error');
      setDone(null);
    }
  };
  const manga = file?.titles.filter((t) => t.kind === 'manga').length ?? 0;
  const anime = (file?.titles.length ?? 0) - manga;
  return (
    <section className="glass card-section">
      <h2>Move from Mihon or Aniyomi</h2>
      <p className="muted small">Brings your titles, categories, progress and history over from a Mihon, Tachiyomi or Aniyomi backup. What you already have in Lumina stays.</p>
      <button className="btn glass" onClick={() => pick.current?.click()}>Choose a backup…</button>
      {/* No `accept`: Android's file picker hides .tachibk files with one. */}
      <input
        ref={pick}
        type="file"
        hidden
        aria-label="Mihon or Aniyomi backup"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          try {
            setFile(await readMihonBackup(new Uint8Array(await f.arrayBuffer())));
          } catch (err: any) {
            toast(err.message, 'error');
          }
        }}
      />
      {file && (
        <Modal title={result ? 'Your library is here' : 'Bring this backup over?'} onClose={close}>
          {result ? (
            <>
              <p>
                {count(result.added, 'title')} added{result.already ? `, ${result.already} already here` : ''}. Progress set on {count(result.progress, 'title')}.
              </p>
              {result.missing.length > 0 && (
                <>
                  <p className="muted small">{count(result.missing.length, 'title')} couldn't be found with certainty. Tap one to look for it yourself.</p>
                  <div className="missing-list">
                    {result.missing.map((t, i) => (
                      <button
                        key={i}
                        className="pill"
                        onClick={() => {
                          updateSettings({ kind: t.kind });
                          navigate({ name: 'search', q: t.title });
                        }}
                      >
                        {t.title}
                      </button>
                    ))}
                  </div>
                </>
              )}
              <div className="form-actions">
                <button className="btn primary" onClick={() => (close(), navigate({ name: 'library' }))}>Open Library</button>
              </div>
            </>
          ) : done !== null ? (
            <div className="import-wait">
              <Spinner />
              <p>Finding your titles: {Math.min(done, file.titles.length)} of {file.titles.length}</p>
              <progress max={file.titles.length} value={done} />
              <p className="muted small">AniList only answers so many questions a minute, so a big library takes a few minutes. Keep this page open.</p>
            </div>
          ) : (
            <>
              <p>
                {[manga && `${manga} manga`, anime && `${anime} anime`, file.categories.length && `${file.categories.length} ${file.categories.length === 1 ? 'category' : 'categories'}`].filter(Boolean).join(', ')}.
              </p>
              <p className="muted small">It's saved on this device. Your AniList lists aren't changed, and extensions aren't brought over.</p>
              <div className="form-actions">
                <button className="btn glass" onClick={close}>Cancel</button>
                <button className="btn primary" onClick={start}>Bring it over</button>
              </div>
            </>
          )}
        </Modal>
      )}
    </section>
  );
}
