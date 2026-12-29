import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usableExtensions } from '../lib/extensions';
import { availableMap, useRepoData } from '../lib/repos';
import { siteOfExtension, toAddress } from '../lib/siteBrowser';
import { toast } from '../lib/toast';
import { closeBrowser, useBrowser, type BrowserProps } from '../nav';
import { useAppState } from '../state';
import type { ExtMeta } from '../types';
import { FreeAnime } from './FreeAnime';
import { IBack, IChevronR, IGlobe, ILock, IRefresh, ITrash, IWarn, IX } from './icons';
import { SourceIcon, extIconCandidates } from './SourceIcon';
import { Spinner } from './ui';

export function SiteBrowser() {
  const b = useBrowser();
  return b ? <Browser key={b.id} {...b} /> : null;
}

interface PageState {
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
  error: string;
}
const EMPTY: PageState = { url: '', title: '', loading: false, back: false, forward: false, error: '' };

const hostName = (u: string) => {
  try {
    return new URL(u).hostname;
  } catch {
    return u;
  }
};

/**
 * The browser's frame: address bar, buttons and a start page with your sources' sites. On desktop the page itself is
 * laid over the frame by electron/siteBrowser.ts. Android opens it as a full screen of its own (SiteBrowser.kt) and
 * comes back here.
 */
function Browser({ url: first, extId: firstExt, title: name }: BrowserProps) {
  const api = window.lumina.browser;
  const native = !!api?.ownScreen;
  const [page, setPage] = useState<PageState>(EMPTY);
  const [started, setStarted] = useState(!!first);
  const [addr, setAddr] = useState(first ?? '');
  const [typing, setTyping] = useState(false);
  const [blocked, setBlocked] = useState('');
  const [notice, setNotice] = useState('');
  const slot = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const go = (url: string, extId?: string) => {
    if (!api || !url) return;
    setBlocked('');
    setNotice('');
    setTyping(false);
    setAddr(url);
    setStarted(true);
    setPage((p) => ({ ...p, url, loading: true, error: '' }));
    input.current?.blur();
    api
      .open(url, extId)
      .then(() => {
        if (!native) return;
        // Android: its own screen was closed. Back to where you came from, or to the start page.
        if (first) closeBrowser();
        else {
          setStarted(false);
          setPage(EMPTY);
          setAddr('');
        }
      })
      .catch((e) => {
        const error = String(e?.message ?? e);
        setPage((p) => ({ ...p, loading: false, error }));
        if (native) toast(error, 'error');
      });
  };

  /** Back from the first page: to the start page, if that's where it was opened. */
  const toStart = () => {
    void api?.close?.();
    setStarted(false);
    setPage(EMPTY);
    setAddr('');
    setTyping(false);
    setBlocked('');
    setNotice('');
  };
  const leavesPage = started && !first && !page.back;

  useEffect(() => {
    if (!api) return;
    const off = api.onState?.((s) => {
      const { blocked: b, notice: n, focusAddress, ...rest } = s;
      setPage(rest);
      // The newest message wins.
      if (b || n) {
        setBlocked(b ?? '');
        setNotice(n ?? '');
      }
      if (focusAddress) input.current?.select();
    });
    if (first) go(first, firstExt);
    else if (!native) input.current?.focus();
    return () => {
      off?.();
      if (!native) void api.close?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!typing && page.url) setAddr(page.url);
  }, [page.url, typing]);

  // Where the page goes. It sits above everything Lumina draws, so it steps aside while a dialog is over the frame.
  const shown = started && !page.error && !native;
  useLayoutEffect(() => {
    const el = slot.current;
    if (!el || !api?.area) return;
    let last = '';
    const place = () => {
      const r = el.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const area = shown && r.width > 0 && (!top || el.contains(top)) ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
      const now = JSON.stringify(area);
      if (now === last) return;
      last = now;
      api.area!(area);
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(el);
    const timer = setInterval(place, 200);
    return () => {
      ro.disconnect();
      clearInterval(timer);
    };
  }, [api, shown, page.url]);

  if (!api) return null;
  return (
    <div
      className="site-browser"
      role="dialog"
      aria-label="Browser"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        if (typing && started) input.current?.blur();
        else closeBrowser();
      }}
    >
      <div className="site-bar">
        <button className="btn sm glass" onClick={closeBrowser} title="Back to Lumina (Esc)">
          Close
        </button>
        {!native && (
          <>
            <button className="icon-btn" disabled={!page.back && !leavesPage} onClick={() => (leavesPage ? toStart() : api.do?.('back'))} aria-label="Back" title="Back (Alt+←)">
              <IBack size={18} />
            </button>
            <button className="icon-btn" disabled={!page.forward} onClick={() => api.do?.('forward')} aria-label="Forward" title="Forward (Alt+→)">
              <IChevronR size={18} />
            </button>
            <button
              className="icon-btn"
              disabled={!started}
              onClick={() => (page.error ? go(page.url || addr) : api.do?.(page.loading ? 'stop' : 'reload'))}
              aria-label={page.loading ? 'Stop loading' : 'Reload'}
              title={page.loading ? 'Stop' : 'Reload (F5)'}
            >
              {page.loading ? <IX size={16} /> : <IRefresh size={16} />}
            </button>
          </>
        )}
        <form className="site-addr glass" onSubmit={(e) => (e.preventDefault(), go(toAddress(addr)))}>
          {page.loading ? <Spinner size={14} /> : /^https:/i.test(page.url) ? <ILock size={14} /> : <IGlobe size={14} />}
          <input
            ref={input}
            value={addr}
            onFocus={(e) => (setTyping(true), e.target.select())}
            onBlur={() => setTyping(false)}
            onChange={(e) => setAddr(e.target.value)}
            placeholder="Type an address or search the web"
            aria-label="Address"
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            enterKeyHint="go"
          />
        </form>
      </div>
      {(blocked || notice) && (
        <div className="site-note">
          <span>{blocked ? `Pop-up stopped: ${hostName(blocked)}` : notice}</span>
          {blocked && (
            <button className="btn sm glass" onClick={() => go(blocked)}>
              Open it
            </button>
          )}
          <button className="icon-btn" onClick={() => (setBlocked(''), setNotice(''))} aria-label="Dismiss">
            <IX size={14} />
          </button>
        </div>
      )}
      <div ref={slot} className="site-slot">
        {page.error && started ? (
          <div className="site-msg">
            <IWarn size={30} />
            <p>{page.error}</p>
            <button className="btn primary" onClick={() => go(page.url || addr)}>
              Try again
            </button>
          </div>
        ) : started ? (
          <div className="site-msg">
            <Spinner />
            <p className="muted">Opening {name ?? hostName(addr)}…</p>
          </div>
        ) : (
          <StartPage onOpen={go} />
        )}
      </div>
    </div>
  );
}

/** Your sources' sites, one tap away. */
function StartPage({ onOpen }: { onOpen: (url: string, extId?: string) => void }) {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const repoData = useRepoData();
  const available = useMemo(() => availableMap(repoData), [repoData]);
  const sources = [...usableExtensions(installed, showAdult)].sort((a, b) => a.name.localeCompare(b.name));
  const [busy, setBusy] = useState('');
  const [clearing, setClearing] = useState(false);

  const visit = async (e: ExtMeta) => {
    setBusy(e.id);
    const url = await siteOfExtension(e);
    setBusy('');
    if (url) onOpen(url, e.id);
    else toast(`${e.name} doesn't say where its site is`, 'error');
  };
  const clear = () => {
    setClearing(false);
    void window.lumina.browser?.clear().then(
      () => toast('Website data cleared', 'success'),
      () => toast("Couldn't clear the website data", 'error'),
    );
  };

  return (
    <div className="site-start">
      <FreeAnime onOpen={onOpen} />
      <h2>Your sources' sites</h2>
      <p className="muted">If a source asks for a check or a login, open its site and do it there. The source uses it when you come back.</p>
      {!sources.length && <p className="muted">No sources installed yet.</p>}
      <div className="site-tiles">
        {sources.map((e) => (
          <button key={e.id} className="site-tile glass" disabled={!!busy} onClick={() => void visit(e)}>
            <SourceIcon className="ext-icon" name={e.name} candidates={extIconCandidates(e, available.get(e.id))} />
            <span>{e.name}</span>
            {busy === e.id && <Spinner size={16} />}
          </button>
        ))}
      </div>
      <div className="site-clear">
        {clearing ? (
          <>
            <span className="muted small">This logs you out of every site here and forgets their checks.</span>
            <button className="btn sm danger" onClick={clear}>
              Clear it
            </button>
            <button className="btn sm glass" onClick={() => setClearing(false)}>
              Keep it
            </button>
          </>
        ) : (
          <button className="btn sm glass" onClick={() => setClearing(true)}>
            <ITrash size={14} /> Clear website data
          </button>
        )}
      </div>
    </div>
  );
}
