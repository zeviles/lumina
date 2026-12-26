// One language for everything: which sources come first for anime and manga, which language a Dub is in, and which
// subtitles are chosen (settings.contentLang).
import { getState } from '../state';

/** Offered in the language list; languages of your own sources are added to it. */
export const LANGS = ['en', 'es', 'pt', 'fr', 'de', 'it', 'ru', 'ar', 'tr', 'pl', 'id', 'vi', 'th', 'hi', 'zh', 'ko', 'ja'];

export const baseLang = (code?: string | null) => (code ?? '').toLowerCase().split(/[-_]/)[0];
export const isMulti = (code?: string | null) => ['', 'all', 'multi', 'other'].includes(baseLang(code));
export const myLang = () => getState().settings.contentLang || 'en';

const names = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' });
  } catch {
    return null;
  }
})();
export function langName(code?: string | null): string {
  if (isMulti(code)) return 'Several languages';
  try {
    return names?.of(code!.replace('_', '-')) ?? code!;
  } catch {
    return code!.toUpperCase();
  }
}

/** How well a source fits your language: 0 = that language, 1 = several languages, 2 = English instead, 3 = another one. */
export function fitsLang(code?: string | null, want = myLang()): number {
  if (isMulti(code)) return 1;
  const l = baseLang(code);
  return l === baseLang(want) ? 0 : l === 'en' ? 2 : 3;
}

/** Its dubs are in English: an English source, or one with several languages while yours is English. */
export const inEnglish = (code?: string) => baseLang(code ?? '') === 'en' || ((!code || isMulti(code)) && myLang() === 'en');
