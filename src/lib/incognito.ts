// Incognito lasts until Lumina is closed, on this device only. Until 1.0.19 it was kept and even switched on for your
// other devices: pressed once by accident, nothing you read or watched was saved or synced anywhere, for good.
// While it's on, a bar on every page and a label in the player and reader say so (components/Incognito.tsx), and what
// you do waits in memory (lib/shelf.ts): turning it off asks whether to keep it.
import { useSyncExternalStore } from 'react';
import { addHistory, getState, incognitoEnded, isIncognito, markWatchedLocal, persistNow, setState, updateSettings } from '../state';
import { syncProgress } from './anilist';
import { pickRead, pickWatch } from './progressMerge';
import { shelfEmpty, takeShelf } from './shelf';
import { toast } from './toast';

const off = { label: 'Turn off', run: () => turnOffIncognito() };

let asking = false;
const listeners = new Set<() => void>();
const ask = (on: boolean) => {
  asking = on;
  listeners.forEach((l) => l());
};
/** Whether the question "keep what you did?" is on screen. */
export const useIncognitoAsk = () => useSyncExternalStore((l) => (listeners.add(l), () => listeners.delete(l)), () => asking);
export const closeIncognitoAsk = () => ask(false);

export function setIncognito(on: boolean) {
  takeShelf();
  updateSettings({ incognito: on });
  warnedAt = on ? Date.now() : 0;
  if (on) toast('Incognito is on. Nothing is saved or synced until you turn it off or close Lumina.', 'info', off);
  else toast('Incognito is off. Your progress is saved and synced again.', 'success');
}
/** Off at once when there's nothing to keep, otherwise the question first. */
export function turnOffIncognito() {
  if (!isIncognito()) return;
  if (shelfEmpty()) setIncognito(false);
  else ask(true);
}
export const toggleIncognito = () => (isIncognito() ? turnOffIncognito() : setIncognito(true));

/** Turns Incognito off and saves what was watched and read in it, as if it had never been on. */
export function keepIncognito() {
  ask(false);
  const x = takeShelf();
  updateSettings({ incognito: false });
  warnedAt = 0;
  // Saved now, so stamped now: your other devices are only sent what's newer than their last update.
  const at = Date.now();
  const s = getState();
  const watch = { ...s.watch };
  for (const [k, v] of Object.entries(x.watch)) watch[k] = pickWatch(watch[k], { ...v, at })!;
  const readPos = { ...s.readPos };
  for (const [k, v] of Object.entries(x.readPos)) readPos[k] = pickRead(readPos[k], { ...v, at })!;
  setState('watch', watch);
  setState('readPos', readPos);
  for (const h of Object.values(x.history)) addHistory(h);
  for (const [k, d] of Object.entries(x.done)) {
    const id = Number(k);
    if (d.manga) setState('readLocal', { ...getState().readLocal, [id]: Math.max(getState().readLocal[id] ?? 0, Math.floor(d.number)) });
    else markWatchedLocal(id, d.number);
    // To AniList, with the same settings as always (offline it waits and is sent later).
    if (s.auth && id > 0 && (d.manga ? s.settings.readerSync : s.settings.autoSync)) void syncProgress(id, d.number, d.total).catch(() => {});
  }
  persistNow('settings', 'watch', 'readPos', 'history', 'watchLocal', 'readLocal');
  toast('Saved. Incognito is off, and your progress syncs again.', 'success');
}
export function forgetIncognito() {
  ask(false);
  setIncognito(false);
}

let warnedAt = 0;
/** Opening something to read or watch while nothing is saved: said, with a way out. */
export function warnIncognito() {
  if (!isIncognito() || Date.now() - warnedAt < 10 * 60_000) return;
  warnedAt = Date.now();
  toast('You’re still in Incognito, so your progress isn’t saved.', 'info', off, 12_000);
}

/** After a start: Incognito was still on when Lumina closed. */
export function tellIncognitoEnded() {
  if (incognitoEnded()) toast('Incognito ended when Lumina closed. What you watch and read is saved again.', 'info', { label: 'Turn on again', run: () => setIncognito(true) }, 12_000);
}
