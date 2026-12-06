// Local PIN that guards the 18+ switch and hidden library categories.
import { useState, useSyncExternalStore } from 'react';
import { getState, updateSettings } from '../state';
import { Modal } from '../components/ui';

export async function hashPin(pin: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lumina-pin:${pin}`));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Unlocked for this session (until the app restarts or the user locks again). */
let unlocked = false;
let ask: { reason: string; resolve: (ok: boolean) => void } | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const pinEnabled = () => !!getState().settings.pinHash;
export const isUnlocked = () => !pinEnabled() || unlocked;
export function lockNow() {
  unlocked = false;
  emit();
}

/** Resolves true if there is no PIN, the session is unlocked, or the user enters the right PIN. */
export function requirePin(reason: string): Promise<boolean> {
  if (isUnlocked()) return Promise.resolve(true);
  return new Promise((resolve) => {
    ask?.resolve(false);
    ask = { reason, resolve };
    emit();
  });
}

/** Turning 18+ on needs the PIN; turning it off never does (and re-locks). */
export async function setShowAdult(on: boolean) {
  if (on && !(await requirePin('Enter your PIN to show 18+ content'))) return false;
  updateSettings({ showAdult: on });
  if (!on) lockNow(); // hiding 18+ locks again, so turning it back on asks for the PIN
  return true;
}

export const usePinUnlocked = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => isUnlocked(),
  );

export function PinPromptHost() {
  const current = useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => ask,
  );
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  if (!current) return null;
  const close = (ok: boolean) => {
    current.resolve(ok);
    ask = null;
    setPin('');
    setError('');
    emit();
  };
  const submit = async () => {
    if ((await hashPin(pin)) === getState().settings.pinHash) {
      unlocked = true;
      close(true);
    } else {
      setError('Wrong PIN');
      setPin('');
    }
  };
  return (
    <Modal title="Locked" onClose={() => close(false)}>
      <form
        className="pin-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="muted">{current.reason}</p>
        <input
          className="input glass pin-input"
          type="password"
          inputMode="numeric"
          autoFocus
          maxLength={12}
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          placeholder="PIN"
        />
        {error && <div className="err-text small">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn glass" onClick={() => close(false)}>Cancel</button>
          <button className="btn primary" disabled={pin.length < 4}>Unlock</button>
        </div>
      </form>
    </Modal>
  );
}

export async function setPin(pin: string | null) {
  updateSettings({ pinHash: pin ? await hashPin(pin) : '' });
  unlocked = !!pin; // the person who just set it is already "in"
  emit();
}
