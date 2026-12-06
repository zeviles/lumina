import { useEffect, useRef, useState } from 'react';
import { goBack, navigate, usePlayer, useRoute, useCanGoBack, type Route } from './nav';
import { useAppState } from './state';
import { useToasts } from './lib/toast';
import { cx } from './lib/util';
import { Home } from './pages/Home';
import { Search } from './pages/Search';
import { Library } from './pages/Library';
import { AnimePage } from './pages/Anime';
import { Extensions } from './pages/Extensions';
import { Downloads, useDownloads } from './pages/Downloads';
import { Settings } from './pages/Settings';
import { Player } from './player/Player';
import { AudioToggle } from './components/ui';
import { IBack, IDownload, IHome, ILibrary, IPuzzle, ISearch, ISettings, IShield } from './components/icons';

const NAV: { route: Route; label: string; icon: typeof IHome }[] = [
  { route: { name: 'home' }, label: 'Home', icon: IHome },
  { route: { name: 'search' }, label: 'Browse', icon: ISearch },
  { route: { name: 'library' }, label: 'Library', icon: ILibrary },
  { route: { name: 'downloads' }, label: 'Downloads', icon: IDownload },
  { route: { name: 'extensions' }, label: 'Extensions', icon: IPuzzle },
  { route: { name: 'settings' }, label: 'Settings', icon: ISettings },
];

export function App() {
  const route = useRoute();
  const canBack = useCanGoBack();
  const player = usePlayer();
  const auth = useAppState((s) => s.auth);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const contentRef = useRef<HTMLElement>(null);
  const [q, setQ] = useState('');
  const [tasks] = useDownloads();
  const activeDownloads = tasks.filter((t) => t.status === 'downloading' || t.status === 'queued').length;

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
  }, [route]);

  useEffect(() => {
    const onKey = (e: MouseEvent) => {
      if (e.button === 3) goBack(); // mouse "back" button
    };
    window.addEventListener('mouseup', onKey);
    return () => window.removeEventListener('mouseup', onKey);
  }, []);

  let page: React.ReactNode;
  switch (route.name) {
    case 'home':
      page = <Home />;
      break;
    case 'search':
      page = <Search initialQuery={route.q} initialGenre={route.genre} />;
      break;
    case 'library':
      page = <Library />;
      break;
    case 'anime':
      page = <AnimePage key={route.id} id={route.id} />;
      break;
    case 'extensions':
      page = <Extensions />;
      break;
    case 'downloads':
      page = <Downloads />;
      break;
    case 'settings':
      page = <Settings />;
      break;
  }

  const playerKey = player ? (player.kind === 'online' ? `o${player.mediaId}` : `d${player.task.mediaId}`) : '';

  return (
    <div className={cx('app', `os-${window.lumina.platform}`)}>
      <Backdrop />
      <aside className="sidebar glass strong">
        <div className="logo">
          <span className="logo-mark" />
          <span>Lumina</span>
        </div>
        <nav>
          {NAV.map(({ route: r, label, icon: Icon }) => (
            <button
              key={label}
              className={cx('nav-item', route.name === r.name && 'on')}
              onClick={() => navigate(r)}
            >
              <Icon size={20} />
              <span>{label}</span>
              {r.name === 'downloads' && activeDownloads > 0 && <span className="nav-badge">{activeDownloads}</span>}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <button className="account-chip" onClick={() => navigate(auth ? { name: 'library' } : { name: 'settings' })}>
          {auth?.user.avatar ? <img src={auth.user.avatar} alt="" /> : <span className="avatar-ph">AL</span>}
          <span>
            <b>{auth ? auth.user.name : 'Log in'}</b>
            <small>{auth ? 'Synced with AniList' : 'Sync with AniList'}</small>
          </span>
        </button>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="icon-btn glass no-drag" onClick={goBack} disabled={!canBack} aria-label="Back">
            <IBack size={18} />
          </button>
          {route.name !== 'search' && (
            <form
              className="top-search glass no-drag"
              onSubmit={(e) => {
                e.preventDefault();
                navigate({ name: 'search', q });
                setQ('');
              }}
            >
              <ISearch size={16} />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search anime…" />
            </form>
          )}
          <div className="spacer" />
          {showAdult && (
            <span className="adult-indicator no-drag" title="18+ content is visible">
              <IShield size={14} /> 18+ on
            </span>
          )}
          <div className="no-drag">
            <AudioToggle size="sm" />
          </div>
        </header>
        <main className="content" ref={contentRef}>
          {page}
        </main>
      </div>

      {player && <Player key={playerKey} {...player} />}
      <Toasts />
    </div>
  );
}

function Backdrop() {
  return (
    <div className="backdrop" aria-hidden>
      <span className="blob b1" />
      <span className="blob b2" />
      <span className="blob b3" />
      <span className="grain" />
    </div>
  );
}

function Toasts() {
  const toasts = useToasts();
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={cx('toast glass strong', t.kind)}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
