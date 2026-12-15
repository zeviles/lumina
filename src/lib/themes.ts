// Themes: an accent plus a backdrop of four colours. Backdrops come in a few styles (soft mesh gradients like the
// "neat" look, aurora blobs, flowing waves, a still gradient, or plain). Everything is CSS, no images, so it costs
// nothing to download and stays smooth on phones.

export interface Theme {
  id: string;
  name: string;
  hue: number;
  sat: number;
  /** Page base colour. */
  base: string;
  /** Four backdrop colours. */
  c: [string, string, string, string];
}

export const THEMES: Theme[] = [
  { id: 'lumina', name: 'Lumina', hue: 277, sat: 70, base: '#09080f', c: ['#6a1b9a', '#8e24aa', '#9d4edd', '#1a0b2e'] },
  { id: 'midnight', name: 'Midnight', hue: 230, sat: 70, base: '#05060d', c: ['#0b1a4a', '#1d2b8f', '#3b1d6e', '#020617'] },
  { id: 'neat', name: 'Nebula', hue: 262, sat: 62, base: '#03020a', c: ['#0b1f3a', '#2a0a4a', '#3a0d2e', '#1c0f05'] },
  { id: 'aurora', name: 'Aurora', hue: 165, sat: 70, base: '#030b0c', c: ['#0b5d5a', '#127a52', '#3a2a8f', '#04121a'] },
  { id: 'sakura', name: 'Sakura', hue: 330, sat: 72, base: '#0d070b', c: ['#8a1f5a', '#c2417d', '#5b2a86', '#1a0a14'] },
  { id: 'sunset', name: 'Sunset', hue: 18, sat: 85, base: '#0e0706', c: ['#8a2b0e', '#c2410c', '#7c1d4f', '#1a0a06'] },
  { id: 'ocean', name: 'Ocean', hue: 200, sat: 80, base: '#03090f', c: ['#0c4a6e', '#0e7490', '#1e3a8a', '#020c16'] },
  { id: 'forest', name: 'Forest', hue: 140, sat: 55, base: '#050a07', c: ['#14532d', '#3f6212', '#134e4a', '#030a05'] },
  { id: 'ember', name: 'Ember', hue: 0, sat: 78, base: '#0c0505', c: ['#7f1d1d', '#b91c1c', '#78350f', '#120404'] },
  { id: 'gold', name: 'Gold', hue: 42, sat: 85, base: '#0b0904', c: ['#78520a', '#a16207', '#5b3a0a', '#120d03'] },
  { id: 'cyber', name: 'Cyberpunk', hue: 300, sat: 90, base: '#07040d', c: ['#00b3c7', '#c026d3', '#4c1d95', '#05020c'] },
  { id: 'mono', name: 'Graphite', hue: 240, sat: 8, base: '#0a0a0c', c: ['#27272a', '#3f3f46', '#18181b', '#09090b'] },
];

export type BgStyle = 'flow' | 'borealis' | 'frost' | 'mesh' | 'aurora' | 'waves' | 'still' | 'plain' | 'media';
export const BG_STYLES: { id: BgStyle; name: string; note: string }[] = [
  { id: 'flow', name: 'Living mesh', note: 'Flowing gradients' },
  { id: 'borealis', name: 'Northern lights', note: 'Smooth aurora' },
  { id: 'frost', name: 'Frosted glass', note: 'Acrylic, fine texture' },
  { id: 'mesh', name: 'Soft mesh', note: 'Slow colour fields' },
  { id: 'aurora', name: 'Ribbons', note: 'Drifting bands' },
  { id: 'waves', name: 'Waves', note: 'Diagonal flow' },
  { id: 'still', name: 'Still', note: 'No movement' },
  { id: 'plain', name: 'Plain', note: 'One colour' },
  { id: 'media', name: 'Your own', note: 'Picture or video' },
];

export interface CustomTheme {
  c: [string, string, string, string];
  base: string;
}
export const DEFAULT_CUSTOM: CustomTheme = { c: ['#6a1b9a', '#0e7490', '#c2417d', '#1a0b2e'], base: '#08070d' };

/** Takes its colours from the artwork of the title you're on. */
export const ADAPTIVE = 'adaptive';

export function themeById(id: string | undefined): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

/** Hue of a hex colour (for a custom theme's accent). */
export function hueOf(hex: string): number {
  const n = parseInt(hex.replace('#', ''), 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return 0;
  const d = max - min;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return Math.round((h * 60 + 360) % 360);
}

/** A swatch preview of a theme's backdrop. */
export function themePreview(c: string[], base: string) {
  return `radial-gradient(60% 70% at 15% 20%, ${c[0]}, transparent 70%), radial-gradient(55% 65% at 85% 30%, ${c[1]}, transparent 70%), radial-gradient(70% 70% at 50% 100%, ${c[2]}, transparent 70%), ${base}`;
}

/** The accent (at the 59% lightness the interface uses) is too pale for white text: under 3.2:1. */
export function accentIsLight(hue: number, sat: number) {
  const l = 0.59;
  const a = (sat / 100) * Math.min(l, 1 - l);
  const lum = [0, 8, 4].map((n) => {
    const k = (n + hue / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2] + 0.05) < 3.2;
}
