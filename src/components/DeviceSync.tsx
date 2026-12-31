// Settings section: your devices. Each one has its own pairing code; entering any device's code on a new one
// links the new device with all of them.
import { useEffect, useState } from 'react';
import {
  answerLoginAsk,
  cancelInvite,
  clearPairStatus,
  createInvite,
  formatCode,
  leaveGroup,
  newPairingCode,
  pairWith,
  pairingOpen,
  removeDevice,
  renameThisDevice,
  setDeviceSyncOn,
  syncDevicesNow,
  useDevices,
} from '../lib/devices';
import { toast } from '../lib/toast';
import { updateSettings, useAppState } from '../state';
import { Spinner, Toggle } from './ui';

const LABELS = ['PC', 'Laptop', 'Tablet', 'Phone', 'iPad', 'TV', 'Work PC', 'Steam Deck'];

/** A small picture for a device, guessed from its name. */
function deviceIcon(name: string) {
  const n = name.toLowerCase();
  if (/phone|pixel|galaxy|android|mobile/.test(n)) return '📱';
  if (/ipad|tablet|tab\b|kindle/.test(n)) return '📲';
  if (/laptop|macbook|notebook/.test(n)) return '💻';
  if (/tv|shield|fire ?stick|chromecast/.test(n)) return '📺';
  if (/deck|switch|console|xbox|ps\d/.test(n)) return '🎮';
  return '🖥️';
}

/** Your own nicknames for linked devices (kept on this device only). */
const NICK_KEY = 'lumina.deviceNicks.v1';
function useNicknames() {
  const [nicks, setNicks] = useState<Record<string, string>>(() => {
    try {
      return JSON.parse(localStorage.getItem(NICK_KEY) || '{}');
    } catch {
      return {};
    }
  });
  const set = (id: string, v: string) => {
    const next = { ...nicks };
    if (v.trim()) next[id] = v.trim().slice(0, 30);
    else delete next[id];
    localStorage.setItem(NICK_KEY, JSON.stringify(next));
    setNicks(next);
  };
  return [nicks, set] as const;
}

const ago = (t?: number) => {
  if (!t) return 'not yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};

/** Your own relay (see relay-worker/README.md): used first, the public ones stay as backup. */
function OwnRelay() {
  const saved = useAppState((s) => s.settings.ownRelay ?? '');
  const [v, setV] = useState(saved);
  const [open, setOpen] = useState(!!saved);
  if (!open)
    return (
      <button className="btn sm ghost" onClick={() => setOpen(true)}>
        Use your own relay…
      </button>
    );
  const ok = !v.trim() || /^wss:\/\/[^\s/]+/.test(v.trim());
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ok) return;
        updateSettings({ ownRelay: v.trim() });
        toast(v.trim() ? 'Own relay saved. It is used from the next start of Lumina.' : 'Own relay removed.', 'success');
      }}
    >
      <input className="input glass sm" placeholder="wss://lumina-relay.your-name.workers.dev" value={v} onChange={(e) => setV(e.target.value)} />
      <button className="btn sm glass" disabled={!ok || v.trim() === saved}>
        Save
      </button>
      {!ok && <span className="small muted">The address starts with wss://</span>}
    </form>
  );
}

/** Android: battery saving stops background sync on many phones. One tap takes Lumina out of it. */
function BackgroundSync() {
  const [free, setFree] = useState<boolean | null>(null);
  useEffect(() => {
    const look = () => void window.lumina.syncPower?.(false).then(setFree, () => {});
    look();
    // Back from Android's question.
    const onVis = () => document.visibilityState === 'visible' && look();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', look);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', look);
    };
  }, []);
  if (free !== false)
    return <p className="small muted">Closed or with the screen off, this device still syncs by itself, with very little battery: about every 15 minutes while things change, less often when nothing does or the battery is low.</p>;
  return (
    <div className="device-tray">
      <span>
        <b>Let Lumina sync with the screen off</b>
        <span className="muted small">Battery saving can hold back sync on this phone. Allow Lumina to run in the background; it only wakes up briefly.</span>
      </span>
      <button className="btn sm glass" onClick={() => void window.lumina.syncPower?.(true).then(setFree, (e) => toast(String(e?.message ?? e), 'error'))}>
        Allow
      </button>
    </div>
  );
}

export function DeviceSync() {
  const d = useDevices();
  // Its code works while this is open (and a while after): without linked devices nothing else needs the connection.
  useEffect(() => pairingOpen(), []);
  const tray = useAppState((s) => s.settings.closeToTray);
  const withPc = useAppState((s) => s.settings.startWithPc);
  const auth = useAppState((s) => s.auth);
  const [code, setCode] = useState('');
  const [name, setName] = useState(d.name);
  useEffect(() => setName(d.name), [d.name]);
  const [nicks, setNick] = useNicknames();
  const [editing, setEditing] = useState('');
  const saveName = (v = name) => {
    const n = v.trim();
    if (!n || n === d.name) return;
    renameThisDevice(n);
    toast(`This device is now called “${n.slice(0, 30)}”`, 'success');
  };
  const [inviting, setInviting] = useState(false);
  const invite = async () => {
    setInviting(true);
    try {
      await createInvite();
    } catch (e: any) {
      toast(e.message, 'error');
    }
    setInviting(false);
  };
  const copy = async (c = d.code) => {
    try {
      await navigator.clipboard.writeText(formatCode(c));
      toast('Code copied', 'success');
    } catch {
      toast('Select the code and copy it', 'error');
    }
  };
  const busy = d.pairing === 'working';
  const onlineCount = d.peers.filter((p) => p.online).length;

  return (
    <section className="glass card-section devices">
      <div className="devices-head">
        <h2>Your devices</h2>
        <Toggle checked={d.on} onChange={setDeviceSyncOn} />
      </div>
      <p className="muted small">
        One code links your PC, tablet and phone: the same library, history and place in every episode and chapter. No
        account, and encrypted so only your devices can read it.
      </p>

      {d.on && (
        <>
          <div className="device-me">
            <div className="device-me-col">
              <b>This device's name</b>
              <span className="muted small">Type any name you like, e.g. “Bedroom TV” or “Sam's phone”. Other devices see it.</span>
              <form
                className="inline-form device-name"
                onSubmit={(e) => {
                  e.preventDefault();
                  saveName();
                  (document.activeElement as HTMLElement | null)?.blur();
                }}
              >
                <span className="device-icon" aria-hidden>{deviceIcon(name || d.name)}</span>
                <input
                  className="input glass"
                  value={name}
                  maxLength={30}
                  placeholder="Name this device"
                  onChange={(e) => setName(e.target.value)}
                  onBlur={() => saveName()}
                  aria-label="This device's name"
                  enterKeyHint="done"
                />
                {name.trim() !== d.name && name.trim() && <button className="btn sm primary">Save</button>}
              </form>
              <div className="chip-row">
                <span className="muted small">Quick picks:</span>
                {LABELS.map((l) => (
                  <button
                    key={l}
                    type="button"
                    className={d.name === l ? 'label-chip on' : 'label-chip'}
                    onClick={() => {
                      setName(l);
                      saveName(l);
                    }}
                  >
                    {deviceIcon(l)} {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="device-me-col">
              <b>Its pairing code</b>
              <div className="device-code">
                <code className="pair-code big">{formatCode(d.code)}</code>
                <div className="row-actions">
                  <button className="btn sm glass" onClick={() => void copy()}>Copy</button>
                  <button className="btn sm ghost" onClick={() => confirm('Change the pairing code? The old one stops working. Devices already linked stay linked.') && newPairingCode()} title="The old code stops working. Devices already linked stay linked.">
                    New code
                  </button>
                </div>
              </div>
              <span className="muted small">Type this on a new device to link it, while this page is open here.</span>
              {d.invite ? (
                <div className="device-invite">
                  <span className="muted small">
                    Invite for today, works even when this device is off (until {new Date(d.invite.exp).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}):
                  </span>
                  <code className="pair-code">{formatCode(d.invite.token)}</code>
                  <div className="row-actions">
                    <button className="btn sm glass" onClick={() => void copy(d.invite!.token)}>Copy invite</button>
                    <button className="btn sm ghost" onClick={() => void cancelInvite()}>Cancel invite</button>
                  </div>
                </div>
              ) : (
                <button className="btn sm ghost" disabled={inviting} onClick={() => void invite()}>
                  {inviting ? <Spinner size={14} /> : null} Can't have both open? Make an invite…
                </button>
              )}
            </div>
          </div>

          <div className="device-add">
            <b>Add a device</b>
            <span className="muted small">Type the code (or invite) shown on any of your other devices. One side is enough.</span>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim()) void pairWith(code);
              }}
            >
              <input
                className="input glass pair-input"
                placeholder="XXXXX-XXXXX"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  if (d.pairing === 'error' || d.pairing === 'done') clearPairStatus();
                }}
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                maxLength={30}
              />
              <button className="btn primary" disabled={!code.trim() || busy}>
                {busy ? <Spinner size={14} /> : null} Link
              </button>
            </form>
            {d.pairing && <p className={d.pairing === 'error' ? 'small err-text' : d.pairing === 'done' ? 'small ok-text' : 'small muted'}>{d.pairMsg}</p>}
          </div>

          <div className="device-list">
            <div className="device-list-head">
              <b>
                Linked devices{d.peers.length ? ` · ${onlineCount} of ${d.peers.length} online` : ''}
              </b>
              {d.peers.length > 0 && (
                <button className="btn sm ghost" onClick={() =>
                    void syncDevicesNow().then((ok) =>
                      ok ? toast('Syncing with your devices…', 'success') : toast('Couldn’t reach the sync relay. Check this device is online.', 'error'),
                    )
                  }>
                  Sync now
                </button>
              )}
            </div>
            {!d.peers.length && <p className="muted small">None yet.</p>}
            {auth &&
              d.loginAsks.map((a) => (
                <div key={a.id} className="device-row">
                  <span className="device-icon" aria-hidden>{deviceIcon(nicks[a.id] || a.name)}</span>
                  <div className="device-row-body">
                    <b>Log {nicks[a.id] || a.name} in to AniList too?</b>
                    <span className="muted small">It will use your account, {auth.user.name}. The login is sent straight to it, encrypted for that device only.</span>
                  </div>
                  <button className="btn sm primary" onClick={() => answerLoginAsk(a.id, true)}>Share login</button>
                  <button className="btn sm ghost" onClick={() => answerLoginAsk(a.id, false)}>Not now</button>
                </div>
              ))}
            {d.peers.length > 0 && (
              <p className="muted small">
                {auth
                  ? `AniList: linked devices that aren't logged in can use this login (${auth.user.name}) after you say yes once.`
                  : 'AniList: not logged in here. A linked device that is logged in offers to share its login when both are open.'}
              </p>
            )}
            {d.peers.length > 0 && d.kept > 0 && <p className="muted small">This device's latest copy was left for the others {ago(d.kept)}.</p>}
            {d.peers.map((p) => (
              <div key={p.id} className="device-row">
                <span className="device-icon" aria-hidden>{deviceIcon(nicks[p.id] || p.name)}</span>
                <div className="device-row-body">
                  {editing === p.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const v = (new FormData(e.currentTarget).get('nick') as string) ?? '';
                        setNick(p.id, v === p.name ? '' : v);
                        setEditing('');
                      }}
                    >
                      <input name="nick" className="input glass sm" defaultValue={nicks[p.id] || p.name} autoFocus maxLength={30} onBlur={(e) => e.currentTarget.form?.requestSubmit()} />
                    </form>
                  ) : (
                    <b className="device-name-text" onClick={() => setEditing(p.id)} title="Rename">
                      {nicks[p.id] || p.name}
                      {nicks[p.id] && nicks[p.id] !== p.name && <span className="muted small"> ({p.name})</span>}
                    </b>
                  )}
                  <span className="muted small">
                    <span className={p.online ? 'live-dot on' : 'live-dot'} /> {p.online ? 'Online' : `Last seen ${ago(p.seen)}`} · synced {ago(p.synced)}
                  </span>
                </div>
                <button className="btn sm ghost" onClick={() => setEditing(editing === p.id ? '' : p.id)} title="Give this device your own name">
                  Rename
                </button>
                <button className="btn sm ghost" onClick={() => removeDevice(p.id)} title="Stop syncing with this device">
                  Remove
                </button>
              </div>
            ))}
            {!d.connected ? (
              <p className="small muted">Connecting to the sync relay…</p>
            ) : (
              <p className="small muted">Sync relay: {d.links} of {d.linksOf} links up.</p>
            )}
            {window.lumina.onClosing && (
              <label className="device-tray">
                <span>
                  <b>Keep syncing after closing the window</b>
                  <span className="muted small">Lumina stays in the tray by the clock. Minimised, it always keeps syncing.</span>
                </span>
                <Toggle checked={!!tray} onChange={(v) => updateSettings({ closeToTray: v })} />
              </label>
            )}
            {window.lumina.platform === 'win32' && (
              <label className="device-tray">
                <span>
                  <b>Start with Windows</b>
                  <span className="muted small">Lumina starts quietly in the tray when you sign in, so this PC is up to date before you open it.</span>
                </span>
                <Toggle checked={!!withPc} onChange={(v) => updateSettings({ startWithPc: v })} />
              </label>
            )}
            {window.lumina.syncJob && <BackgroundSync />}
            <OwnRelay />
            {d.problem && <p className="small" style={{ color: 'var(--warn, #ffcf7a)' }}>{d.problem}</p>}
            {d.peers.length > 0 && (
              <button className="btn sm ghost danger-text" onClick={() => leaveGroup()}>
                Unlink this device from all of them
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
