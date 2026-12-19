import { askForLogin, stayLoggedOut, useDevices } from '../lib/devices';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../lib/util';
import { ADAPTIVE, BG_STYLES, DEFAULT_CUSTOM, hueOf, THEMES, themeById, themePreview } from '../lib/themes';
import { artPalette, BG_FILE_TYPES, clearOwnMedia, hexHsl, hslHex, ownMedia, setOwnMedia, useArt, type Palette } from '../lib/backdrop';
import { UI_FONTS } from '../lib/uiFonts';
import { clearAniCache, flushPendingSync, loginAniList } from '../lib/anilist';
import { backupIsEncrypted, createBackup, restoreBackup } from '../lib/library';
import { clearDiagnostics, diagnosticsCount, diagnosticsReport } from '../lib/diagnostics';
import { requirePin, setPin, setShowAdult } from '../lib/pin';
import { toast } from '../lib/toast';
import { APP_VERSION, checkForAppUpdate, githubRepo, reopenUpdate, useAppUpdate } from '../lib/appUpdate';
import { getState, READER_MODES, setState, updateSettings, useAppState, type ReaderMode, type TitleLang } from '../state';
import { AudioToggle, LangToggle, Modal, Segmented, Toggle } from '../components/ui';
import { syncCloudNow, useCloudSyncStatus } from '../lib/cloudSync';
import { DeviceSync } from '../components/DeviceSync';
import { ProfileSection } from '../components/ProfilePicker';
import { SubLines } from '../player/SubLines';
import { SUB_ANIMS, SUB_COLORS, SUB_FONTS, SUB_LOOKS, type SubAnim, type SubFont, type SubLook } from '../lib/subStyle';
import { IExternal, ISearch, IX } from '../components/icons';

const TAG_SUGGESTIONS = ['Ecchi', 'Gore', 'Nudity', 'Horror', 'Boys\' Love', 'Yuri', 'Body Horror', 'Suicide'];
const isDesktop = () => ['win32', 'darwin', 'linux'].includes(window.lumina.platform);

export function Settings() {
  const s = useAppState((st) => st.settings);
  const pending = useAppState((st) => st.pendingSync);
  const seriesCount = useAppState((st) => Object.keys(st.readerSeries ?? {}).length);
  const pageRef = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState('');
  const [found, setFound] = useState(-1);
  // Search: only the settings (and their sections) whose text matches stay on screen.
  useEffect(() => {
    const root = pageRef.current;
    if (!root) return;
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    let count = 0;
    for (const sec of root.querySelectorAll<HTMLElement>(':scope > section')) {
      const head = (sec.querySelector('h2')?.textContent ?? '').toLowerCase();
      const rows = [...sec.querySelectorAll<HTMLElement>('.setting-row')];
      let any = false;
      for (const r of rows) {
        const hit = !words.length || words.every((w) => head.includes(w) || (r.textContent ?? '').toLowerCase().includes(w));
        r.style.display = hit ? '' : 'none';
        if (hit) (any = true), count++;
      }
      const secHit = !words.length || any || (!rows.length && words.every((w) => (sec.textContent ?? '').toLowerCase().includes(w)));
      if (!rows.length && secHit && words.length) count++;
      sec.style.display = secHit ? '' : 'none';
    }
    setFound(words.length ? count : -1);
  }, [find]);
  return (
    <div className="page settings" ref={pageRef}>
      <h1>Settings</h1>
      <div className="settings-find glass">
        <ISearch size={16} />
        <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search settings…" aria-label="Search settings" />
        {find && (
          <button className="icon-btn" onClick={() => setFind('')} title="Clear">
            <IX size={14} />
          </button>
        )}
      </div>
      {found === 0 && <div className="muted center-pad">No settings match “{find}”.</div>}
      <Account />
      <ProfileSection />

      <section className="glass card-section">
        <h2>Content</h2>
        <SettingRow
          title="Show 18+ content"
          desc={`Shows adult titles from AniList and 18+ extensions. When off, they are hidden everywhere in the app.${s.pinHash ? ' Turning it on needs your PIN.' : ''}`}
        >
          <Toggle checked={s.showAdult} onChange={(v) => void setShowAdult(v)} />
        </SettingRow>
        <SettingRow title="Blur 18+ covers" desc="When 18+ is shown, adult covers stay blurred until you hover or open them. Off: they show like any other cover.">
          <Toggle checked={s.blurAdult} onChange={(v) => updateSettings({ blurAdult: v })} />
        </SettingRow>
        <BlockedTags />
        <PinSetting />
        <SettingRow title="Trailer previews on hover" desc="Plays a muted trailer in the hover card (long-press on phones) after a moment.">
          <Toggle checked={s.trailerPreviews} onChange={(v) => updateSettings({ trailerPreviews: v })} />
        </SettingRow>
        <SettingRow title="Title language">
          <Segmented<TitleLang>
            size="sm"
            value={s.titleLang}
            onChange={(v) => updateSettings({ titleLang: v })}
            options={[
              { value: 'english', label: 'English' },
              { value: 'romaji', label: 'Romaji' },
              { value: 'native', label: 'Native' },
            ]}
          />
        </SettingRow>
      </section>

      <Appearance />

      <section className="glass card-section">
        <h2>Player</h2>
        <SettingRow title="Audio" desc="Default to subtitles or dub. You can also switch from the top bar or inside the player.">
          <AudioToggle size="sm" />
        </SettingRow>
        <SettingRow title="Auto-play next episode">
          <Toggle checked={s.autoNext} onChange={(v) => updateSettings({ autoNext: v })} />
        </SettingRow>
        <SettingRow title="Download the next episodes on Wi-Fi" desc="When you finish an episode, the next ones download for offline watching, only on Wi-Fi (never on mobile data).">
          <Segmented<string>
            size="sm"
            value={String(s.autoDownloadNext ?? 0)}
            onChange={(v) => updateSettings({ autoDownloadNext: Number(v) })}
            options={[
              { value: '0', label: 'Off' },
              { value: '1', label: '1' },
              { value: '2', label: '2' },
              { value: '3', label: '3' },
            ]}
          />
        </SettingRow>
        <SettingRow title="Skip intros and outros automatically" desc="Uses AniSkip timestamps when they exist for the episode. Otherwise a Skip button appears.">
          <Toggle checked={s.autoSkipIntro} onChange={(v) => updateSettings({ autoSkipIntro: v })} />
        </SettingRow>
        <SettingRow title="Thumbnail preview on the seek bar">
          <Toggle checked={s.scrubPreview} onChange={(v) => updateSettings({ scrubPreview: v })} />
        </SettingRow>
      </section>

      <SubtitleSettings />

      <section className="glass card-section">
        <h2>Reader</h2>
        <SettingRow title="Manga language" desc="English picks English sources and shows English edition covers. Original picks sources in the title's own language (Japanese, Korean or Chinese). You can also switch from the top bar on the Manga tab.">
          <LangToggle size="sm" />
        </SettingRow>
        <ReadingModePicker />
        <SettingRow title="Read long-strip chapters as webtoons" desc="When a series has no mode of its own and its pages are long vertical strips, open it in Webtoon mode.">
          <Toggle checked={s.readerAutoDetect ?? true} onChange={(v) => updateSettings({ readerAutoDetect: v })} />
        </SettingRow>
        <SettingRow
          title="Series with their own reading mode"
          desc={seriesCount ? `${seriesCount} ${seriesCount === 1 ? 'series has its' : 'series have their'} own mode.` : 'None yet: a mode you pick in the reader is kept for that series.'}
        >
          <button className="btn sm glass" disabled={!seriesCount} onClick={() => setState('readerSeries', {})}>
            Reset all to preferred
          </button>
        </SettingRow>
        <SettingRow title="Tap zones" desc="Tap the right side for the next page and the left side to go back (in Webtoon it scrolls). The middle shows the controls.">
          <Segmented
            size="sm"
            value={s.readerTapZones ?? 'normal'}
            onChange={(v) => updateSettings({ readerTapZones: v })}
            options={[
              { value: 'normal', label: 'Normal' },
              { value: 'reversed', label: 'Reversed' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </SettingRow>
        <SettingRow title="Webtoon: go on to the next chapter by itself" desc="At the end of a chapter, the next one opens after 3 seconds (auto-scroll keeps going).">
          <Toggle checked={!!s.readerAutoNext} onChange={(v) => updateSettings({ readerAutoNext: v })} />
        </SettingRow>
        <SettingRow title="Update AniList when a chapter is read" desc="Counts a chapter (or a light novel chapter) as read once you reach the share of pages set in Chapter counts as read at (AniList account, above).">
          <Toggle checked={s.readerSync} onChange={(v) => updateSettings({ readerSync: v })} />
        </SettingRow>
      </section>

      <section className="glass card-section">
        <h2>Library</h2>
        <SettingRow title="Check for new episodes and chapters" desc="Checks the sources of your library and of what you watched or read recently: when the app starts, every hour while it's open, and when you come back to it.">
          <Toggle
            checked={s.autoCheckUpdates}
            onChange={(v) => {
              updateSettings({ autoCheckUpdates: v });
              if (v && 'Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
            }}
          />
        </SettingRow>
        <SettingRow title="Update extensions automatically" desc="Installs new versions of your extensions from their repositories when the app starts, every hour, and when you come back to it.">
          <Toggle checked={s.autoUpdateExts} onChange={(v) => updateSettings({ autoUpdateExts: v })} />
        </SettingRow>
        <SettingRow title="Download folder" desc="Downloaded episodes and chapters are stored in the app's data folder.">
          {window.lumina.canOpenFolder ? (
            <button className="btn glass" onClick={() => window.lumina.dl.openFolder()}>Open folder</button>
          ) : (
            <span className="muted small">Inside the app's storage</span>
          )}
        </SettingRow>
        {pending.length > 0 && (
          <SettingRow title={`${pending.length} AniList change${pending.length > 1 ? 's' : ''} waiting to sync`} desc="Made while offline. They're sent automatically when you're back online.">
            <button className="btn glass" onClick={() => flushPendingSync().then((n) => !n && toast('Still offline, or nothing to send'))}>
              Sync now
            </button>
          </SettingRow>
        )}
      </section>

      <DeviceSync />

      <Backup />

      <AppUpdates />

      <ReportProblem />

      <p className="muted small center">Lumina {APP_VERSION} · Data from AniList. Lumina hosts no content; sources come from the repositories you add.</p>
    </div>
  );
}

function Account() {
  const s = useAppState((st) => st.settings);
  const auth = useAppState((st) => st.auth);
  const [clientId, setClientId] = useState(s.anilistClientId);
  const [busy, setBusy] = useState(false);

  const lastUser = useAppState((st) => st.lastAniUser);
  const [advanced, setAdvanced] = useState(!!s.anilistClientId);
  const login = async (mode: 'browser' | 'window') => {
    const id = clientId.trim();
    if (id && !/^\d+$/.test(id)) {
      toast("A Client ID is a number. Leave it empty to use Lumina's built-in one.", 'error');
      return;
    }
    updateSettings({ anilistClientId: id });
    setBusy(true);
    try {
      const user = await loginAniList(mode);
      toast(`Logged in as ${user.name}`, 'success');
    } catch (e: any) {
      toast(String(e.message ?? 'Login failed').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error');
    } finally {
      setBusy(false);
    }
  };

  const devices = useDevices();
  const fromDevice = async () => {
    if (!devices.peers.some((p) => p.online)) return toast('Open Lumina on the device that is logged in, then try again.', 'error');
    if (await askForLogin(true)) toast('Asked your other devices. Confirm it there if they ask.', 'success');
    else toast('Couldn’t reach your other devices. Check this device is online.', 'error');
  };
  const logout = async () => {
    await window.lumina.anilistLogout();
    stayLoggedOut(true);
    setState('auth', null);
    clearAniCache();
    toast('Logged out');
  };

  return (
    <section className="glass card-section">
      <h2>AniList account</h2>
      {auth ? (
        <div className="account">
          {(s.profilePic || auth.user.avatar) && <img src={s.profilePic || auth.user.avatar} alt="" referrerPolicy="no-referrer" />}
          <div>
            <div className="account-name">{auth.user.name}</div>
            <div className="muted">Anime and manga progress, lists, scores and dates sync with AniList. Your login is stored encrypted.</div>
          </div>
          <div className="spacer" />
          <button className="btn glass" onClick={() => window.lumina.openExternal(`https://anilist.co/user/${auth.user.name}`)}>
            Profile <IExternal size={14} />
          </button>
          <button className="btn danger" onClick={logout}>Log out</button>
        </div>
      ) : (
        <div className="login-box">
          {lastUser ? (
            <button className="btn primary login-continue" disabled={busy} onClick={() => login('window')}>
              {lastUser.avatar && <img src={lastUser.avatar} alt="" />}
              {busy ? 'Waiting for AniList…' : `Continue as ${lastUser.name}`}
            </button>
          ) : (
            <button className="btn primary" disabled={busy} onClick={() => login('window')}>
              {busy ? 'Waiting for AniList…' : 'Log in with AniList'}
            </button>
          )}
          {devices.on && devices.peers.length > 0 && (
            <button className="btn glass" onClick={() => void fromDevice()}>
              Use the login from my other device
            </button>
          )}
          <p className="muted small">
            AniList opens in a window here. Approve Lumina and you're in: lists, progress and scores sync both ways. You stay logged in
            through updates.{' '}
            <a href="#" onClick={(e) => (e.preventDefault(), void login('browser'))}>
              Use my browser instead
            </a>
            {lastUser && (
              <>
                {' · '}
                <a href="#" onClick={(e) => (e.preventDefault(), setState('lastAniUser', null))}>
                  Not {lastUser.name}?
                </a>
              </>
            )}
            {' · '}
            <a href="#" onClick={(e) => (e.preventDefault(), setAdvanced(!advanced))}>
              Advanced
            </a>
          </p>
          {advanced && (
            <div className="inline-form">
              <input
                className="input glass"
                placeholder="Your own AniList Client ID (optional)"
                value={clientId}
                onChange={(e) => setClientId(e.target.value)}
              />
              <span className="muted small">
                Only if you made your own client at anilist.co/settings/developer, with the redirect URL <code>{window.lumina.anilistRedirect}</code>.
              </span>
            </div>
          )}
        </div>
      )}
      <SettingRow title="Auto-sync progress" desc="Update AniList when you finish an episode or chapter.">
        <Toggle checked={s.autoSync} onChange={(v) => updateSettings({ autoSync: v })} />
      </SettingRow>
      <SettingRow title="Episode counts as watched at" desc="How much of an episode you need to watch before it syncs.">
        <div className="range-wrap">
          <input
            type="range"
            min={50}
            max={100}
            step={5}
            value={Math.round(s.syncThreshold * 100)}
            onChange={(e) => updateSettings({ syncThreshold: Number(e.target.value) / 100 })}
          />
          <span>{Math.round(s.syncThreshold * 100)}%</span>
        </div>
      </SettingRow>
      <ReadThreshold />
      <CloudSyncSetting />
    </section>
  );
}

/** Manga and light novels: how much of a chapter you need to read before it counts as read (and syncs). */
function ReadThreshold() {
  const v = useAppState((st) => st.settings.readThreshold ?? 1);
  const pct = Math.round(v * 100);
  return (
    <SettingRow title="Chapter counts as read at" desc={pct >= 100 ? 'Manga and light novels: a chapter counts as read on its last page.' : `Manga and light novels: a chapter counts as read once you've seen ${pct}% of its pages.`}>
      <div className="range-wrap">
        <input type="range" min={50} max={100} step={5} value={pct} onChange={(e) => updateSettings({ readThreshold: Number(e.target.value) / 100 })} aria-label="Chapter counts as read at" />
        <span>{pct >= 100 ? 'Last page' : `${pct}%`}</span>
      </div>
    </SettingRow>
  );
}

/** The default reading mode, as cards that explain each mode (fits phones; the old switch overflowed). */
function ReadingModePicker() {
  const mode = useAppState((st) => st.settings.readerMode);
  const series = useAppState((st) => st.readerSeries ?? {});
  const others = Object.values(series).filter((x) => x.mode && x.mode !== mode).length;
  return (
    <div className="setting-row col">
      <div>
        <div className="setting-title">Preferred reading mode</div>
        <div className="muted small">Used for every series without a mode of its own. Picking a mode in the reader (or pressing M) keeps it for that series.</div>
      </div>
      <div className="mode-cards" role="radiogroup" aria-label="Preferred reading mode">
        {READER_MODES.map((m) => (
          <button key={m.value} role="radio" aria-checked={m.value === mode} className={m.value === mode ? 'mode-card on' : 'mode-card'} onClick={() => updateSettings({ readerMode: m.value })}>
            <ModeGlyph mode={m.value} />
            <b>{m.label}</b>
            <span className="small muted">{m.hint}</span>
          </button>
        ))}
      </div>
      {others > 0 && (
        <div className="mode-scope small">
          <span className="muted">
            {others} series {others === 1 ? 'uses' : 'use'} another mode of {others === 1 ? 'its' : 'their'} own.
          </span>
          <button className="btn sm glass" onClick={() => setState('readerSeries', {})}>
            Use {READER_MODES.find((x) => x.value === mode)?.label} for all
          </button>
        </div>
      )}
    </div>
  );
}

/** A tiny picture of how pages are laid out in each mode. */
function ModeGlyph({ mode }: { mode: ReaderMode }) {
  const page = (x: number, y: number, w = 14, h = 20, on = false) => <rect x={x} y={y} width={w} height={h} rx={2} className={on ? 'on' : ''} />;
  return (
    <svg className="mode-glyph" viewBox="0 0 48 32" aria-hidden>
      {mode === 'webtoon' && (
        <>
          {page(17, -6, 14, 12)}
          {page(17, 8, 14, 16, true)}
          {page(17, 26, 14, 12)}
        </>
      )}
      {mode === 'ltr' && (
        <>
          {page(9, 6, 14, 20, true)}
          {page(27, 6)}
          <path d="M40 16h5m-2-2 2 2-2 2" />
        </>
      )}
      {mode === 'rtl' && (
        <>
          {page(25, 6, 14, 20, true)}
          {page(7, 6)}
          <path d="M8 16H3m2-2-2 2 2 2" />
        </>
      )}
      {mode === 'vertical' && (
        <>
          {page(17, 2, 14, 20, true)}
          <path d="M24 26v5m-2-2 2 2 2-2" />
        </>
      )}
      {mode === 'double' && (
        <>
          {page(9, 6, 15, 20, true)}
          {page(24, 6, 15, 20, true)}
        </>
      )}
    </svg>
  );
}

/** Extensions and repositories follow your AniList account to other devices. */
function CloudSyncSetting() {
  const on = useAppState((st) => st.settings.aniCloudSync ?? true);
  const auth = useAppState((st) => st.auth);
  const status = useCloudSyncStatus();
  const [busy, setBusy] = useState(false);
  return (
    <SettingRow
      title="Sync extensions and repositories"
      desc={
        auth
          ? `Keeps your repositories, installed extensions, their settings (not passwords) and where you stopped in each episode the same on every device you log in to with this AniList account. Stored privately in your AniList account (no other cloud). ${status}`
          : 'Log in to AniList to keep repositories and extensions the same on all your devices.'
      }
    >
      <div className="row-actions">
        {auth && on && (
          <button
            className="btn sm glass"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await syncCloudNow();
                toast(r, 'success');
              } catch (e: any) {
                toast(`Sync failed: ${e.message}`, 'error');
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Syncing…' : 'Sync now'}
          </button>
        )}
        <Toggle checked={on} onChange={(v) => updateSettings({ aniCloudSync: v })} />
      </div>
    </SettingRow>
  );
}

function BlockedTags() {
  const tags = useAppState((st) => st.settings.blockedTags);
  const [t, setT] = useState('');
  const add = (x: string) => {
    const v = x.trim().toLowerCase();
    if (v && !tags.includes(v)) updateSettings({ blockedTags: [...tags, v] });
    setT('');
  };
  return (
    <div className="setting-row col">
      <div>
        <div className="setting-title">Hidden genres and tags</div>
        <div className="muted small">Titles with any of these AniList genres or tags are hidden everywhere, even when 18+ is on.</div>
      </div>
      <div className="tag-editor">
        {tags.map((x) => (
          <span key={x} className="pill on">
            {x}
            <button onClick={() => updateSettings({ blockedTags: tags.filter((y) => y !== x) })} aria-label={`Remove ${x}`}>
              <IX size={12} />
            </button>
          </span>
        ))}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add(t);
          }}
        >
          <input className="input glass sm" placeholder="Add a tag…" value={t} onChange={(e) => setT(e.target.value)} />
        </form>
      </div>
      <div className="tag-suggest">
        {TAG_SUGGESTIONS.filter((x) => !tags.includes(x.toLowerCase())).map((x) => (
          <button key={x} className="pill" onClick={() => add(x)}>
            + {x}
          </button>
        ))}
      </div>
    </div>
  );
}

function PinSetting() {
  const has = !!useAppState((st) => st.settings.pinHash);
  const [open, setOpen] = useState(false);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const start = async () => {
    if (has && !(await requirePin('Enter your current PIN'))) return;
    setOpen(true);
  };
  const save = async () => {
    if (a.length < 4) return toast('Use at least 4 digits', 'error');
    if (a !== b) return toast("The PINs don't match", 'error');
    await setPin(a);
    toast('PIN saved', 'success');
    setOpen(false);
    setA('');
    setB('');
  };
  return (
    <SettingRow title="PIN lock" desc="Ask for a PIN before turning on 18+ content and before opening hidden library categories.">
      <div className="row-actions">
        <button className="btn glass" onClick={start}>{has ? 'Change PIN' : 'Set PIN'}</button>
        {has && (
          <button
            className="btn glass"
            onClick={async () => {
              if (await requirePin('Enter your PIN to remove it')) {
                await setPin(null);
                toast('PIN removed');
              }
            }}
          >
            Remove
          </button>
        )}
      </div>
      {open && (
        <Modal title={has ? 'Change PIN' : 'Set a PIN'} onClose={() => setOpen(false)}>
          <form
            className="pin-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <input className="input glass pin-input" type="password" inputMode="numeric" placeholder="New PIN" autoFocus value={a} onChange={(e) => setA(e.target.value.replace(/\D/g, '').slice(0, 12))} />
            <input className="input glass pin-input" type="password" inputMode="numeric" placeholder="Repeat PIN" value={b} onChange={(e) => setB(e.target.value.replace(/\D/g, '').slice(0, 12))} />
            <p className="muted small">If you forget it, reinstalling the app or restoring a backup clears it.</p>
            <div className="form-actions">
              <button type="button" className="btn glass" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn primary">Save</button>
            </div>
          </form>
        </Modal>
      )}
    </SettingRow>
  );
}

function Appearance() {
  const s = useAppState((st) => st.settings);
  return (
    <section className="glass card-section">
      <h2>Appearance</h2>
      <ThemePicker />
      <SettingRow title="Pure black (OLED) mode" desc="Turns off transparency and blur for true black backgrounds and longer battery life.">
        <Toggle checked={s.oled} onChange={(v) => updateSettings({ oled: v })} />
      </SettingRow>
      {!s.oled && (
        <>
          <SettingRow title="Surface opacity" desc="How solid cards and menus are over the background.">
            <div className="range-wrap">
              <input type="range" min={0.2} max={0.95} step={0.05} value={s.glassOpacity} onChange={(e) => updateSettings({ glassOpacity: Number(e.target.value) })} />
              <span>{Math.round(s.glassOpacity * 100)}%</span>
            </div>
          </SettingRow>
          <SettingRow title="Card border glow" desc="A soft light in your accent colour around cards.">
            <div className="range-wrap">
              <input type="range" min={0} max={1} step={0.05} value={s.cardGlow ?? 0} onChange={(e) => updateSettings({ cardGlow: Number(e.target.value) })} />
              <span>{Math.round((s.cardGlow ?? 0) * 100)}%</span>
            </div>
          </SettingRow>
          <SettingRow title="Blur intensity">
            <div className="range-wrap">
              <input type="range" min={0} max={40} step={1} value={s.blurRadius} onChange={(e) => updateSettings({ blurRadius: Number(e.target.value) })} />
              <span>{s.blurRadius}px</span>
            </div>
          </SettingRow>
        </>
      )}
      <SettingRow title="Accent color" desc={s.theme === ADAPTIVE ? 'The Adaptive theme picks this from the artwork. Choosing a colour here switches to your own theme colours.' : undefined}>
        <div className="range-wrap hue">
          <input
            className="accent-pick"
            type="color"
            aria-label="Custom accent colour"
            value={hslHex(s.accentHue, s.accentSat / 100, 0.59)}
            onChange={(e) => {
              const c = hexHsl(e.target.value);
              updateSettings({ accentHue: c.h, accentSat: Math.round(Math.min(100, Math.max(0, c.s * 100))), ...(s.theme === ADAPTIVE ? { theme: 'lumina' } : {}) });
            }}
          />
          <input type="range" min={0} max={360} step={1} value={s.accentHue} onChange={(e) => updateSettings({ accentHue: Number(e.target.value), ...(s.theme === ADAPTIVE ? { theme: 'lumina' } : {}) })} />
          <span className="swatch" />
          <button className="btn sm glass" onClick={() => updateSettings({ accentHue: 277, accentSat: 70 })}>Reset</button>
        </div>
      </SettingRow>
      <SettingRow title="Accent intensity">
        <div className="range-wrap">
          <input type="range" min={0} max={100} step={1} value={s.accentSat} onChange={(e) => updateSettings({ accentSat: Number(e.target.value) })} />
          <span>{s.accentSat}%</span>
        </div>
      </SettingRow>
      {isDesktop() && (
        <SettingRow
          title="Window transparency"
          desc={
            window.lumina.platform === 'win32'
              ? 'Acrylic or Mica blurs your desktop behind the window (Windows 11). Restart Lumina to apply.'
              : window.lumina.platform === 'darwin'
                ? 'Lets the desktop show through with macOS vibrancy. Restart Lumina to apply.'
                : 'Needs a compositing window manager. Restart Lumina to apply.'
          }
        >
          <Segmented<'none' | 'acrylic' | 'mica'>
            size="sm"
            value={s.windowEffect}
            onChange={(v) => {
              updateSettings({ windowEffect: v });
              if (v !== window.lumina.windowEffect) toast('Restart Lumina to apply');
            }}
            options={
              window.lumina.platform === 'win32'
                ? [
                    { value: 'none', label: 'Off' },
                    { value: 'acrylic', label: 'Acrylic' },
                    { value: 'mica', label: 'Mica' },
                  ]
                : [
                    { value: 'none', label: 'Off' },
                    { value: 'acrylic', label: 'On' },
                  ]
            }
          />
        </SettingRow>
      )}
    </section>
  );
}

function AppUpdates() {
  const s = useAppState((st) => st.settings);
  const skipped = useAppState((st) => st.skippedAppVersion);
  const upd = useAppUpdate();
  const [feed, setFeed] = useState(s.updateFeed);
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    try {
      const u = await checkForAppUpdate(true);
      if (!u) toast(`You have the latest version (${APP_VERSION})`, 'success');
    } catch (e: any) {
      toast(`Couldn't check for updates: ${e.message}`, 'error');
    } finally {
      setChecking(false);
    }
  };
  const saveFeed = () => {
    const v = feed.trim();
    updateSettings({ updateFeed: githubRepo(v) ?? v });
    setFeed(githubRepo(v) ?? v);
    toast(v ? 'Update source saved' : 'Update source cleared');
  };
  const busy = upd.phase === 'downloading' || upd.phase === 'installing';
  return (
    <section className="glass card-section">
      <h2>App updates</h2>
      <SettingRow
        title={`Lumina ${APP_VERSION}`}
        desc={
          upd.update && upd.phase !== 'idle'
            ? `Version ${upd.update.version} is available.`
            : s.updateFeed
              ? `Updates come from ${s.updateFeed}.`
              : 'No update source set, so Lumina can’t look for new versions yet.'
        }
      >
        <div className="row-actions">
          {upd.update && upd.phase !== 'idle' && (
            <button className="btn primary" onClick={reopenUpdate}>
              {busy ? 'Show progress' : 'Update…'}
            </button>
          )}
          <button className="btn glass" disabled={checking || !s.updateFeed} onClick={check}>
            {checking ? 'Checking…' : 'Check for updates'}
          </button>
        </div>
      </SettingRow>
      <SettingRow title="Ask me when an update is available" desc="Checks when Lumina starts, every hour, and when you come back to it. Nothing is installed until you say yes.">
        <Toggle checked={s.appUpdateCheck} onChange={(v) => updateSettings({ appUpdateCheck: v })} />
      </SettingRow>
      {skipped && (
        <SettingRow title={`Skipped version ${skipped}`} desc="You won’t be reminded about this version.">
          <button className="btn glass" onClick={() => setState('skippedAppVersion', '')}>Remind me again</button>
        </SettingRow>
      )}
      <SettingRow title="Update source" desc="A GitHub repository (owner/repo) whose releases hold the installers, or a link to a latest.json file.">
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            saveFeed();
          }}
        >
          <input className="input glass update-feed" placeholder="owner/lumina" value={feed} onChange={(e) => setFeed(e.target.value)} />
          <button className="btn glass" disabled={feed.trim() === s.updateFeed}>Save</button>
        </form>
      </SettingRow>
    </section>
  );
}

function ReportProblem() {
  const installed = useAppState((s) => s.installed);
  const [count, setCount] = useState(diagnosticsCount);
  const report = () => {
    const st = getState();
    return diagnosticsReport({
      Version: APP_VERSION,
      Platform: `${window.lumina.platform} · ${navigator.userAgent}`,
      Screen: `${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio}x`,
      Online: navigator.onLine,
      'Logged in to AniList': !!st.auth,
      Extensions: Object.values(installed).map((e) => `${e.name} ${e.version}`),
      Repositories: st.repos?.length ?? 0,
      Settings: { audio: st.settings.audio, autoNext: st.settings.autoNext, autoSkipIntro: st.settings.autoSkipIntro, appUpdateCheck: st.settings.appUpdateCheck, autoUpdateExts: st.settings.autoUpdateExts, autoCheckUpdates: st.settings.autoCheckUpdates },
    });
  };
  const save = async () => {
    try {
      const where = await window.lumina.saveFile(`lumina-report-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.txt`, report());
      if (where) toast(`Report saved to ${where}. Send that file along with what happened.`, 'success');
    } catch (e: any) {
      toast(`Couldn't save the report: ${e.message}`, 'error');
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report());
      toast('Report copied: paste it into a message.', 'success');
    } catch {
      toast("Couldn't copy here. Use Save report instead.", 'error');
    }
  };
  return (
    <section className="glass card-section">
      <h2>Report a problem</h2>
      <p className="muted small">
        Something didn't work (a stream, sync, an update)? Lumina keeps a short log of recent errors on this device. Save or copy it and send
        it along with what you were doing. Nothing is sent by itself, and links and passwords are blanked out.
      </p>
      <div className="inline-form">
        <button className="btn primary" onClick={save}>Save report</button>
        <button className="btn glass" onClick={copy}>Copy report</button>
        <button className="btn ghost" onClick={() => (clearDiagnostics(), setCount(0), toast('Log cleared'))}>Clear log</button>
      </div>
      <p className="muted small">{count ? `${count} error${count === 1 ? '' : 's'} or warning${count === 1 ? '' : 's'} logged.` : 'Nothing has gone wrong lately.'}</p>
    </section>
  );
}

function Backup() {
  const [pw, setPw] = useState('');
  const [restorePw, setRestorePw] = useState('');
  const [pendingText, setPendingText] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const exportNow = async () => {
    try {
      const text = await createBackup(pw || undefined);
      const name = `lumina-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const where = await window.lumina.saveFile(name, text);
      if (where) toast(`Backup saved to ${where}`, 'success');
    } catch (e: any) {
      toast(`Backup failed: ${e.message}`, 'error');
    }
  };
  const doRestore = async (text: string, password?: string) => {
    try {
      const r = await restoreBackup(text, password);
      toast(`Backup restored (${r.extensions} extensions reinstalled)`, 'success');
      setPendingText(null);
      setRestorePw('');
    } catch (e: any) {
      toast(e.message, 'error');
    }
  };
  return (
    <section className="glass card-section">
      <h2>Backup and restore</h2>
      <p className="muted small">
        Saves your library, categories, history, reading and watch positions, repositories, installed extensions and their
        settings, AniList links and app settings. Your AniList login and PIN aren't included. Add a password to encrypt the file.
      </p>
      <div className="inline-form">
        <input className="input glass" type="password" placeholder="Password (optional)" value={pw} onChange={(e) => setPw(e.target.value)} />
        <button className="btn primary" onClick={exportNow}>Create backup</button>
        <button className="btn glass" onClick={() => fileRef.current?.click()}>Restore…</button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            const text = await f.text();
            if (backupIsEncrypted(text)) setPendingText(text);
            else if (confirm('Restore this backup? It replaces your library, history and settings on this device.')) void doRestore(text);
          }}
        />
      </div>
      {pendingText && (
        <Modal title="Encrypted backup" onClose={() => setPendingText(null)}>
          <form
            className="pin-form"
            onSubmit={(e) => {
              e.preventDefault();
              void doRestore(pendingText, restorePw);
            }}
          >
            <p className="muted">Enter the password this backup was made with. Restoring replaces your library, history and settings on this device.</p>
            <input className="input glass" type="password" autoFocus value={restorePw} onChange={(e) => setRestorePw(e.target.value)} />
            <div className="form-actions">
              <button type="button" className="btn glass" onClick={() => setPendingText(null)}>Cancel</button>
              <button className="btn primary">Restore</button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}

function SettingRow({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div>
        <div className="setting-title">{title}</div>
        {desc && <div className="muted small">{desc}</div>}
      </div>
      <div>{children}</div>
    </div>
  );
}

const SAMPLE_LINES = ['I told you, this is the last train out.', 'Then we run.', "Don't look back, no matter what you hear.", ''];

/** Subtitle look and motion, with a preview that plays sample lines. */
function SubtitleSettings() {
  const s = useAppState((st) => st.settings);
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % SAMPLE_LINES.length), 1700);
    return () => clearInterval(t);
  }, []);
  return (
    <section className="glass card-section">
      <h2>Subtitles</h2>
      <div className="sub-preview" aria-hidden>
        <SubLines text={SAMPLE_LINES[i]} preview />
      </div>
      <SettingRow title="Sync automatically" desc="Lines subtitles up with the voices when they come early or late. Works on this device, nothing is sent.">
        <Toggle checked={s.subAutoSync} onChange={(v) => updateSettings({ subAutoSync: v })} />
      </SettingRow>
      <SettingRow title="Size">
        <div className="range-wrap">
          <input type="range" min={0.6} max={2} step={0.1} value={s.subScale} onChange={(e) => updateSettings({ subScale: Number(e.target.value) })} />
          <span>{Math.round(s.subScale * 100)}%</span>
        </div>
      </SettingRow>
      <SettingRow title="Animation" desc="How each line comes in (eases out) and leaves (eases in).">
        <select className="input glass" value={s.subAnim ?? 'fade'} onChange={(e) => updateSettings({ subAnim: e.target.value as SubAnim })}>
          {SUB_ANIMS.map((a) => (
            <option key={a.value} value={a.value}>{a.label}</option>
          ))}
        </select>
      </SettingRow>
      {(s.subAnim ?? 'fade') !== 'none' && (
        <SettingRow title="Animation speed">
          <div className="range-wrap">
            <input type="range" min={80} max={600} step={20} value={s.subAnimMs ?? 220} onChange={(e) => updateSettings({ subAnimMs: Number(e.target.value) })} />
            <span>{((s.subAnimMs ?? 220) / 1000).toFixed(2)}s</span>
          </div>
        </SettingRow>
      )}
      <SettingRow title="Font">
        <select className="input glass" value={s.subFont ?? 'app'} onChange={(e) => updateSettings({ subFont: e.target.value as SubFont })}>
          {SUB_FONTS.map((f) => (
            <option key={f.value} value={f.value} style={{ fontFamily: f.family }}>{f.label}</option>
          ))}
        </select>
      </SettingRow>
      <SettingRow title="Weight">
        <Segmented
          size="sm"
          value={String(s.subWeight ?? 600)}
          options={[
            { value: '400', label: 'Regular' },
            { value: '600', label: 'Bold' },
            { value: '800', label: 'Heavy' },
          ]}
          onChange={(v) => updateSettings({ subWeight: Number(v) })}
        />
      </SettingRow>
      <SettingRow title="Style">
        <Segmented size="sm" value={s.subLook ?? 'box'} options={SUB_LOOKS} onChange={(v) => updateSettings({ subLook: v as SubLook })} />
      </SettingRow>
      {(s.subLook ?? 'box') === 'box' && (
        <SettingRow title="Box darkness">
          <div className="range-wrap">
            <input type="range" min={0} max={0.9} step={0.05} value={s.subBg ?? 0.42} onChange={(e) => updateSettings({ subBg: Number(e.target.value) })} />
            <span>{Math.round((s.subBg ?? 0.42) * 100)}%</span>
          </div>
        </SettingRow>
      )}
      <SettingRow title="Colour">
        <div className="sub-swatches">
          {SUB_COLORS.map((c) => (
            <button key={c} className={(s.subColor ?? '#ffffff') === c ? 'sub-swatch on' : 'sub-swatch'} style={{ background: c }} title={c} onClick={() => updateSettings({ subColor: c })} />
          ))}
        </div>
      </SettingRow>
      <SettingRow title="Reset subtitle style">
        <button
          className="btn sm glass"
          onClick={() => updateSettings({ subScale: 1, subAnim: 'fade', subAnimMs: 220, subFont: 'app', subWeight: 600, subLook: 'box', subBg: 0.42, subColor: '#ffffff' })}
        >
          Reset
        </button>
      </SettingRow>
    </section>
  );
}

function ThemePicker() {
  const s = useAppState((st) => st.settings);
  const cur = s.theme ?? 'lumina';
  const custom = { ...DEFAULT_CUSTOM, ...s.customTheme };
  const art = useArt();
  const [artColors, setArtColors] = useState<Palette | null>(null);
  useEffect(() => {
    if (art) void artPalette(art).then(setArtColors);
  }, [art]);
  const pick = (id: string) => {
    if (id === ADAPTIVE) return updateSettings({ theme: ADAPTIVE });
    if (id === 'custom') return updateSettings({ theme: 'custom', accentHue: hueOf(custom.c[0]) });
    const t = themeById(id);
    updateSettings({ theme: id, accentHue: t.hue, accentSat: t.sat });
  };
  const setColor = (i: number, v: string) => {
    const c = [...custom.c] as typeof custom.c;
    if (i < 4) c[i] = v;
    const next = { c, base: i === 4 ? v : custom.base };
    updateSettings({ theme: 'custom', customTheme: next, ...(i === 0 ? { accentHue: hueOf(v) } : {}) });
  };
  return (
    <>
      <div className="setting-row col">
        <div className="setting-title">Theme</div>
        <div className="muted small">Sets the accent colour and the background gradient together. Fine-tune the accent below.</div>
        <div className="theme-grid">
          <button
            className={cx('theme-swatch', cur === ADAPTIVE && 'on')}
            style={{ background: artColors ? themePreview(artColors.c, artColors.base) : 'conic-gradient(from 210deg at 50% 60%, #6a1b9a, #0e7490, #14532d, #a16207, #b91c1c, #6a1b9a)' }}
            onClick={() => pick(ADAPTIVE)}
            title="Colours from the cover of the title you're on, or the last one you watched"
          >
            Adaptive
          </button>
          {THEMES.map((t) => (
            <button key={t.id} className={cx('theme-swatch', cur === t.id && 'on')} style={{ background: themePreview(t.c, t.base) }} onClick={() => pick(t.id)}>
              <span className="dot" style={{ background: `hsl(${t.hue} ${t.sat}% 60%)` }} />
              {t.name}
            </button>
          ))}
          <button className={cx('theme-swatch', cur === 'custom' && 'on')} style={{ background: themePreview(custom.c, custom.base) }} onClick={() => pick('custom')}>
            Custom
          </button>
        </div>
        {cur === 'custom' && (
          <div className="custom-colors">
            {custom.c.map((c, i) => (
              <label key={i}>
                <input type="color" value={c} onChange={(e) => setColor(i, e.target.value)} />
                {['Glow 1', 'Glow 2', 'Glow 3', 'Glow 4'][i]}
              </label>
            ))}
            <label>
              <input type="color" value={custom.base} onChange={(e) => setColor(4, e.target.value)} />
              Base
            </label>
          </div>
        )}
      </div>
      <BackgroundPicker colors={cur === ADAPTIVE && artColors ? [...artColors.c, artColors.base] : cur === 'custom' ? [...custom.c, custom.base] : [...themeById(cur).c, themeById(cur).base]} />
      {(s.bgStyle ?? 'mesh') !== 'plain' && (s.bgStyle ?? 'mesh') !== 'still' && (
        <SettingRow title="Animate the background" desc="Turn off to save battery.">
          <Toggle checked={s.bgMotion !== false} onChange={(v) => updateSettings({ bgMotion: v })} />
        </SettingRow>
      )}
      <SettingRow title="Interface size" desc="Makes all text and controls larger or smaller.">
        <div className="range-wrap">
          <input type="range" min={0.85} max={1.2} step={0.05} value={s.uiScale ?? 1} onChange={(e) => updateSettings({ uiScale: Number(e.target.value) })} />
          <span>{Math.round((s.uiScale ?? 1) * 100)}%</span>
        </div>
      </SettingRow>
      <SettingRow title="Interface font">
        <div className="chip-row">
          {UI_FONTS.map((f) => (
            <button key={f.id} className={cx('btn sm glass', (s.uiFont ?? 'system') === f.id && 'on')} style={{ fontFamily: f.css }} onClick={() => updateSettings({ uiFont: f.id })}>
              {f.name}
            </button>
          ))}
        </div>
      </SettingRow>
    </>
  );
}

const styleArt = (id: string, c: string[]) =>
  ({
    flow: `radial-gradient(60% 80% at 10% 15%, ${c[0]}, transparent 70%), radial-gradient(60% 80% at 95% 35%, ${c[1]}, transparent 70%), radial-gradient(70% 70% at 50% 110%, ${c[2]}, transparent 70%), ${c[4]}`,
    borealis: `linear-gradient(172deg, transparent 12%, ${c[0]} 34%, transparent 52%), linear-gradient(186deg, transparent 22%, ${c[1]} 46%, transparent 66%), linear-gradient(0deg, ${c[3]}, ${c[4]})`,
    frost: `linear-gradient(140deg, rgba(255,255,255,0.22), rgba(255,255,255,0.05) 55%), radial-gradient(80% 90% at 0% 0%, ${c[0]}, transparent 75%), radial-gradient(80% 90% at 100% 80%, ${c[1]}, transparent 75%), ${c[3]}`,
    mesh: themePreview(c, c[4]),
    aurora: `linear-gradient(165deg, ${c[0]} 8%, transparent 40%), linear-gradient(195deg, ${c[1]} 14%, transparent 55%), ${c[4]}`,
    waves: `repeating-linear-gradient(115deg, transparent 0 14px, ${c[0]} 26px, transparent 40px), linear-gradient(0deg, ${c[2]}, ${c[4]})`,
    still: `radial-gradient(90% 90% at 20% 10%, ${c[0]}, transparent 75%), ${c[4]}`,
    plain: c[4],
  })[id] ?? c[4];

/** Background style, and your own picture or video. Every change shows behind this page as you make it. */
function BackgroundPicker({ colors }: { colors: string[] }) {
  const s = useAppState((st) => st.settings);
  const cur = s.bgStyle ?? 'mesh';
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [own, setOwn] = useState<{ url: string; video: boolean } | null>(null);
  useEffect(() => {
    let alive = true;
    void ownMedia().then((m) => alive && setOwn(m));
    return () => {
      alive = false;
    };
  }, [s.bgMedia?.at]);
  const load = async (f?: File) => {
    if (!f) return;
    setBusy(true);
    try {
      await setOwnMedia(f);
      toast('Background set', 'success');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="setting-row col">
        <div className="setting-title">Background</div>
        <div className="muted small">Changes show right away behind this page.</div>
        <div className="bg-grid">
          {BG_STYLES.map((b) => (
            <button
              key={b.id}
              className={cx('bg-swatch', cur === b.id && 'on')}
              style={b.id === 'media' ? (own && !own.video ? { backgroundImage: `linear-gradient(0deg, rgba(0,0,0,0.55), transparent), url(${own.url})` } : { background: 'rgba(255,255,255,0.06)' }) : { background: styleArt(b.id, colors) }}
              onClick={() => (b.id === 'media' && !own ? file.current?.click() : updateSettings({ bgStyle: b.id }))}
            >
              {b.name}
              <small>{b.id === 'media' && s.bgMedia && own ? (own.video ? 'Video' : 'Picture') : b.note}</small>
            </button>
          ))}
        </div>
        <input
          ref={file}
          type="file"
          hidden
          accept={BG_FILE_TYPES}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            void load(f);
          }}
        />
        {(cur === 'media' || own) && (
          <div className="bg-own">
            <button className="btn sm glass" disabled={busy} onClick={() => file.current?.click()}>
              {busy ? 'Opening…' : own ? 'Choose another file…' : 'Choose a picture or video…'}
            </button>
            {own && (
              <button className="btn sm ghost" onClick={() => void clearOwnMedia()}>
                Remove
              </button>
            )}
            <span className="muted small">{own && s.bgMedia ? s.bgMedia.name : 'PNG, JPG, WebP, GIF, MP4 or WebM.'} Stays on this device.</span>
          </div>
        )}
      </div>
      {cur === 'media' && own && !s.oled && (
        <>
          <SettingRow title="Background blur">
            <div className="range-wrap">
              <input type="range" min={0} max={40} step={1} value={s.bgBlur ?? 0} onChange={(e) => updateSettings({ bgBlur: Number(e.target.value) })} />
              <span>{s.bgBlur ?? 0}px</span>
            </div>
          </SettingRow>
          <SettingRow title="Dim automatically" desc="Darkens a bright picture or video, more at the edges, so text stays easy to read.">
            <Toggle checked={s.bgAutoDim ?? true} onChange={(v) => updateSettings({ bgAutoDim: v })} />
          </SettingRow>
          {!(s.bgAutoDim ?? true) && (
            <SettingRow title="Dimming">
              <div className="range-wrap">
                <input type="range" min={0} max={0.9} step={0.05} value={s.bgDim ?? 0.45} onChange={(e) => updateSettings({ bgDim: Number(e.target.value) })} />
                <span>{Math.round((s.bgDim ?? 0.45) * 100)}%</span>
              </div>
            </SettingRow>
          )}
        </>
      )}
    </>
  );
}
