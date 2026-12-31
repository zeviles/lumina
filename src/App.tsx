import { Avatar } from './components/Cover';
import { useProfilePic } from './lib/profile';
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { sweepLinks } from './lib/savedLinks';
import { cleanupTrials } from './lib/sourceFinder';
import { CloudflareCheck } from './components/CloudflareCheck';
import { SiteBrowser } from './components/SiteBrowser';
import { ShareSheet } from './components/ShareSheet';
import { openShares, shareBusy, takeShare } from './lib/share';
import { accentIsLight, ADAPTIVE, BG_STYLES, DEFAULT_CUSTOM, themeById } from './lib/themes';
import { artPalette, useArt, type Palette } from './lib/backdrop';
import { Backdrop } from './components/Backdrop';
import { createPortal } from 'react-dom';

/** Overlays go to the app root, so the top bar's stacking context can't trap them under the tab bar. */
const overlay = (node: ReactNode) => createPortal(node, document.querySelector('.app') ?? document.body);
import { cameBack, closePlayer, closeReader, closeRecap, goBack, handleBack, keptOf, navigate, onLeave, routeId, usePlayer, useReader, useRecap, useRoute, useCanGoBack, type Route } from './nav';
import { getState, updateSettings, useAppState } from './state';
import { toast } from './lib/toast';
import { Toasts } from './components/Toasts';
import { cx } from './lib/util';
import { flushPendingSync } from './lib/anilist';
import { checkLibraryUpdates, pushWatchList } from './lib/library';
import { checkReminders, pushReminders } from './lib/reminders';
import { autoUpdateExtensions, extUpdates, useRepoData } from './lib/repos';
import { refreshTitleIndex } from './lib/titleIndex';
import { clearSearchCaches } from './lib/smartSearch';
import { PinPromptHost, setShowAdult } from './lib/pin';
import { startAppUpdateChecks } from './lib/appUpdate';
import { startRelayList } from './lib/relay';
import { UpdatePrompt } from './components/UpdatePrompt';
import { MoveFromOld } from './components/MoveFromOld';
import { PartyPanel } from './components/PartyPanel';
import { joinParty, lastParty, partyClosing, usePartyState } from './lib/party';
import { beforeClose } from './lib/closing';
import { Home } from './pages/Home';
// Only Home is in the start-up bundle; every other page loads the first time it opens (and all of them are
// fetched quietly a few seconds after start, so opening one later is still instant). The app opens faster,
// most of all on slower phones.
const pages = {
  search: () => import('./pages/Search'),
  library: () => import('./pages/Library'),
  anime: () => import('./pages/Anime'),
  extensions: () => import('./pages/Extensions'),
  downloads: () => import('./pages/Downloads'),
  settings: () => import('./pages/Settings'),
  sources: () => import('./pages/Sources'),
  activity: () => import('./pages/Activity'),
  stats: () => import('./pages/Stats'),
};
const Search = lazy(() => pages.search().then((m) => ({ default: m.Search })));
const Library = lazy(() => pages.library().then((m) => ({ default: m.Library })));
const AnimePage = lazy(() => pages.anime().then((m) => ({ default: m.AnimePage })));
const Extensions = lazy(() => pages.extensions().then((m) => ({ default: m.Extensions })));
const Downloads = lazy(() => pages.downloads().then((m) => ({ default: m.Downloads })));
const Settings = lazy(() => pages.settings().then((m) => ({ default: m.Settings })));
const Browse = lazy(() => pages.sources().then((m) => ({ default: m.Browse })));
const SourceCatalog = lazy(() => pages.sources().then((m) => ({ default: m.SourceCatalog })));
const SourceItemPage = lazy(() => pages.sources().then((m) => ({ default: m.SourceItemPage })));
const History = lazy(() => pages.activity().then((m) => ({ default: m.History })));
const Stats = lazy(() => pages.stats().then((m) => ({ default: m.Stats })));
const RecapLayer = lazy(() => import('./components/Recap').then((m) => ({ default: m.RecapLayer })));
const Updates = lazy(() => pages.activity().then((m) => ({ default: m.Updates })));
setTimeout(() => {
  // The likeliest next pages first, one after another, so they don't compete with what Home is loading.
  const order = [pages.anime, pages.search, pages.library, pages.sources, pages.settings, pages.extensions, pages.activity, pages.downloads, pages.stats];
  void order.reduce((p, load) => p.then(() => load().then(() => {}, () => {})), Promise.resolve());
}, 3000);
// The player (with hls.js) and the reader load on first use, so the app starts faster. They are
// fetched in the background shortly after start, so opening one is still instant.
const loadPlayer = () => import('./player/Player');
const loadReader = () => import('./reader/Reader');
const Player = lazy(() => loadPlayer().then((m) => ({ default: m.Player })));
const Reader = lazy(() => loadReader().then((m) => ({ default: m.Reader })));
setTimeout(() => void loadPlayer().then(loadReader).catch(() => {}), 2500);
import { KindToggle, Spinner } from './components/ui';
import { likelyFirst } from './lib/autoSource';
import { setWatching, warmExtensions } from './lib/extensions';
import { retryFailed, useActiveDownloads } from './lib/downloads';
import { startOfflineProgress } from './lib/offlineProgress';
import { startDownloadCleanup } from './lib/downloadRules';
import { startSeriesQueue } from './lib/seriesDownload';
import { startCloudSync } from './lib/cloudSync';
import { startDevices } from './lib/devices';
import { tellIncognitoEnded, toggleIncognito } from './lib/incognito';
import { IncognitoAsk, IncognitoBar } from './components/Incognito';
import { offerLost } from './lib/lost';
import { Safe } from './components/Safe';
const News = lazy(() => import('./pages/News').then((m) => ({ default: m.News })));
const CastPage = lazy(() => import('./pages/People').then((m) => ({ default: m.CastPage })));
const CharacterPage = lazy(() => import('./pages/People').then((m) => ({ default: m.CharacterPage })));
const StaffPage = lazy(() => import('./pages/People').then((m) => ({ default: m.StaffPage })));
import {
  IBack,
  IBell,
  IChart,
  IClock,
  ICompass,
  IDownload,
  IFilm,
  IHome,
  ILibrary,
  IMenu,
  IMore,
  INews,
  IPuzzle,
  ISearch,
  ISettings,
  IShield,
  IIncognito,
  IUsers,
} from './components/icons';

type NavItem = { route: Route; label: string; icon: typeof IHome; mobile?: boolean };
const NAV: NavItem[] = [
  { route: { name: 'home' }, label: 'Home', icon: IHome, mobile: true },
  { route: { name: 'search' }, label: 'Discover', icon: ISearch, mobile: true },
  { route: { name: 'library' }, label: 'Library', icon: ILibrary, mobile: true },
  { route: { name: 'updates' }, label: 'Updates', icon: IBell },
  { route: { name: 'history' }, label: 'History', icon: IClock },
  { route: { name: 'browse' }, label: 'Sources', icon: ICompass, mobile: true },
  { route: { name: 'downloads' }, label: 'Downloads', icon: IDownload },
  { route: { name: 'extensions' }, label: 'Extensions', icon: IPuzzle },
  { route: { name: 'settings' }, label: 'Settings', icon: ISettings, mobile: true },
  { route: { name: 'news' }, label: 'News', icon: INews },
];
const SECTION: Partial<Record<Route['name'], Route['name']>> = { stats: 'history', source: 'browse', sourceItem: 'browse', anime: 'search', cast: 'search', character: 'search', staff: 'search' };

/** Applies the appearance settings as CSS variables. */
function useAppearance(): string[] {
  const s = useAppState((st) => st.settings);
  // Adaptive: the colours of the title on screen, kept until the next one's are known.
  const art = useArt();
  const adaptive = s.theme === ADAPTIVE;
  const [found, setFound] = useState<Palette | null>(null);
  useEffect(() => {
    if (!adaptive || !art) return;
    let alive = true;
    void artPalette(art).then((p) => alive && p && setFound(p));
    return () => {
      alive = false;
    };
  }, [adaptive, art]);
  const t = adaptive && found ? found : s.theme === 'custom' ? { ...DEFAULT_CUSTOM, ...s.customTheme } : themeById(s.theme);
  useEffect(() => {
    const r = document.documentElement.style;
    r.setProperty('--hue', String(adaptive && found ? found.hue : s.accentHue));
    r.setProperty('--acc-sat', `${adaptive && found ? found.sat : s.accentSat}%`);
    // White text on a pale accent (cyan, yellow, pink…) can't be read: those get dark text.
    document.documentElement.classList.toggle('accent-light', accentIsLight(adaptive && found ? found.hue : s.accentHue, adaptive && found ? found.sat : s.accentSat));
    document.documentElement.classList.toggle('oled', s.oled);
    // Theme backdrop colours and style.
    t.c.forEach((c, i) => r.setProperty(`--t${i + 1}`, c));
    r.setProperty('--bg', s.oled ? '#000' : t.base);
    r.setProperty('--bg-2', s.oled ? '#000' : t.base);
    const html = document.documentElement;
    for (const b of BG_STYLES) html.classList.toggle(`bg-${b.id}`, (s.bgStyle ?? 'mesh') === b.id);
    html.classList.toggle('bg-still-motion', s.bgMotion === false);
    // Interface text size and font.
    r.setProperty('--ui-scale', String(s.uiScale ?? 1));
    document.documentElement.dataset.covers = s.coverSize ?? 'large';
  }, [s.accentHue, s.accentSat, s.oled, s.theme, s.customTheme, s.bgStyle, s.bgMotion, s.uiScale, s.coverSize, adaptive, found]);
  return [...t.c, t.base];
}

/** Background jobs: send queued AniList changes, check repos and library for updates. */
function useBackgroundJobs() {
  useEffect(() => {
    const flush = () => void flushPendingSync();
    flush();
    window.addEventListener('online', flush);
    // Back online after a drop: downloads that failed resume where they stopped. Paused ones stay paused, unless
    // "continue paused downloads by themselves" is on.
    const resumeDownloads = () =>
      void retryFailed(undefined, !getState().settings.dlAutoResume).then((r) => r.ok && toast(`Back online: resuming ${r.ok} download${r.ok > 1 ? 's' : ''}`, 'success'));
    window.addEventListener('online', resumeDownloads);
    const stopCloud = startCloudSync();
    const stopLive = startDevices();
    tellIncognitoEnded();
    offerLost();
    const stopCleanup = startDownloadCleanup();
    const stopQueue = startSeriesQueue();
    const stopOffline = startOfflineProgress();
    // Extensions tried out while looking for a title, left over if the app closed mid-search.
    cleanupTrials();
    sweepLinks();
    const syncTimer = setInterval(flush, 5 * 60_000);
    // Keep extensions current (anime and manga, from every repository): now, every hour while the app is open,
    // and when you come back to it after an hour or more.
    let extsAt = 0;
    let extRetry: ReturnType<typeof setTimeout> | undefined;
    const updateExts = () => {
      if (navigator.onLine === false) return;
      extsAt = Date.now();
      clearTimeout(extRetry);
      void autoUpdateExtensions().then(({ names, failed }) => {
        // A repository that couldn't be reached is asked again in 10 minutes, not in an hour.
        if (failed) extRetry = setTimeout(updateExts, 10 * 60_000);
        if (names.length) toast(`Updated ${names.length === 1 ? names[0] : `${names.length} extensions`}`, 'success');
      });
    };
    updateExts();
    const extTimer = setInterval(updateExts, 3600_000);
    window.addEventListener('online', updateExts);
    // Keep search aware of new and upcoming releases: a few seconds after start, then every half hour (it
    // only re-downloads when its copy is 90 minutes old).
    // A shared video goes first: AniList answers 30 questions a minute, and this takes 16 of them.
    const freshen = () => void setTimeout(() => (shareBusy() ? setTimeout(freshen, 45_000) : void refreshTitleIndex().then((changed) => changed && clearSearchCaches())), 2500);
    const indexFirst = setTimeout(freshen, 4000);
    const indexTimer = setInterval(freshen, 30 * 60_000);
    // New episodes / chapters of library and recently watched titles: looked for at start, every hour while open, and
    // when you come back to the app after a while.
    const check = () => {
      const s = getState();
      if (s.settings.autoCheckUpdates && navigator.onLine !== false && Date.now() - s.lastUpdateCheck > 3600_000) void checkLibraryUpdates();
    };
    const first = setTimeout(check, 8000);
    // Reminders: a look a while after the start, and every hour (it only asks when one is due or five hours have passed).
    const remindFirst = setTimeout(() => (void pushReminders(), void checkReminders()), 14_000);
    const remindEach = setInterval(() => void checkReminders(), 3600_000);
    const offTitle = window.lumina.onOpenTitle?.((id) => navigate({ name: 'anime', id }));
    // Android: keep the background new-episode check's list current, and open Updates when a notification was tapped.
    const watchFirst = setTimeout(() => void pushWatchList(), 12_000);
    const opened = () => {
      void window.lumina.takeOpen?.().then((page) => page === 'updates' ? navigate({ name: 'updates' }) : /^title:\d+$/.test(page) && navigate({ name: 'anime', id: Number(page.slice(6)) }), () => {});
      void takeShare();
    };
    opened();
    const offShare = window.lumina.onShare?.(() => void takeShare());
    const upd = setInterval(check, 15 * 60_000);
    const onBack = () => {
      if (document.visibilityState !== 'visible') return;
      freshen();
      check();
      opened();
      if (Date.now() - extsAt > 3600_000) updateExts();
    };
    document.addEventListener('visibilitychange', onBack);
    const stopAppUpdates = startAppUpdateChecks();
    // The relay list on GitHub (device sync and parties): read now, then hourly and when back in front.
    startRelayList();
    warmExtensions(likelyFirst());
    const discover = setTimeout(() => void pages.search().then((m) => m.warmDiscover(), () => {}), 3500);
    const offParty = beforeClose(partyClosing);
    // Lumina closed in the middle of a watch party (a crash, the phone clearing memory): offer the way back.
    const back = lastParty();
    if (back) toast('You were in a watch party', 'alert', { label: 'Rejoin', run: () => void joinParty(back, true).catch(() => {}) });
    return () => {
      offParty();
      offShare?.();
      stopAppUpdates();
      stopCloud();
      stopLive();
      stopCleanup();
      stopQueue();
      stopOffline();
      window.removeEventListener('online', resumeDownloads);
      window.removeEventListener('online', flush);
      clearInterval(syncTimer);
      clearTimeout(indexFirst);
      clearTimeout(discover);
      clearInterval(indexTimer);
      clearInterval(extTimer);
      clearTimeout(extRetry);
      window.removeEventListener('online', updateExts);
      clearTimeout(first);
      clearTimeout(remindFirst);
      clearInterval(remindEach);
      offTitle?.();
      clearTimeout(watchFirst);
      clearInterval(upd);
      document.removeEventListener('visibilitychange', onBack);
    };
  }, []);
}

export function App() {
  const route = useRoute();
  const canBack = useCanGoBack();
  const player = usePlayer();
  const reader = useReader();
  // A site's Cloudflare check may only be shown while something is open to watch or read (set before it loads).
  const watchingNow = !!player || !!reader;
  useLayoutEffect(() => setWatching(watchingNow), [watchingNow]);
  const auth = useAppState((s) => s.auth);
  const pic = useProfilePic();
  const showAdult = useAppState((s) => s.settings.showAdult);
  const incognito = useAppState((s) => s.settings.incognito);
  const party = usePartyState();
  const [partyOpen, setPartyOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const collapsed = useAppState((s) => s.settings.railCollapsed);
  const kind = useAppState((s) => s.settings.kind);
  const installed = useAppState((s) => s.installed);
  const newUpdates = useAppState((s) => s.updates.length);
  const pending = useAppState((s) => s.pendingSync.length);
  const repoData = useRepoData();
  const contentRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const activeDownloads = useActiveDownloads();
  const extUpd = extUpdates(installed, repoData).length;
  const bgColors = useAppearance();
  useBackgroundJobs();

  // A page opens at its top, or where you left it when you come back to it (as soon as its list is long enough again).
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    const want = cameBack() ? ((keptOf(route).get('#scroll') as number) ?? 0) : 0;
    const jump = () => el.scrollTo({ top: want, behavior: 'instant' });
    jump();
    onLeave((from) => keptOf(from).set('#scroll', el.scrollTop));
    const until = Date.now() + 4000;
    const timer = want
      ? window.setInterval(() => {
          if (Math.abs(el.scrollTop - want) > 2) jump();
          if (Math.abs(el.scrollTop - want) <= 2 || Date.now() > until) stop();
        }, 80)
      : 0;
    const stop = () => clearInterval(timer);
    const own = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    own.forEach((e) => window.addEventListener(e, stop, { passive: true }));
    return () => {
      stop();
      own.forEach((e) => window.removeEventListener(e, stop));
    };
  }, [route]);

  useEffect(() => {
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3) return; // the mouse's "back" button
      if (document.querySelector('.reader')) handleBack();
      else if (!getStateOpen()) goBack();
    };
    // Keyboard shortcuts: Ctrl/Cmd+K or "/" search, Alt+1…9 and 0 sections, Alt+← back, Ctrl+B sidebar.
    const onKey = (e: KeyboardEvent) => {
      if (getStateOpen()) return;
      const t = e.target as HTMLElement;
      const typing = t?.tagName === 'INPUT' || t?.tagName === 'TEXTAREA' || t?.tagName === 'SELECT';
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        if (searchRef.current) searchRef.current.focus();
        else navigate({ name: 'search' });
      } else if (e.altKey && /^[0-9]$/.test(e.key)) {
        const item = NAV[(Number(e.key) + 9) % 10];
        if (item) {
          e.preventDefault();
          navigate(item.route);
        }
      } else if (e.altKey && e.key === 'ArrowLeft') {
        goBack();
      } else if (e.key === 'b' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        updateSettings({ railCollapsed: !getState().settings.railCollapsed });
      }
    };
    const getStateOpen = () => !!document.querySelector('.player, .reader, .site-browser');
    window.addEventListener('mouseup', onMouse);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mouseup', onMouse);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  let page: React.ReactNode;
  switch (route.name) {
    case 'home':
      page = <Home />;
      break;
    case 'search':
      page = <Search key={routeId(route)} initialQuery={route.q} initialGenre={route.genre} />;
      break;
    case 'library':
      page = <Library />;
      break;
    case 'anime':
      page = <AnimePage key={route.id} id={route.id} />;
      break;
    case 'news':
      page = <News />;
      break;
    case 'cast':
      page = <CastPage key={route.id} {...route} />;
      break;
    case 'character':
      page = <CharacterPage key={route.id} id={route.id} />;
      break;
    case 'staff':
      page = <StaffPage key={route.id} id={route.id} />;
      break;
    case 'browse':
      page = <Browse />;
      break;
    case 'source':
      page = <SourceCatalog key={`${route.extId}:${route.q ?? ''}`} extId={route.extId} initialQuery={route.q} />;
      break;
    case 'sourceItem':
      page = <SourceItemPage key={`${route.extId}:${route.itemId}`} {...route} />;
      break;
    case 'updates':
      page = <Updates />;
      break;
    case 'history':
      page = <History />;
      break;
    case 'stats':
      page = <Stats />;
      break;
    case 'extensions':
      page = <Extensions />;
      break;
    case 'downloads':
      page = <Downloads group={route.group} />;
      break;
    case 'settings':
      page = <Settings tab={route.tab} />;
      break;
  }

  const playerKey = player ? (player.kind === 'online' ? `o${player.mediaId}` : `d${player.task.mediaId}`) : '';
  // One reader per chapter: nothing from the last chapter (scroll position, page shapes, spreads) can leak into the next.
  const coverSpace = useAppState((s) => s.settings.coverSpace);
  useEffect(() => window.lumina.storage?.limit?.(coverSpace ?? 150), [coverSpace]);
  const readerKey = reader ? (reader.kind === 'online' ? `o${reader.mediaId}:${reader.chapters[reader.index]?.id ?? reader.index}` : `d${reader.task.id}`) : '';
  const recapOpen = useRecap();
  // After watching or reading: a new badge is told, once.
  const busy = !!(player || reader);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy) setTimeout(() => void import('./lib/recapNews').then((m) => m.tellBadges()).catch(() => {}), 1500);
    wasBusy.current = busy;
  }, [busy]);
  const section = SECTION[route.name] ?? route.name;
  const badge = (r: Route['name']) =>
    r === 'downloads' ? activeDownloads : r === 'updates' ? newUpdates : r === 'extensions' ? extUpd : 0;

  return (
    <div className={cx('app', `os-${window.lumina.platform}`, collapsed && 'rail-collapsed', (player || reader) && 'overlay-open')}>
      <Backdrop colors={bgColors} />
      <aside className="sidebar glass strong">
        <div className="logo">
          <button className="icon-btn rail-toggle no-drag" onClick={() => updateSettings({ railCollapsed: !collapsed })} title="Collapse sidebar (Ctrl+B)">
            <IMenu size={18} />
          </button>
          <span className="logo-mark" />
          <span className="logo-text">Lumina</span>
        </div>
        <nav>
          {NAV.map(({ route: r, label, icon: Icon, mobile }, i) => (
            <button
              key={label}
              className={cx('nav-item', section === r.name && 'on', !mobile && 'desktop-only')}
              // Shown above Settings; last in the list, so Alt+1…9 stay what they were.
              style={r.name === 'settings' ? { order: 1 } : undefined}
              onClick={() => navigate(r)}
              title={`${label} (Alt+${(i + 1) % 10})`}
            >
              <Icon size={20} />
              <span className="nav-label">{label}</span>
              {badge(r.name) > 0 && <span className="nav-badge">{badge(r.name)}</span>}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        {pending > 0 && (
          <div className="sync-pending small" title="AniList changes made offline, waiting to be sent">
            {pending} change{pending > 1 ? 's' : ''} waiting to sync
          </div>
        )}
        <button className="account-chip" onClick={() => navigate(auth ? { name: 'library' } : { name: 'settings', tab: 'account' })}>
          <Avatar src={pic} none={<span className="avatar-ph">AL</span>} />
          <span className="account-text">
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
              // Phones: the search is a round button that opens the full search page.
              onClick={() => window.matchMedia('(max-width: 560px)').matches && navigate({ name: 'search', q: '' })}
              onSubmit={(e) => {
                e.preventDefault();
                navigate({ name: 'search', q });
                setQ('');
              }}
            >
              <ISearch size={16} />
              <input ref={searchRef} value={q} onChange={(e) => setQ(e.target.value)} placeholder={window.lumina.platform === "android" || window.innerWidth < 820 ? `Search ${kind}…` : `Search ${kind}…  (Ctrl+K)`} />
            </form>
          )}
          <div className="spacer" />
          <div className="mobile-only no-drag top-shortcuts">
            <button className="icon-btn glass" onClick={() => navigate({ name: 'updates' })} aria-label="Updates">
              <IBell size={18} />
              {newUpdates > 0 && <span className="dot" />}
            </button>
            <button className="icon-btn glass" onClick={() => navigate({ name: 'downloads' })} aria-label="Downloads">
              <IDownload size={18} />
              {activeDownloads > 0 && <span className="dot" />}
            </button>
          </div>
          <button
            className={party.status === 'live' ? 'party-btn on no-drag' : 'party-btn no-drag'}
            title="Watch party: watch in sync with up to 9 friends"
            onClick={() => setPartyOpen((x) => !x)}
          >
            <IUsers size={15} />
            {party.status === 'live' && <span>{party.members.length}</span>}
          </button>
          {partyOpen && overlay(
            <div className="party-pop no-drag" onClick={() => setPartyOpen(false)}>
              <div className="party-pop-card glass strong" onClick={(e) => e.stopPropagation()}>
                <PartyPanel onClose={() => setPartyOpen(false)} />
              </div>
            </div>,
          )}
          <button
            className={incognito ? 'incognito-toggle on no-drag' : 'incognito-toggle no-drag'}
            title={incognito ? 'Incognito is on: nothing you watch or read is saved, synced or used for recommendations. Click to turn it off.' : 'Turn on Incognito until you close Lumina: nothing you watch or read is saved, synced or used for recommendations.'}
            aria-pressed={incognito}
            onClick={toggleIncognito}
          >
            <IIncognito size={15} />
            {incognito && <span>Incognito</span>}
          </button>
          {showAdult && (
            <button className="adult-indicator no-drag" title="18+ content is visible. Click to hide it." onClick={() => void setShowAdult(false)}>
              <IShield size={14} /> <span>18+ on</span>
            </button>
          )}
          <div className="no-drag">
            <KindToggle size="sm" />
          </div>
          {/* Phones: the less-used buttons live in one menu, so the bar stays calm. */}
          <button className="icon-btn glass no-drag top-more" onClick={() => setMoreOpen(true)} aria-label="More">
            <IMore size={18} />
            {(newUpdates > 0 || activeDownloads > 0 || party.status === 'live' || incognito) && <span className="dot" />}
          </button>
          {moreOpen && overlay(
            <div className="sheet-backdrop more-sheet-backdrop no-drag" onClick={() => setMoreOpen(false)}>
              <div className="more-sheet glass strong" onClick={(e) => e.stopPropagation()}>
                <button onClick={() => (setMoreOpen(false), navigate({ name: 'updates' }))}>
                  <IBell size={19} /> <span>Updates</span>
                  {newUpdates > 0 && <em>{newUpdates}</em>}
                </button>
                <button onClick={() => (setMoreOpen(false), navigate({ name: 'news' }))}>
                  <INews size={19} /> <span>News</span>
                </button>
                <button onClick={() => (setMoreOpen(false), navigate({ name: 'stats' }))}>
                  <IChart size={19} /> <span>Stats and recaps</span>
                </button>
                <button onClick={() => (setMoreOpen(false), openShares())}>
                  <IFilm size={19} /> <span>From your videos</span>
                </button>
                <button onClick={() => (setMoreOpen(false), navigate({ name: 'downloads' }))}>
                  <IDownload size={19} /> <span>Downloads</span>
                  {activeDownloads > 0 && <em>{activeDownloads}</em>}
                </button>
                <button onClick={() => (setMoreOpen(false), navigate({ name: 'extensions' }))}>
                  <IPuzzle size={19} /> <span>Extensions</span>
                  {extUpd > 0 && <em>{extUpd}</em>}
                </button>
                <button onClick={() => (setMoreOpen(false), setPartyOpen(true))}>
                  <IUsers size={19} /> <span>Watch party</span>
                  {party.status === 'live' && <em>{party.members.length}</em>}
                </button>
                <button onClick={() => (setMoreOpen(false), toggleIncognito())}>
                  <IIncognito size={19} /> <span>Incognito</span>
                  <i className={incognito ? 'sw on' : 'sw'} />
                </button>
                {showAdult && (
                  <button onClick={() => (setMoreOpen(false), void setShowAdult(false))}>
                    <IShield size={19} /> <span>Hide 18+ content</span>
                  </button>
                )}
              </div>
            </div>,
          )}
        </header>
        <IncognitoBar />
        <main className="content" ref={contentRef}>
          <Safe name={`Page ${route.name}`} at={route}>
            <Suspense fallback={<div className="center-pad"><Spinner /></div>}>{page}</Suspense>
          </Safe>
        </main>
      </div>

      <IncognitoAsk />
      <Suspense fallback={null}>
        {player && (
          <Safe name="Player" key={`p${playerKey}`} at={player} onClose={closePlayer}>
            <Player key={playerKey} {...player} />
          </Safe>
        )}
        {reader && (
          <Safe name="Reader" key={`r${readerKey}`} at={reader} onClose={closeReader}>
            <Reader key={readerKey} {...reader} />
          </Safe>
        )}
      </Suspense>
      <Suspense fallback={null}>
        {recapOpen && (
          <Safe name="Recap" at={recapOpen} onClose={closeRecap}>
            <RecapLayer />
          </Safe>
        )}
      </Suspense>
      {[ShareSheet, SiteBrowser, PinPromptHost, UpdatePrompt, MoveFromOld, Toasts, CloudflareCheck].map((Part) => (
        <Safe key={Part.name} name={Part.name} quiet>
          <Part />
        </Safe>
      ))}
    </div>
  );
}
