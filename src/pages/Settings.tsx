import { useRef, useState } from 'react';
import { clearAniCache, fetchViewer, flushPendingSync } from '../lib/anilist';
import { backupIsEncrypted, createBackup, restoreBackup } from '../lib/library';
import { requirePin, setPin, setShowAdult } from '../lib/pin';
import { toast } from '../lib/toast';
import { APP_VERSION, checkForAppUpdate, githubRepo, reopenUpdate, useAppUpdate } from '../lib/appUpdate';
import { setState, updateSettings, useAppState, type ReaderMode, type TitleLang } from '../state';
import { AudioToggle, Modal, Segmented, Toggle } from '../components/ui';
import { IExternal, IX } from '../components/icons';

const TAG_SUGGESTIONS = ['Ecchi', 'Gore', 'Nudity', 'Horror', 'Boys\' Love', 'Yuri', 'Body Horror', 'Suicide'];
const isDesktop = () => ['win32', 'darwin', 'linux'].includes(window.lumina.platform);

export function Settings() {
  const s = useAppState((st) => st.settings);
  const pending = useAppState((st) => st.pendingSync);
  return (
    <div className="page settings">
      <h1>Settings</h1>
      <Account />

      <section className="glass card-section">
        <h2>Content</h2>
        <SettingRow
          title="Show 18+ content"
          desc={`Shows adult titles from AniList and 18+ extensions. When off, they are hidden everywhere in the app.${s.pinHash ? ' Turning it on needs your PIN.' : ''}`}
        >
          <Toggle checked={s.showAdult} onChange={(v) => void setShowAdult(v)} />
        </SettingRow>
        <SettingRow title="Blur 18+ covers" desc="When 18+ is shown, adult covers stay blurred until you hover or open them.">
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
        <SettingRow title="Skip intros and outros automatically" desc="Uses AniSkip timestamps when they exist for the episode. Otherwise a Skip button appears.">
          <Toggle checked={s.autoSkipIntro} onChange={(v) => updateSettings({ autoSkipIntro: v })} />
        </SettingRow>
        <SettingRow title="Thumbnail preview on the seek bar">
          <Toggle checked={s.scrubPreview} onChange={(v) => updateSettings({ scrubPreview: v })} />
        </SettingRow>
        <SettingRow title="Subtitle size">
          <div className="range-wrap">
            <input type="range" min={0.6} max={2} step={0.1} value={s.subScale} onChange={(e) => updateSettings({ subScale: Number(e.target.value) })} />
            <span>{Math.round(s.subScale * 100)}%</span>
          </div>
        </SettingRow>
      </section>

      <section className="glass card-section">
        <h2>Reader</h2>
        <SettingRow title="Default layout" desc="Change it any time from the reader's settings button.">
          <Segmented<ReaderMode>
            size="sm"
            value={s.readerMode}
            onChange={(v) => updateSettings({ readerMode: v })}
            options={[
              { value: 'webtoon', label: 'Webtoon' },
              { value: 'ltr', label: 'L → R' },
              { value: 'rtl', label: 'R → L' },
              { value: 'double', label: 'Two pages' },
            ]}
          />
        </SettingRow>
        <SettingRow title="Update AniList when a chapter is finished" desc="Counts a chapter as read when you reach its last page.">
          <Toggle checked={s.readerSync} onChange={(v) => updateSettings({ readerSync: v })} />
        </SettingRow>
      </section>

      <section className="glass card-section">
        <h2>Library</h2>
        <SettingRow title="Check for new episodes and chapters" desc="Checks your library's sources when the app starts and every 6 hours while it's open.">
          <Toggle
            checked={s.autoCheckUpdates}
            onChange={(v) => {
              updateSettings({ autoCheckUpdates: v });
              if (v && 'Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
            }}
          />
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

      <Backup />

      <AppUpdates />

      <p className="muted small center">Lumina {APP_VERSION} · Data from AniList. Lumina hosts no content; sources come from the repositories you add.</p>
    </div>
  );
}

function Account() {
  const s = useAppState((st) => st.settings);
  const auth = useAppState((st) => st.auth);
  const [clientId, setClientId] = useState(s.anilistClientId);
  const [busy, setBusy] = useState(false);

  const login = async (mode: 'browser' | 'window') => {
    const id = clientId.trim();
    if (!/^\d+$/.test(id)) {
      toast('Enter your AniList Client ID (a number) first.', 'error');
      return;
    }
    updateSettings({ anilistClientId: id });
    setBusy(true);
    try {
      const token = await window.lumina.anilistLogin(id, mode);
      const user = await fetchViewer(token);
      setState('auth', { token, user });
      clearAniCache();
      toast(`Logged in as ${user.name}`, 'success');
      void flushPendingSync();
    } catch (e: any) {
      toast(String(e.message ?? 'Login failed').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error');
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    await window.lumina.anilistLogout();
    setState('auth', null);
    clearAniCache();
    toast('Logged out');
  };

  return (
    <section className="glass card-section">
      <h2>AniList account</h2>
      {auth ? (
        <div className="account">
          {auth.user.avatar && <img src={auth.user.avatar} alt="" />}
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
        <>
          <ol className="steps">
            <li>
              Open{' '}
              <a href="#" onClick={(e) => (e.preventDefault(), window.lumina.openExternal('https://anilist.co/settings/developer'))}>
                anilist.co/settings/developer
              </a>{' '}
              and click <b>Create New Client</b>.
            </li>
            <li>
              Name it anything (e.g. “Lumina”) and set the Redirect URL to <code>{window.lumina.anilistRedirect}</code>
            </li>
            <li>
              Paste the <b>Client ID</b> below and log in. Your browser opens AniList; after you approve, come back here. You only
              do this once, and the same Client ID works on your PC and phone.
            </li>
          </ol>
          <div className="inline-form">
            <input className="input glass" placeholder="Client ID, e.g. 12345" value={clientId} onChange={(e) => setClientId(e.target.value)} />
            <button className="btn primary" disabled={busy} onClick={() => login('browser')}>
              {busy ? 'Waiting for AniList…' : 'Log in with AniList'}
            </button>
          </div>
          <p className="muted small">
            Already made a client with the redirect URL <code>https://anilist.co/api/v2/oauth/pin</code>?{' '}
            <a href="#" onClick={(e) => (e.preventDefault(), void login('window'))}>
              Log in with the in-app window instead
            </a>
            .
          </p>
        </>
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
    </section>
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
      <SettingRow title="Pure black (OLED) mode" desc="Turns off transparency and blur for true black backgrounds and longer battery life.">
        <Toggle checked={s.oled} onChange={(v) => updateSettings({ oled: v })} />
      </SettingRow>
      {!s.oled && (
        <>
          <SettingRow title="Glass opacity">
            <div className="range-wrap">
              <input type="range" min={0.2} max={0.95} step={0.05} value={s.glassOpacity} onChange={(e) => updateSettings({ glassOpacity: Number(e.target.value) })} />
              <span>{Math.round(s.glassOpacity * 100)}%</span>
            </div>
          </SettingRow>
          <SettingRow title="Blur strength">
            <div className="range-wrap">
              <input type="range" min={0} max={40} step={1} value={s.blurRadius} onChange={(e) => updateSettings({ blurRadius: Number(e.target.value) })} />
              <span>{s.blurRadius}px</span>
            </div>
          </SettingRow>
        </>
      )}
      <SettingRow title="Accent color">
        <div className="range-wrap hue">
          <input type="range" min={0} max={360} step={1} value={s.accentHue} onChange={(e) => updateSettings({ accentHue: Number(e.target.value) })} />
          <span className="swatch" />
          <button className="btn sm glass" onClick={() => updateSettings({ accentHue: 277, accentSat: 70 })}>Reset</button>
        </div>
      </SettingRow>
      <SettingRow title="Accent intensity">
        <div className="range-wrap">
          <input type="range" min={30} max={100} step={1} value={s.accentSat} onChange={(e) => updateSettings({ accentSat: Number(e.target.value) })} />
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
      <SettingRow title="Ask me when an update is available" desc="Checks when Lumina starts and every 6 hours. Nothing is installed until you say yes.">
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
