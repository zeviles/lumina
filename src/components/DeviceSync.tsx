// Settings section: sync this device with another one directly (no cloud, nothing to host).
import { useState } from 'react';
import { cancelDeviceSync, hostDeviceSync, joinDeviceSync, useDeviceSync } from '../lib/deviceSync';
import { toast } from '../lib/toast';
import { unlinkDevices, useLiveSync } from '../lib/liveSync';
import { Spinner, Toggle } from './ui';

export function DeviceSync() {
  const st = useDeviceSync();
  const live = useLiveSync();
  const [code, setCode] = useState('');
  const [withSettings, setWithSettings] = useState(true);
  const busy = st.phase === 'waiting' || st.phase === 'connecting' || st.phase === 'syncing';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(st.code);
      toast('Code copied', 'success');
    } catch {
      toast('Select the code and copy it', 'error');
    }
  };
  return (
    <section className="glass card-section">
      <h2>Sync with another device</h2>
      <p className="muted small">
        Your phone, tablet and computer can swap your library, history, where you are in every episode and chapter,
        categories, repositories, extensions and their settings, straight from one to the other. No cloud and no server
        to set up: the devices connect directly, end-to-end encrypted with a key that's only in the code. Downloaded files
        stay on each device. Keep Lumina open on both until it finishes.
      </p>
      <p className="muted small">
        Paired devices stay linked: whenever two of them are open, they keep your progress in episodes and chapters in
        step by themselves, every 30 seconds, still straight from one to the other.
      </p>
      {live.linked > 0 && (
        <div className="live-sync row-center small">
          <span className={live.online.length ? 'live-dot on' : 'live-dot'} />
          <span>
            Live sync with {live.linked} device{live.linked > 1 ? 's' : ''}
            {live.online.length ? `: ${live.online.join(', ')} connected now` : ': none open right now'}
            {live.last ? ` · last update ${new Date(live.last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
          </span>
          <button
            className="btn sm ghost"
            onClick={() => {
              unlinkDevices();
              toast('This device is no longer linked', 'success');
            }}
          >
            Unlink
          </button>
        </div>
      )}
      {st.phase === 'waiting' ? (
        <div className="device-code">
          <code className="pair-code">{st.code}</code>
          <div className="row-actions">
            <button className="btn sm glass" onClick={copy}>Copy</button>
            <button className="btn sm ghost" onClick={cancelDeviceSync}>Cancel</button>
          </div>
        </div>
      ) : busy ? (
        <div className="row-center">
          <Spinner size={18} /> <span className="muted">{st.message}</span>
          <button className="btn sm ghost" onClick={cancelDeviceSync}>Cancel</button>
        </div>
      ) : (
        <div className="device-sync-forms">
          <div className="device-sync-col">
            <b>On this device</b>
            <label className="row-center small">
              <Toggle checked={withSettings} onChange={setWithSettings} /> Also copy my app settings to the other device
            </label>
            <button className="btn primary" onClick={() => void hostDeviceSync(withSettings)}>Show a pairing code</button>
          </div>
          <div className="device-sync-col">
            <b>Got a code from your other device?</b>
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (code.trim()) void joinDeviceSync(code.trim());
              }}
            >
              <input className="input glass" placeholder="LDS-…" value={code} onChange={(e) => setCode(e.target.value)} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
              <button className="btn glass" disabled={!code.trim()}>Connect</button>
            </form>
          </div>
        </div>
      )}
      {st.phase === 'waiting' && <p className="muted small">{st.message}</p>}
      {(st.phase === 'done' || st.phase === 'error') && <p className={st.phase === 'error' ? 'small err-text' : 'small ok-text'}>{st.message}</p>}
    </section>
  );
}
