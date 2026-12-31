// The small notifications at the bottom. How long one stays depends on how much it matters and how long it takes to read;
// the time stands still while the mouse or a finger is on it, and while Lumina isn't on screen.
import { useSyncExternalStore } from 'react';

/** alert: something you have to do or would lose. error: it didn't work. info: news. success: a yes, gone soonest. */
export type ToastKind = 'success' | 'info' | 'error' | 'alert';
export interface Toast {
  id: number;
  text: string;
  kind: ToastKind;
  /** A button on the toast (it closes the toast). */
  action?: { label: string; run: () => void };
  /** How long it stays. */
  ms: number;
  /** Still going on ("Looking for…"): a spinner, no time running out. Whoever showed it takes it away. */
  busy: boolean;
  /** Only a glance, often over the player's buttons: clicks go through it. */
  brief: boolean;
  /** The same thing again: counted, not stacked. */
  times: number;
  held: boolean;
  /** On its way out. */
  out: boolean;
}

const WEIGHT: Record<ToastKind, number> = { success: 0, info: 1, error: 2, alert: 3 };
/** Shortest, per letter, longest (ms). */
const STAY: Record<ToastKind, [number, number, number]> = { success: [2000, 30, 5000], info: [2800, 45, 8000], error: [5000, 60, 13_000], alert: [12_000, 80, 25_000] };
export function stayFor(kind: ToastKind, text: string, action: boolean): number {
  const [least, letter, most] = STAY[kind];
  const ms = Math.min(most, least + letter * text.length);
  // Something to press: time to decide, too.
  return action ? Math.max(9000, ms + 4000) : ms;
}
/** At most this many at once; the ones that matter least go first. */
const MOST = 4;
const OUT_MS = 180;

let toasts: Toast[] = [];
let nextId = 1;
const clocks = new Map<number, { left: number; at: number; timer?: ReturnType<typeof setTimeout> }>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const change = (id: number, to: Partial<Toast>) => {
  toasts = toasts.map((t) => (t.id === id ? { ...t, ...to } : t));
  emit();
};

function stop(id: number) {
  const c = clocks.get(id);
  if (!c?.timer) return;
  clearTimeout(c.timer);
  c.timer = undefined;
  c.left -= Date.now() - c.at;
}
function run(id: number) {
  const c = clocks.get(id);
  if (!c || c.timer || document.hidden) return;
  c.at = Date.now();
  // Let go of just before its end: not gone in the same moment.
  c.timer = setTimeout(() => dismissToast(id), (c.left = Math.max(c.left, 800)));
}
document.addEventListener('visibilitychange', () => {
  for (const t of toasts) if (document.hidden) stop(t.id);
    else if (!t.held) run(t.id);
});

/**
 * Shows a notification. How long it stays follows from `kind`, its length and its button (stayFor): there is no time to
 * pass, so a new one gets the right one by itself. `how`: 'brief' for a value you are changing, 'busy' for work going on.
 */
export function toast(text: string, kind: ToastKind = 'info', action?: Toast['action'], how?: 'brief' | 'busy'): number {
  const same = toasts.find((t) => !t.out && t.text === text && t.kind === kind);
  const stay = how === 'brief' ? 1500 : how === 'busy' ? 300_000 : stayFor(kind, text, !!action);
  if (same) {
    stop(same.id);
    clocks.set(same.id, { left: stay, at: 0 });
    change(same.id, { times: same.times + 1, action, ms: stay });
    if (!same.held) run(same.id);
    return same.id;
  }
  const t: Toast = { id: nextId++, text, kind, action, ms: stay, busy: how === 'busy', brief: how === 'brief', times: 1, held: false, out: false };
  toasts = [...toasts, t];
  clocks.set(t.id, { left: stay, at: 0 });
  const here = toasts.filter((x) => !x.out);
  if (here.length > MOST) {
    const least = here.slice(0, -1).reduce((a, b) => (WEIGHT[b.kind] + (b.action ? 1 : 0) < WEIGHT[a.kind] + (a.action ? 1 : 0) ? b : a));
    toasts = toasts.filter((x) => x.id !== least.id);
    stop(least.id);
    clocks.delete(least.id);
  }
  emit();
  run(t.id);
  return t.id;
}

/** The mouse or a finger is on it: it waits. */
export function holdToast(id: number, held: boolean) {
  if (!toasts.some((t) => t.id === id && t.held !== held)) return;
  if (held) stop(id);
  change(id, { held });
  if (!held) run(id);
}

export function dismissToast(id: number) {
  if (!toasts.some((x) => x.id === id && !x.out)) return;
  stop(id);
  clocks.delete(id);
  change(id, { out: true });
  setTimeout(() => {
    toasts = toasts.filter((x) => x.id !== id);
    emit();
  }, OUT_MS);
}

export function useToasts() {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => toasts,
  );
}
