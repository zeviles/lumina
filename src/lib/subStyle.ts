// How subtitles look and move. Used by the player and by the preview in Settings.
import type { CSSProperties } from 'react';
import type { Settings } from '../state';

export type SubAnim = 'none' | 'fade' | 'rise' | 'pop' | 'blur' | 'slide' | 'zoom';
export type SubFont = 'app' | 'sans' | 'rounded' | 'serif' | 'mono' | 'condensed' | 'casual';
export type SubLook = 'box' | 'outline' | 'shadow' | 'plain';

export const SUB_ANIMS: { value: SubAnim; label: string }[] = [
  { value: 'fade', label: 'Fade' },
  { value: 'rise', label: 'Rise' },
  { value: 'pop', label: 'Pop' },
  { value: 'blur', label: 'Focus' },
  { value: 'slide', label: 'Slide' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'none', label: 'None' },
];
export const SUB_FONTS: { value: SubFont; label: string; family: string }[] = [
  { value: 'app', label: 'Lumina', family: 'inherit' },
  { value: 'sans', label: 'Sans', family: '"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif' },
  { value: 'rounded', label: 'Rounded', family: '"Nunito", "Varela Round", "Arial Rounded MT Bold", "Segoe UI", system-ui, sans-serif' },
  { value: 'serif', label: 'Serif', family: 'Georgia, "Noto Serif", "Times New Roman", serif' },
  { value: 'mono', label: 'Mono', family: '"Cascadia Mono", Consolas, "Roboto Mono", "Droid Sans Mono", monospace' },
  { value: 'condensed', label: 'Condensed', family: 'Bahnschrift, "Roboto Condensed", "Arial Narrow", sans-serif-condensed, sans-serif' },
  { value: 'casual', label: 'Casual', family: '"Comic Sans MS", "Comic Neue", casual, cursive' },
];
export const SUB_LOOKS: { value: SubLook; label: string }[] = [
  { value: 'box', label: 'Box' },
  { value: 'outline', label: 'Outline' },
  { value: 'shadow', label: 'Shadow' },
  { value: 'plain', label: 'Plain' },
];
export const SUB_COLORS = ['#ffffff', '#fff3a3', '#ffd23f', '#9be7ff', '#b6f7c1', '#ffc2e2'];

/** CSS variables and data attributes for the subtitle layer. */
export function subLayer(s: Settings): { style: CSSProperties; anim: SubAnim; look: SubLook } {
  const font = SUB_FONTS.find((f) => f.value === (s.subFont ?? 'app')) ?? SUB_FONTS[0];
  return {
    anim: s.subAnim ?? 'fade',
    look: s.subLook ?? 'box',
    style: {
      ['--sub-scale' as any]: s.subScale,
      ['--sub-dur' as any]: `${s.subAnimMs ?? 220}ms`,
      ['--sub-font' as any]: font.family,
      ['--sub-weight' as any]: s.subWeight ?? 600,
      ['--sub-color' as any]: s.subColor ?? '#ffffff',
      ['--sub-bg' as any]: `rgba(0,0,0,${s.subBg ?? 0.42})`,
    },
  };
}
