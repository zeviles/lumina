// Settings section: your devices. Each one has its own pairing code; entering any device's code on a new one
// links the new device with all of them.
import { useEffect, useState } from 'react';
import {
  clearPairStatus,
  formatCode,
  leaveGroup,
  newPairingCode,
  pairWith,
  removeDevice,
  renameThisDevice,
  setDeviceSyncOn,
  syncDevicesNow,
  useDevices,
} from '../lib/devices';
import { toast } from '../lib/toast';
import { Spinner, Toggle } from './ui';

const LABELS = ['PC', 'Laptop', 'Tablet', 'Phone', 'iPad', 'TV'];

const ago = (t?: number) => {
  if (!t) return 'not yet';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};

export function DeviceSync() {
  const d = useDevices();
  const [code, setCode] = useState('');
  const [name, setName] = useState(d.name);
  useEffect(() => setName(d.name), [d.name]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatCode(d.code));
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
        Link your PC, laptop, tablet and phone once and they keep your library, history and where you are in every
        episode and chapter the same, every 30 seconds while they're open. Add a new device by typing any linked device's
        code on it: it joins all of them. End-to-end encrypted; no account, nothing stored online.
      </p>

      {d.on && (
        <>
          <div className="device-me">
            <div className="device-me-col">
              <b>This device</b>
              <form
                className="inline-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  renameThisDevice(name);
                  toast(`This device is now called ${name.trim()}`, 'success');
                }}
              >
                <input className="input glass" value={name} maxLength={30} onChange={(e) => setName(e.target.value)} aria-label="This device's name" />
                {name.trim() !== d.name && name.trim() && <button className="btn sm glass">Save</button>}
              </form>
              <div className="chip-row">
                {LABELS.map((l) => (
                  <button key={l} className={d.name === l ? 'label-chip on' : 'label-chip'} onClick={() => renameThisDevice(l)}>
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="device-me-col">
              <b>Its pairing code</b>
              <div className="device-code">
                <code className="pair-code big">{formatCode(d.code)}</code>
                <div className="row-actions">
                  <button className="btn sm glass" onClick={copy}>Copy</button>
                  <button className="btn sm ghost" onClick={newPairingCode} title="The old code stops working. Devices already linked stay linked.">
                    New code
                  </button>
                </div>
              </div>
              <span className="muted small">Type this on a new device to link it.</span>
            </div>
          </div>

          <div className="device-add">
            <b>Add a device</b>
            <span className="muted small">On the new device, type the code of any device you've already linked (or the other way round).</span>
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
                maxLength={16}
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
                <button className="btn sm ghost" onClick={() => void syncDevicesNow().then(() => toast('Syncing with your devices…', 'success'))}>
                  Sync now
                </button>
              )}
            </div>
            {!d.peers.length && <p className="muted small">None yet.</p>}
            {d.peers.map((p) => (
              <div key={p.id} className="device-row">
                <span className={p.online ? 'live-dot on' : 'live-dot'} />
                <div className="device-row-body">
                  <b>{p.name}</b>
                  <span className="muted small">
                    {p.online ? 'Online' : `Last seen ${ago(p.seen)}`} · synced {ago(p.synced)}
                  </span>
                </div>
                <button className="btn sm ghost" onClick={() => removeDevice(p.id)} title="Stop syncing with this device">
                  Remove
                </button>
              </div>
            ))}
            {!d.connected && <p className="small muted">Connecting to the sync relay…</p>}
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
