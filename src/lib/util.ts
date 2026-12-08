export function formatTime(sec: number) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let i = -1;
  do {
    n /= 1024;
    i++;
  } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

export function timeUntil(unix: number) {
  const s = unix - Date.now() / 1000;
  if (s <= 0) return 'now';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export const cap = (s?: string | null) => (s ? s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ') : '');

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

/**
 * A source's description as plain text: markdown links become their text, link-only lists (Tachiyomi-style
 * "Tracker(s):" / "Links:" blocks) and bare URLs are dropped, emphasis marks and extra blank lines go.
 */
export function cleanSourceDescription(d?: string | null): string {
  if (!d) return '';
  const out: string[] = [];
  let skipping = false;
  for (const raw of d.replace(/\r/g, '').split('\n')) {
    const line = raw.trim();
    if (/^(trackers?|tracker\(s\)|links?|external links?)\s*:?\s*$/i.test(line)) {
      skipping = true;
      continue;
    }
    const linkOnly = /^[-*•]?\s*\[[^\]]*\]\([^)]*\)\s*$/.test(line) || /^[-*•]?\s*https?:\/\/\S+$/.test(line);
    if (skipping && (linkOnly || !line)) continue;
    skipping = false;
    if (linkOnly) continue;
    out.push(
      raw
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/(\*\*|__)(.+?)\1/g, '$2')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ''),
    );
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
