import { useRef } from 'react';
import { dismissToast, holdToast, useToasts, type Toast } from '../lib/toast';
import { cx } from '../lib/util';
import { IBell, ICheck, IInfo, IWarn, IX } from './icons';
import { Spinner } from './ui';

const ICON = { success: ICheck, info: IInfo, error: IWarn, alert: IBell };

function Card({ t }: { t: Toast }) {
  const el = useRef<HTMLDivElement>(null);
  const from = useRef<number | null>(null);
  const Icon = ICON[t.kind];
  // Swiped to the side: gone.
  const move = (x: number | null) => {
    if (!el.current) return;
    el.current.style.translate = x ? `${x}px 0` : '';
    el.current.style.opacity = x ? String(Math.max(0.2, 1 - Math.abs(x) / 220)) : '';
  };
  const letGo = (e: React.PointerEvent) => {
    const x = from.current === null ? 0 : e.clientX - from.current;
    from.current = null;
    if (Math.abs(x) > 80 && e.type === 'pointerup') return dismissToast(t.id);
    move(null);
    if (e.pointerType !== 'mouse') holdToast(t.id, false);
  };
  return (
    <div
      ref={el}
      className={cx('toast', t.kind, t.brief && 'brief', t.held && 'held', t.out && 'out')}
      role={t.kind === 'error' || t.kind === 'alert' ? 'alert' : 'status'}
      onPointerEnter={(e) => e.pointerType === 'mouse' && holdToast(t.id, true)}
      onPointerLeave={(e) => e.pointerType === 'mouse' && (holdToast(t.id, false), (from.current = null), move(null))}
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        from.current = e.clientX;
        holdToast(t.id, true);
        if (e.pointerType !== 'mouse') e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => from.current !== null && move(e.clientX - from.current)}
      onPointerUp={letGo}
      onPointerCancel={letGo}
    >
      <span className="toast-icon" aria-hidden>{t.busy ? <Spinner size={18} /> : <Icon size={17} />}</span>
      <span className="toast-text">
        {t.text}
        {t.times > 1 && <b className="toast-times">×{t.times}</b>}
      </span>
      {t.action && (
        <button
          className="toast-action"
          onClick={() => {
            dismissToast(t.id);
            t.action!.run();
          }}
        >
          {t.action.label}
        </button>
      )}
      {!t.brief && (
        <button className="toast-x" aria-label="Close" onClick={() => dismissToast(t.id)}>
          <IX size={14} />
        </button>
      )}
      {!t.brief && !t.busy && <i key={t.times} className="toast-time" style={{ animationDuration: `${t.ms}ms` }} aria-hidden />}
    </div>
  );
}

/** The notifications at the bottom (lib/toast.ts). */
export function Toasts() {
  return (
    <div className="toasts">
      {useToasts().map((t) => (
        <Card key={t.id} t={t} />
      ))}
    </div>
  );
}
