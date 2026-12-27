// Incognito lasts until Lumina is closed, on this device only. Until 1.0.19 it was kept and even switched on for your
// other devices: pressed once by accident, nothing you read or watched was saved or synced anywhere, for good.
import { getState, incognitoEnded, isIncognito, updateSettings } from '../state';
import { toast } from './toast';

const off = { label: 'Turn off', run: () => setIncognito(false) };

export function setIncognito(on: boolean) {
  updateSettings({ incognito: on });
  warnedAt = on ? Date.now() : 0;
  if (on) toast('Incognito is on until you close Lumina: nothing you watch or read is saved or synced.', 'info', off);
  else toast('Incognito is off: your place is saved again.', 'success');
}
export const toggleIncognito = () => setIncognito(!getState().settings.incognito);

let warnedAt = 0;
/** Opening something to read or watch while nothing is saved: said, with a way out. */
export function warnIncognito() {
  if (!isIncognito() || Date.now() - warnedAt < 10 * 60_000) return;
  warnedAt = Date.now();
  toast('Incognito is on, so your place isn’t saved.', 'info', off, 12_000);
}

/** After a start: Incognito was still on when Lumina closed. */
export function tellIncognitoEnded() {
  if (incognitoEnded()) toast('Incognito ended when Lumina closed. What you watch and read is saved again.', 'info', { label: 'Turn on again', run: () => setIncognito(true) }, 12_000);
}
