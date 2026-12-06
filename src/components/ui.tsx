import type { ReactNode } from 'react';
import { getState, updateSettings, useAppState } from '../state';
import type { Audio } from '../types';
import { cx } from '../lib/util';

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: ReactNode }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  return (
    <div className={cx('segmented', size === 'sm' && 'sm')} style={{ ['--n' as any]: options.length, ['--i' as any]: idx }}>
      <span className="segmented-thumb" />
      {options.map((o) => (
        <button key={o.value} className={cx(o.value === value && 'on')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The global Sub / Dub switch. Changing it here changes it everywhere. */
export function AudioToggle({ size = 'md', onChange }: { size?: 'sm' | 'md'; onChange?: (a: Audio) => void }) {
  const audio = useAppState((s) => s.settings.audio);
  return (
    <Segmented<Audio>
      size={size}
      value={audio}
      options={[
        { value: 'sub', label: 'SUB' },
        { value: 'dub', label: 'DUB' },
      ]}
      onChange={(a) => {
        if (a === getState().settings.audio) return;
        updateSettings({ audio: a });
        onChange?.(a);
      }}
    />
  );
}

export function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      className={cx('toggle', checked && 'on')}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function Spinner({ size = 28 }: { size?: number }) {
  return <span className="spinner" style={{ width: size, height: size }} />;
}

export function Empty({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="empty glass">
      {icon && <div className="empty-icon">{icon}</div>}
      <h3>{title}</h3>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function ErrorBox({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="error-box glass">
      <span>{error}</span>
      {onRetry && (
        <button className="btn sm" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={cx('modal glass strong', wide && 'wide')}>
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  );
}
