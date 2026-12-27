import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { getState, updateSettings, useAppState } from '../state';
import type { Audio } from '../types';
import type { MangaLang } from '../state';
import { langName } from '../lib/lang';
import { allowChecks, NEEDS_CHECK } from '../lib/extensions';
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

const ORIGIN_LANG: Record<string, string> = { JP: 'JAPANESE', KR: 'KOREAN', CN: 'CHINESE', TW: 'CHINESE' };

/** The global manga language switch: the original release or the English one. Picks sources and covers. */
export function LangToggle({ size = 'md', origin }: { size?: 'sm' | 'md'; origin?: string | null }) {
  const lang = useAppState((s) => s.settings.mangaLang);
  const mine = useAppState((s) => s.settings.contentLang) || 'en';
  return (
    <Segmented<MangaLang>
      size={size}
      value={lang}
      options={[
        { value: 'original', label: (origin && ORIGIN_LANG[origin]) || 'ORIGINAL' },
        { value: 'english', label: langName(mine).toUpperCase() },
      ]}
      onChange={(l) => l !== getState().settings.mangaLang && updateSettings({ mangaLang: l })}
    />
  );
}

// A title page says what it is (anime or manga), so the top-bar switch matches the page, not the last Home tab.
let pageKind: 'anime' | 'manga' | null = null;
const pageKindListeners = new Set<() => void>();
export function usePageKind(kind: 'anime' | 'manga' | null) {
  useEffect(() => {
    pageKind = kind;
    pageKindListeners.forEach((l) => l());
    return () => {
      pageKind = null;
      pageKindListeners.forEach((l) => l());
    };
  }, [kind]);
}

/** Sub / Dub on the anime side, Original / English on the manga side. */
export function KindToggle({ size = 'md' }: { size?: 'sm' | 'md' }) {
  const tab = useAppState((s) => s.settings.kind);
  const page = useSyncExternalStore(
    (l) => (pageKindListeners.add(l), () => pageKindListeners.delete(l)),
    () => pageKind,
  );
  return (page ?? tab) === 'manga' ? <LangToggle size={size} /> : <AudioToggle size={size} />;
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

/** Shimmering placeholder cards shown while a grid or row is loading. */
export function SkeletonCards({ count = 12, row = false }: { count?: number; row?: boolean }) {
  return (
    <div className={row ? 'row-scroll skel-row' : 'grid'} aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="skel-card" style={{ animationDelay: `${i * 40}ms` }}>
          <div className="skel skel-img" />
          <div className="skel skel-line" />
          <div className="skel skel-line short" />
        </div>
      ))}
    </div>
  );
}

/** Home-page placeholder: a hero block followed by card rows. */
export function SkeletonHome() {
  return (
    <>
      <div className="skel skel-hero" />
      {[0, 1].map((r) => (
        <section key={r}>
          <div className="skel skel-title" />
          <SkeletonCards count={8} row />
        </section>
      ))}
    </>
  );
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

/** `onSite` opens the source's site in Lumina's browser; `onReplace` looks for a source that works instead. */
export function ErrorBox({ error, onRetry, retry = 'Retry', onSite, onReplace }: { error: string; onRetry?: () => void; retry?: string; onSite?: () => void; onReplace?: () => void }) {
  return (
    <div className="error-box glass">
      <span>{error}</span>
      {onRetry && (
        <button
          className="btn sm"
          onClick={() => {
            if (NEEDS_CHECK.test(error)) allowChecks(error);
            onRetry();
          }}
        >
          {NEEDS_CHECK.test(error) ? 'Do the check' : retry}
        </button>
      )}
      {onSite && (
        <button className="btn sm glass" onClick={onSite} title="Open the site inside Lumina to do its check or log in">
          Open site
        </button>
      )}
      {onReplace && (
        <button className="btn sm glass" onClick={onReplace} title="Try similar sources until one works">
          Find one that works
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
