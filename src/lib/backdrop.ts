// What's behind the glass: colours taken from artwork (adaptive theme), and your own picture or video.
import { useEffect, useSyncExternalStore } from 'react';
import { playableUrl } from './extensions';
import { getState, updateSettings, useAppState } from '../state';

// ───────────── Artwork in view ─────────────
let artStack: { id: number; url: string }[] = [];
let artSeq = 0;
const artListeners = new Set<() => void>();
/** The title on screen (its page, the player, the reader) gives the adaptive theme its colours while it's open. */
export function useActiveArt(url?: string | null) {
  useEffect(() => {
    if (!url) return;
    const id = ++artSeq;
    artStack = [...artStack, { id, url }];
    artListeners.forEach((l) => l());
    return () => {
      artStack = artStack.filter((x) => x.id !== id);
      artListeners.forEach((l) => l());
    };
  }, [url]);
}
const currentArt = () => artStack[artStack.length - 1]?.url ?? '';
/** The artwork to take colours from: the title on screen, else the last one you watched or read. */
export function useArt(): string {
  const open = useSyncExternalStore((l) => (artListeners.add(l), () => artListeners.delete(l)), currentArt);
  const last = useAppState((s) => s.history[0]?.cover ?? '');
  return open || last;
}

// ───────────── Colours from a picture ─────────────
export interface Palette {
  c: [string, string, string, string];
  base: string;
  hue: number;
  sat: number;
  /** Average brightness, 0 – 1. */
  light: number;
}
function toHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
export function hslHex(h: number, s: number, l: number) {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const v = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}
export function hexHsl(hex: string): { h: number; s: number; l: number } {
  const n = parseInt(hex.replace('#', ''), 16) || 0;
  const [h, s, l] = toHsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
  return { h: Math.round(h), s, l };
}

/** The dominant colours of some pixels, as a backdrop that stays dark enough to read on. */
export function paletteOf(px: Uint8ClampedArray): Palette {
  const bins = Array.from({ length: 24 }, () => ({ w: 0, x: 0, y: 0, s: 0, l: 0 }));
  let light = 0;
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const [h, s, l] = toHsl(px[i], px[i + 1], px[i + 2]);
    light += (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
    n++;
    // Vivid mid-tones say the most about a picture; near-black, near-white and grey say little.
    const w = s * s * Math.max(0, 1 - Math.abs(l - 0.5) * 1.9);
    if (w < 0.01) continue;
    const b = bins[Math.floor(h / 15) % 24];
    b.w += w;
    b.x += Math.cos((h * Math.PI) / 180) * w;
    b.y += Math.sin((h * Math.PI) / 180) * w;
    b.s += s * w;
    b.l += l * w;
  }
  light = n ? light / n : 0;
  const ranked = bins.filter((b) => b.w > 0).sort((a, b) => b.w - a.w);
  const picked: { h: number; s: number }[] = [];
  for (const b of ranked) {
    const h = ((Math.atan2(b.y, b.x) * 180) / Math.PI + 360) % 360;
    if (picked.every((p) => Math.min(Math.abs(p.h - h), 360 - Math.abs(p.h - h)) > 22)) picked.push({ h, s: b.s / b.w });
    if (picked.length === 3) break;
  }
  // A black-and-white picture: a quiet blue-grey.
  if (!picked.length || ranked[0].w < n * 0.002) return { c: ['#2b2f3a', '#3d4252', '#1d2029', '#0c0d12'], base: '#08090c', hue: 225, sat: 14, light };
  while (picked.length < 3) picked.push({ h: (picked[0].h + (picked.length === 1 ? 32 : 328)) % 360, s: picked[0].s * 0.85 });
  const sat = (s: number) => Math.min(0.78, Math.max(0.34, s));
  const [a, b, c] = picked;
  return {
    c: [hslHex(a.h, sat(a.s), 0.32), hslHex(b.h, sat(b.s), 0.36), hslHex(c.h, sat(c.s), 0.3), hslHex(a.h, sat(a.s) * 0.8, 0.1)],
    base: hslHex(a.h, 0.35, 0.035),
    hue: Math.round(a.h),
    sat: Math.round(Math.min(90, Math.max(45, a.s * 100))),
    light,
  };
}
function samplePixels(src: CanvasImageSource): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = c.height = 48;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, 48, 48);
  return g.getImageData(0, 0, 48, 48).data;
}
const palettes = new Map<string, Promise<Palette | null>>();
/** Colours of an artwork address (kept for the session). Null when the picture can't be read. */
export function artPalette(url: string): Promise<Palette | null> {
  let p = palettes.get(url);
  if (!p) {
    p = (async () => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = await playableUrl(url);
      await img.decode();
      return paletteOf(samplePixels(img));
    })().catch(() => null);
    palettes.set(url, p);
    void p.then((v) => v || palettes.delete(url));
    if (palettes.size > 60) palettes.delete(palettes.keys().next().value!);
  }
  return p;
}
export const elementPalette = (el: HTMLImageElement | HTMLVideoElement): Palette | null => {
  try {
    return paletteOf(samplePixels(el));
  } catch {
    return null;
  }
};

/** How much to darken a picture this bright so text on it stays readable. */
export const autoDim = (light: number) => Math.min(0.82, Math.max(0.28, light > 0.01 ? 1 - 0.17 / light : 0.28));

// ───────────── Your own background ─────────────
// The file itself stays on this device (in the app's own database), never in the settings or in sync.
export const BG_FILE_TYPES = 'image/png,image/jpeg,image/webp,image/avif,image/gif,video/mp4,video/webm';
const MAX_IMAGE = 40 * 1024 * 1024;
const MAX_VIDEO = 400 * 1024 * 1024;
const db = () =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('lumina-backdrop', 1);
    r.onupgradeneeded = () => void r.result.createObjectStore('files');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
async function tx<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = d.transaction('files', mode);
      const r = run(t.objectStore('files'));
      t.oncomplete = () => resolve(r.result);
      t.onerror = t.onabort = () => reject(t.error ?? r.error);
    });
  } finally {
    d.close();
  }
}
let mediaUrl: Promise<{ url: string; video: boolean } | null> | null = null;
export function ownMedia(): Promise<{ url: string; video: boolean } | null> {
  mediaUrl ??= tx<Blob | undefined>('readonly', (s) => s.get('bg'))
    .then((b) => (b ? { url: URL.createObjectURL(b), video: b.type.startsWith('video/') } : null))
    .catch(() => null);
  return mediaUrl;
}
const releaseMedia = () => {
  void mediaUrl?.then((m) => m && setTimeout(() => URL.revokeObjectURL(m.url), 2000));
  mediaUrl = null;
};
/** Uses a picture or a looping video from this device as the background. Throws with a plain reason. */
export async function setOwnMedia(file: File) {
  const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? '';
  // Some systems don't say what an .mp4 or .webm is.
  const type = file.type || ({ mp4: 'video/mp4', webm: 'video/webm', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif' } as Record<string, string>)[ext] || '';
  const video = type.startsWith('video/');
  if (!BG_FILE_TYPES.split(',').includes(type)) throw new Error('Pick a picture (PNG, JPG, WebP, AVIF, GIF) or a video (MP4, WebM).');
  if (file.size > (video ? MAX_VIDEO : MAX_IMAGE)) throw new Error(`That file is too big (${video ? '400' : '40'} MB at most).`);
  const blob = new Blob([await file.arrayBuffer()], { type });
  // Make sure it really opens here before replacing the current one.
  const url = URL.createObjectURL(blob);
  try {
    if (video) {
      await new Promise<void>((resolve, reject) => {
        const v = document.createElement('video');
        const t = setTimeout(() => reject(new Error('timeout')), 15_000);
        v.muted = true;
        v.onloadeddata = () => (clearTimeout(t), resolve());
        v.onerror = () => (clearTimeout(t), reject(new Error('format')));
        v.src = url;
      });
    } else {
      const i = new Image();
      i.src = url;
      await i.decode();
    }
  } catch {
    throw new Error(`Lumina can't open that ${video ? 'video. Try an MP4 (H.264) or WebM file' : 'picture'}.`);
  } finally {
    URL.revokeObjectURL(url);
  }
  await tx('readwrite', (s) => s.put(blob, 'bg'));
  releaseMedia();
  updateSettings({ bgStyle: 'media', bgMedia: { name: file.name, video, at: Date.now() } });
}
export async function clearOwnMedia() {
  await tx('readwrite', (s) => s.delete('bg')).catch(() => {});
  releaseMedia();
  updateSettings({ bgMedia: null, ...(getState().settings.bgStyle === 'media' ? { bgStyle: 'flow' as const } : {}) });
}
