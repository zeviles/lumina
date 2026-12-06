import { useState } from 'react';
import { clearAniCache, fetchViewer } from '../lib/anilist';
import { toast } from '../lib/toast';
import { setState, updateSettings, useAppState, type TitleLang } from '../state';
import { AudioToggle, Segmented, Toggle } from '../components/ui';
import { IExternal } from '../components/icons';

export function Settings() {
  const s = useAppState((st) => st.settings);
  const auth = useAppState((st) => st.auth);
  const [clientId, setClientId] = useState(s.anilistClientId);
  const [busy, setBusy] = useState(false);

  const login = async () => {
    const id = clientId.trim();
    if (!/^\d+$/.test(id)) {
      toast('Enter your AniList Client ID (a number) first.', 'error');
      return;
    }
    updateSettings({ anilistClientId: id });
    setBusy(true);
    try {
      const token = await window.lumina.anilistLogin(id);
      const user = await fetchViewer(token);
      setState('auth', { token, user });
      clearAniCache();
      toast(`Logged in as ${user.name}`, 'success');
    } catch (e: any) {
      toast(e.message ?? 'Login failed', 'error');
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
    <div className="page settings">
      <h1>Settings</h1>

      <section className="glass card-section">
        <h2>AniList account</h2>
        {auth ? (
          <div className="account">
            {auth.user.avatar && <img src={auth.user.avatar} alt="" />}
            <div>
              <div className="account-name">{auth.user.name}</div>
              <div className="muted">Progress, lists and scores sync with AniList.</div>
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
                Name it anything (e.g. “Lumina”) and set the Redirect URL to <code>https://anilist.co/api/v2/oauth/pin</code>
              </li>
              <li>Paste the <b>Client ID</b> below and log in. You only do this once.</li>
            </ol>
            <div className="inline-form">
              <input className="input glass" placeholder="Client ID, e.g. 12345" value={clientId} onChange={(e) => setClientId(e.target.value)} />
              <button className="btn primary" disabled={busy} onClick={login}>
                {busy ? 'Waiting for AniList…' : 'Log in with AniList'}
              </button>
            </div>
          </>
        )}
        <SettingRow title="Auto-sync progress" desc="Update your AniList progress when you finish an episode.">
          <Toggle checked={s.autoSync} onChange={(v) => updateSettings({ autoSync: v })} />
        </SettingRow>
        <SettingRow title="Counts as watched at" desc="How much of an episode you need to watch before it syncs.">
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

      <section className="glass card-section">
        <h2>Content</h2>
        <SettingRow
          title="Show 18+ content"
          desc="Shows adult titles from AniList and 18+ extensions. When off, they are hidden everywhere in the app."
        >
          <Toggle checked={s.showAdult} onChange={(v) => updateSettings({ showAdult: v })} />
        </SettingRow>
        <SettingRow title="Trailer previews on hover" desc="Plays a muted trailer in the hover card after a moment.">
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

      <section className="glass card-section">
        <h2>Playback</h2>
        <SettingRow title="Audio" desc="Default to subtitles or dub. You can also switch from the top bar or inside the player.">
          <AudioToggle size="sm" />
        </SettingRow>
        <SettingRow title="Auto-play next episode">
          <Toggle checked={s.autoNext} onChange={(v) => updateSettings({ autoNext: v })} />
        </SettingRow>
      </section>

      <section className="glass card-section">
        <h2>Downloads</h2>
        <SettingRow title="Download folder" desc="Downloaded episodes are stored in the app's data folder.">
          {window.lumina.canOpenFolder ? (
            <button className="btn glass" onClick={() => window.lumina.dl.openFolder()}>Open folder</button>
          ) : (
            <span className="muted small">Inside the app's storage</span>
          )}
        </SettingRow>
      </section>

      <p className="muted small center">Lumina 0.1.0 · Data from AniList. Lumina hosts no content; sources come from the repositories you add.</p>
    </div>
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
