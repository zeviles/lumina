// Lumina's own browser: opens a source's site (or any address) inside the app, on Windows and Android alike.
import { openBrowser } from '../nav';
import type { ExtMeta } from '../types';
import { clearSourceDown } from './extensions';
import { toast } from './toast';

/** What was typed in the address bar: an address, or words to search for (SiteBrowser.kt does the same). */
export function toAddress(text: string): string {
  const t = text.trim();
  if (!t) return '';
  if (/^https?:\/\//i.test(t)) return t;
  if (/^((\d{1,3}\.){3}\d{1,3}|[^\s/?#:@]+\.[^\s/?#:@.\d][^\s/?#:@.]+)(:\d+)?([/?#]\S*)?$/i.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

/** Errors a visit to the site can help with. */
export const SITE_MAY_HELP = /cloudflare|quick check|blocking lumina|\b40[13]\b|log ?in|webview/i;

/** An extension's own site: what it says itself, else the one named in its description. */
export async function siteOfExtension(e: ExtMeta): Promise<string> {
  const own = await window.lumina.browser?.siteOf(e.id).catch(() => '');
  if (own && /^https?:\/\//i.test(own)) return own;
  const named = /Sites?:\s*(?:https?:\/\/)?([^\s,…]+\.[a-z]{2,}[^\s,…]*)/i.exec(e.description ?? '')?.[1];
  return named ? `https://${named}` : '';
}

/** Opens an extension's site; `then` runs after it's closed (load the list again, say). */
export async function openSourceSite(e: ExtMeta, then?: () => void) {
  const url = await siteOfExtension(e);
  if (!url) {
    toast(`${e.name} doesn't say where its site is`, 'error');
    return;
  }
  openBrowser({
    url,
    extId: e.id,
    title: e.name,
    onClose: () => {
      // The visit may have fixed it: ask the source again, and its check may show for this site only.
      clearSourceDown(e.id, `${new URL(url).hostname} needs a quick check first.`);
      then?.();
    },
  });
}
