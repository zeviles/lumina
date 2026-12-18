import { useEffect, useRef, useState } from 'react';
import { idbGet, idbSet } from '../lib/idb';
import { slowLine } from '../lib/images';
import type { ExtMeta } from '../types';
import { cx } from '../lib/util';
import { withMirrors } from '../lib/netFallback';

/** A steady hue per name, so the same extension or repo always gets the same colour. */
function hueOf(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h % 360;
}

/** One or two letters for the monogram fallback: "Weeb Central" → "WC", "mangadex" → "Ma". */
function initials(name: string) {
  const words = name.replace(/[^\p{L}\p{N} ]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).replace(/^./, (c) => c.toUpperCase());
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** Mihon/Aniyomi repositories keep icons at icon/<package>.png beside the apk/ folder. */
function repoFolderIcon(e: ExtMeta): string | undefined {
  const m = /^(.*\/)apk\/([^/?#]+)\.apk(?:[?#]|$)/i.exec(e.script ?? '');
  if (!m) return undefined;
  if (/^[a-z][\w]*(\.[\w]+){3,}$/i.test(e.id) && !e.id.startsWith('apk.')) return `${m[1]}icon/${e.id}.png`;
  // A package name rebuilt from the file name: "tachiyomi-en.weebcentral-v1.4.5" → eu.kanade.tachiyomi.extension.en.weebcentral
  const f = /^(?:tachiyomi|aniyomi)-([a-z]{2,3}(?:-[a-z]+)?|all)\.([\w]+?)(?:-v[\d.]+)?$/i.exec(decodeURIComponent(m[2]));
  if (!f) return undefined;
  const group = e.type === 'anime' || /^aniyomi/i.test(m[2]) ? 'animeextension' : 'extension';
  return `${m[1]}icon/eu.kanade.tachiyomi.${group}.${f[1].toLowerCase()}.${f[2].toLowerCase()}.png`;
}

/** The first site named in an extension's description or package, for its favicon. */
function siteOf(e: ExtMeta): string | undefined {
  const m = /Sites?:\s*([^\s,…]+)/.exec(e.description ?? '');
  const host = m?.[1]?.replace(/\/.*$/, '');
  return host && /\.[a-z]{2,}$/i.test(host) ? host : undefined;
}

/** Every image worth trying for an extension, best first. */
export function extIconCandidates(e: ExtMeta, remote?: ExtMeta): string[] {
  const site = siteOf(e) ?? (remote && siteOf(remote));
  // Mihon / Aniyomi extensions keep the same package name in every repository, and the big community
  // repositories publish an icon for each: a good guess for an extension whose own repository has none.
  const pkg = /^eu\.kanade\.tachiyomi\.(anime)?extension\.[\w.]+$/i.test(e.id) ? e.id : undefined;
  const community = pkg
    ? /\.animeextension\./i.test(pkg)
      ? [`https://raw.githubusercontent.com/yuzono/anime-repo/repo/icon/${pkg}.png`, `https://raw.githubusercontent.com/Kohi-den/extensions/main/icon/${pkg}.png`]
      : [`https://raw.githubusercontent.com/keiyoushi/extensions/repo/icon/${pkg}.png`]
    : [];
  // Each GitHub picture is followed by its jsDelivr copy: some providers' DNS can't find raw.githubusercontent.com.
  return withMirrors([
    e.icon,
    remote?.icon,
    repoFolderIcon(e),
    remote && repoFolderIcon(remote),
    ...community,
    // The site's own icon: its favicon, then icon services that find one for any site (many sites have no
    // /favicon.ico, or block requests to it).
    site && `https://${site}/favicon.ico`,
    site && `https://icons.duckduckgo.com/ip3/${site}.ico`,
    site && `https://www.google.com/s2/favicons?domain=${encodeURIComponent(site)}&sz=64`,
  ]);
}

/** The owner's avatar for repositories hosted on GitHub, Codeberg/Gitea/Forgejo or GitLab. */
export function repoIconCandidates(url: string, icon?: string): string[] {
  const out: string[] = [];
  if (icon) out.push(...withMirrors([icon]));
  let u: URL | null = null;
  try {
    u = new URL(url);
  } catch {
    /* builtin: or a local file */
  }
  if (u) {
    const [a, b] = u.pathname.split('/').filter(Boolean);
    const host = u.hostname.toLowerCase();
    const owner =
      host === 'cdn.jsdelivr.net' && a === 'gh' ? b?.split('@')[0] : host === 'cdn.jsdelivr.net' ? undefined : a;
    if (owner && /^[\w.-]+$/.test(owner)) {
      if (/(^|\.)github(usercontent)?\.com$|^cdn\.jsdelivr\.net$|\.github\.io$/.test(host)) {
        const who = host.endsWith('.github.io') ? host.split('.')[0] : owner;
        out.push(`https://github.com/${who}.png?size=96`);
        // The picture github.com sends you on to, for networks where that hop fails.
        out.push(`https://avatars.githubusercontent.com/${who}?s=96`);
      } else if (/gitlab/.test(host)) {
        out.push(`https://${host}/${owner}.png`);
      } else {
        // Gitea and Forgejo (Codeberg, self-hosted) serve /<owner>.png, and most sites have a favicon.
        out.push(`https://${host}/${owner}.png`);
      }
    }
    out.push(`${u.origin}/favicon.ico`);
  }
  return [...new Set(out)];
}

/**
 * An extension's or repository's own icon. It tries each candidate image in turn and ends on a
 * coloured monogram, so a missing or blocked icon never shows as a broken image.
 */
/** Which picture worked per icon, kept on the device so the broken ones aren't tried again on every start. */
const FOUND_KEY = 'lumina.icons.v1';
let found: Record<string, string> = {};
try {
  found = JSON.parse(localStorage.getItem(FOUND_KEY) || '{}');
} catch {
  found = {};
}
let saveTimer = 0;
function remember(key: string, url: string) {
  if (found[key] === url) return;
  delete found[key];
  found[key] = url;
  const keys = Object.keys(found);
  for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete found[k];
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem(FOUND_KEY, JSON.stringify(found));
    } catch {
      /* only a cache */
    }
  }, 800);
}
/** Icons none of whose pictures worked, and when. Tried again after a few minutes: it may have been the connection. */
const none = new Map<string, number>();
const NONE_FOR_MS = 5 * 60_000;
const isNone = (key: string) => {
  const at = none.get(key);
  if (at === undefined) return false;
  if (Date.now() - at < NONE_FOR_MS) return true;
  none.delete(key);
  return false;
};
const ICON_SERVICE = /icons\.duckduckgo\.com|google\.com\/s2\/favicons/;
/** A site that doesn't answer is left for the next picture after this long. */
const PATIENCE_MS = 9000;
/**
 * Icons whose picture is loading right now. A page of 200 extensions asks for 200 pictures at once, and the browser
 * fetches only a few per site at a time: on a phone most of them were still queued when their 9 s ran out, so every
 * picture was given up and only letters showed. The wait grows with the queue.
 */
const inFlight = new Map<string, { current: HTMLImageElement | null }>();
/** Pictures asked for (near the screen) and not finished yet. */
let queuedAt = 0;
let queuedN = 0;
const queued = () => {
  // Counted at most once a second: a long list would otherwise measure every icon for every icon.
  if (Date.now() - queuedAt < 1000) return queuedN;
  let n = 0;
  for (const ref of inFlight.values()) {
    const el = ref.current;
    if (el && !el.complete && el.getBoundingClientRect().top < window.innerHeight + 600) n++;
  }
  queuedAt = Date.now();
  return (queuedN = n);
};
const patience = () => Math.min(90_000, (slowLine() ? PATIENCE_MS * 2 : PATIENCE_MS) + 400 * queued());

// The picture itself is kept too, so icons show at once, and without a connection.
const kept = new Map<string, string>();
async function keepPicture(url: string) {
  if (kept.has(url) || !/^https:/.test(url) || slowLine()) return;
  kept.set(url, '');
  try {
    const r = await fetch(url, { referrerPolicy: 'no-referrer' });
    const b = r.ok ? await r.blob() : null;
    if (!b || !b.type.startsWith('image/') || b.size > 80_000) return;
    const data = await new Promise<string>((res, rej) => {
      const f = new FileReader();
      f.onload = () => res(String(f.result));
      f.onerror = rej;
      f.readAsDataURL(b);
    });
    await idbSet(`icon:${url}`, { at: Date.now(), data });
  } catch {
    /* the site doesn't let its picture be read: the browser's own cache has it */
  }
}

export function SourceIcon({ name, candidates, size = 42, className }: { name: string; candidates: string[]; size?: number; className?: string }) {
  const key = candidates.join('|');
  const first = () => Math.max(0, isNone(key) ? candidates.length : candidates.indexOf(found[key]));
  const [i, setI] = useState(first);
  const [loaded, setLoaded] = useState(false);
  const [round, setRound] = useState(0);
  useEffect(() => {
    setI(first());
    setLoaded(false);
    // Back online: an icon that had nothing to show gets another chance.
    const again = () => {
      none.delete(key);
      setRound((r) => r + 1);
    };
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round]);
  const url = candidates[i];
  const [saved, setSaved] = useState<{ url: string; data: string } | null>(null);
  useEffect(() => {
    if (!url) {
      if (candidates.length && navigator.onLine !== false) none.set(key, Date.now());
      return;
    }
    let alive = true;
    const data = kept.get(url);
    if (data) setSaved({ url, data });
    else
      void idbGet<{ data: string }>(`icon:${url}`).then((d) => {
        if (!d?.data) return;
        kept.set(url, d.data);
        if (alive) setSaved({ url, data: d.data });
      });
    return () => {
      alive = false;
    };
  }, [url, key, candidates.length]);
  const src = url && saved?.url === url ? saved.data : url;
  const box = useRef<HTMLImageElement>(null);
  const next = () => navigator.onLine !== false && setI((x) => (x === i ? x + 1 : x));
  useEffect(() => {
    if (loaded || !src) return;
    const me = `${key}#${i}`;
    inFlight.set(me, box);
    if (i >= candidates.length - 1 || found[key] === url) return () => void inFlight.delete(me);
    let t: ReturnType<typeof setTimeout>;
    const started = Date.now();
    const look = () => {
      const el = box.current;
      if (!el || el.complete) return;
      // Only one that has been asked for: an icon further down the page hasn't started (lazy loading).
      if (el.getBoundingClientRect().top >= window.innerHeight + 600) return void (t = setTimeout(look, 3000));
      // The queue may have grown since: wait for the time it needs now.
      const left = patience() - (Date.now() - started);
      if (left > 0) return void (t = setTimeout(look, left));
      next();
    };
    t = setTimeout(look, patience());
    return () => {
      clearTimeout(t);
      inFlight.delete(me);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, loaded, i, key]);
  const hue = hueOf(name);
  return (
    <div
      className={cx('src-icon', loaded && 'loaded', className)}
      style={{ width: size, height: size, ['--h' as any]: hue, fontSize: Math.round(size * 0.38) }}
      title={name}
    >
      <span className="src-mono" aria-hidden>{initials(name)}</span>
      {src && (
        <img
          key={`${url}|${round}`}
          ref={box}
          src={src}
          data-noretry={i < candidates.length - 1 ? '' : undefined}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(ev) => {
            // Tiny or blank favicons (1×1 trackers, empty placeholders) look worse than the monogram.
            // Icon services answer unknown sites with a small generic globe.
            const w = ev.currentTarget.naturalWidth || 0;
            if (w < 8 || (ICON_SERVICE.test(url) && w < 24)) next();
            else {
              remember(key, url);
              setLoaded(true);
              void keepPicture(url);
            }
          }}
          onError={() => {
            inFlight.delete(`${key}#${i}`);
            next();
          }}
        />
      )}
    </div>
  );
}
