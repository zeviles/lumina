import { useEffect, useState } from 'react';
import type { ExtMeta } from '../types';
import { cx } from '../lib/util';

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
  return [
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
  ].filter((u, i, a): u is string => !!u && a.indexOf(u) === i);
}

/** The owner's avatar for repositories hosted on GitHub, Codeberg/Gitea/Forgejo or GitLab. */
export function repoIconCandidates(url: string, icon?: string): string[] {
  const out: string[] = [];
  if (icon) out.push(icon);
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
/** Which candidate worked (or that none did) per icon, so lists don't try the broken ones again on every visit. */
const found = new Map<string, number>();
const ICON_SERVICE = /icons\.duckduckgo\.com|google\.com\/s2\/favicons/;

export function SourceIcon({ name, candidates, size = 42, className }: { name: string; candidates: string[]; size?: number; className?: string }) {
  const key = candidates.join('|');
  const [i, setI] = useState(() => found.get(key) ?? 0);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setI(found.get(key) ?? 0);
    setLoaded(false);
  }, [key]);
  useEffect(() => {
    if (i >= candidates.length) found.set(key, i);
  }, [i, key, candidates.length]);
  const src = candidates[i];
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
          key={src}
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={(ev) => {
            // Tiny or blank favicons (1×1 trackers, empty placeholders) look worse than the monogram.
            // Icon services answer unknown sites with a small generic globe.
            const w = ev.currentTarget.naturalWidth || 0;
            if (w < 8 || (ICON_SERVICE.test(src) && w < 24)) setI((x) => x + 1);
            else {
              found.set(key, i);
              setLoaded(true);
            }
          }}
          onError={() => setI((x) => x + 1)}
        />
      )}
    </div>
  );
}
