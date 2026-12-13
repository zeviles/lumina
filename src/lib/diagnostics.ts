// "Report a problem": a short log of what went wrong recently (errors, warnings and notes from the parts that
// fail most: streams, sync, updates), kept on this device only. Nothing is sent anywhere: Settings → Report a
// problem saves it as a text file, or copies it, for you to pass on.
//
// Kept private: links lose their query strings (signed stream links, tokens), and anything that looks like a
// token or password is blanked. Your AniList login, PIN and backups are never part of it.

interface Line {
  at: number;
  level: 'error' | 'warn' | 'info';
  text: string;
}

const KEY = 'lumina.diag.v1';
const MAX = 300;
let lines: Line[] = [];
let dirty = false;

try {
  lines = JSON.parse(localStorage.getItem(KEY) ?? '[]');
} catch {
  lines = [];
}

const scrub = (t: string) =>
  t
    .replace(/(https?:\/\/[^\s"'?#]+)[?#][^\s"']*/g, '$1?…')
    .replace(/\b(access_token|token|password|secret|authorization|bearer|key)(["':=\s]+)[^\s"',}]+/gi, '$1$2…')
    .replace(/eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]+/g, '…')
    .slice(0, 600);

const show = (x: unknown): string => {
  if (x instanceof Error) return `${x.name}: ${x.message}${x.stack ? '\n' + x.stack.split('\n').slice(1, 4).join('\n') : ''}`;
  if (typeof x === 'string') return x;
  try {
    return JSON.stringify(x);
  } catch {
    return String(x);
  }
};

/** Adds a line to the log (also used by streams, sync and updates for things worth knowing). */
export function logNote(level: Line['level'], ...parts: unknown[]) {
  const text = scrub(parts.map(show).join(' '));
  const last = lines[lines.length - 1];
  // The same message over and over (a relay that keeps failing) is kept once, with a count.
  if (last && last.text.replace(/ \(×\d+\)$/, '') === text) {
    const n = Number(/\(×(\d+)\)$/.exec(last.text)?.[1] ?? 1) + 1;
    last.text = `${text} (×${n})`;
    last.at = Date.now();
  } else lines.push({ at: Date.now(), level, text });
  if (lines.length > MAX) lines = lines.slice(-MAX);
  dirty = true;
}

/** Starts collecting: console errors and warnings, and errors nothing caught. Call once, first thing. */
export function startDiagnostics() {
  const orig = { error: console.error.bind(console), warn: console.warn.bind(console) };
  console.error = (...a: unknown[]) => (logNote('error', ...a), orig.error(...a));
  console.warn = (...a: unknown[]) => (logNote('warn', ...a), orig.warn(...a));
  window.addEventListener('error', (e) => logNote('error', e.error ?? e.message));
  window.addEventListener('unhandledrejection', (e) => logNote('error', 'Unhandled:', e.reason));
  window.addEventListener('online', () => logNote('info', 'Back online'));
  window.addEventListener('offline', () => logNote('info', 'Went offline'));
  const save = () => {
    if (!dirty) return;
    dirty = false;
    try {
      localStorage.setItem(KEY, JSON.stringify(lines));
    } catch {
      /* full: memory only */
    }
  };
  setInterval(save, 10_000);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && save());
  window.addEventListener('pagehide', save);
}

export function clearDiagnostics() {
  lines = [];
  dirty = true;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

export const diagnosticsCount = () => lines.filter((l) => l.level !== 'info').length;

/** The report: what this device is, then the log, newest last. */
export function diagnosticsReport(extra: Record<string, unknown>): string {
  const time = (t: number) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);
  const head = Object.entries(extra)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join('\n');
  const body = lines.map((l) => `[${time(l.at)}] ${l.level.toUpperCase()} ${l.text}`).join('\n');
  return `Lumina problem report (made ${time(Date.now())} UTC)\n\n${head}\n\n--- Log (${lines.length} lines) ---\n${body || '(nothing logged)'}\n`;
}
