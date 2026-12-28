import { LangPick } from './LangPick';
import { langName } from '../lib/lang';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ExtMeta } from '../types';
import { useAppState } from '../state';
import { findMapping, useExtHealth, type ExtHealth } from '../lib/extensions';
import { cx } from '../lib/util';
import { IChevronR, IX } from './icons';

const HEALTH_LABEL: Record<ExtHealth, string> = { unknown: '', ok: '', unstable: 'Unstable', down: 'Not working' };

/** "Watch on" / "Read on" picker: numbered sources with a radio button and a reliability hint. */
export function SourcePicker({
  sources,
  value,
  onChange,
  mediaId,
  kind,
}: {
  sources: ExtMeta[];
  value: string;
  onChange: (id: string) => void;
  mediaId: number;
  kind: 'anime' | 'manga';
}) {
  const [open, setOpen] = useState(false);
  const current = sources.find((s) => s.id === value);
  const index = sources.findIndex((s) => s.id === value);
  const health = useExtHealth(value);
  const title = kind === 'manga' ? 'Read on' : 'Watch on';
  return (
    <>
      <button className="btn sm glass source-button" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <span className="muted">{title}</span>
        <b>{current ? `#${index + 1} ${current.name}` : 'Choose source'}</b>
        {HEALTH_LABEL[health] && <span className={cx('health-dot', health)} title={HEALTH_LABEL[health]} />}
        <IChevronR size={14} className="rot90" />
      </button>
      {open && (
        <SourceSheet
          title={title}
          sources={sources}
          value={value}
          mediaId={mediaId}
          onPick={(id) => {
            onChange(id);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function SourceSheet({
  title,
  sources,
  value,
  mediaId,
  onPick,
  onClose,
}: {
  title: string;
  sources: ExtMeta[];
  value: string;
  mediaId: number;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // The latest ones, without starting over (and moving the focus back) every time the page behind redraws.
  const now = useRef({ sources, onPick, onClose });
  now.current = { sources, onPick, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { sources, onPick, onClose } = now.current;
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      } else if ((e.target as HTMLElement)?.closest?.('select, input')) {
        return; // the language list has these keys
      } else if (/^[1-9]$/.test(e.key) && sources[Number(e.key) - 1]) {
        onPick(sources[Number(e.key) - 1].id);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const items = [...(list.current?.querySelectorAll<HTMLButtonElement>('.source-opt') ?? [])];
        const i = items.indexOf(document.activeElement as HTMLButtonElement);
        const next = items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
        next?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    (list.current?.querySelector<HTMLButtonElement>('.source-opt.on') ?? list.current?.querySelector<HTMLButtonElement>('.source-opt'))?.focus();
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // Rendered at the top level so the phone's floating nav bar can't cover it.
  return createPortal(
    <div className="modal-backdrop sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="source-sheet glass strong" role="dialog" aria-label={title}>
        <div className="source-sheet-head">
          <h3>{title}</h3>
          <LangPick compact />
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <IX size={18} />
          </button>
        </div>
        <div className="source-opts" ref={list} role="radiogroup">
          {sources.map((s, i) => (
            <SourceOption key={s.id} meta={s} n={i + 1} on={s.id === value} mediaId={mediaId} onPick={() => onPick(s.id)} />
          ))}
        </div>
      </div>
    </div>,
    document.querySelector('.app') ?? document.body,
  );
}

function SourceOption({ meta, n, on, mediaId, onPick }: { meta: ExtMeta; n: number; on: boolean; mediaId: number; onPick: () => void }) {
  const health = useExtHealth(meta.id);
  const mappings = useAppState((s) => s.mappings);
  const audio = useAppState((s) => s.settings.audio);
  const match = findMapping(mappings, mediaId, meta.id, audio, meta.type === 'manga' ? 'manga' : 'anime');
  return (
    <button className={cx('source-opt', on && 'on')} role="radio" aria-checked={on} onClick={onPick}>
      <span className="radio" />
      <span className="source-opt-body">
        <span className="source-opt-name">
          <span className="num">#{n}</span> {meta.name}
          {HEALTH_LABEL[health] && <span className={cx('health', health)}> · {HEALTH_LABEL[health]}</span>}
        </span>
        {match && <span className="small muted">Matched: {match.title}</span>}
      </span>
      <span className="source-opt-tags">
        {meta.nsfw && <span className="chip adult inline">18+</span>}
        <span className="small muted">{langName(meta.lang)}</span>
      </span>
    </button>
  );
}
