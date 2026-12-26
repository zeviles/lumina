import { useMemo } from 'react';
import { baseLang, isMulti, langName, LANGS } from '../lib/lang';
import { updateSettings, useAppState } from '../state';

/** Your language, for anime and manga alike. */
export function LangPick({ compact }: { compact?: boolean }) {
  const lang = useAppState((s) => s.settings.contentLang) || 'en';
  const installed = useAppState((s) => s.installed);
  const list = useMemo(() => {
    const own = Object.values(installed).filter((e) => !isMulti(e.lang)).map((e) => baseLang(e.lang));
    return [...new Set([...LANGS, ...own, lang])].map((l) => ({ l, name: langName(l) })).sort((a, b) => Number(b.l === 'en') - Number(a.l === 'en') || a.name.localeCompare(b.name));
  }, [installed, lang]);
  return (
    <select
      className={compact ? 'chx-sort' : 'input glass'}
      value={lang}
      aria-label="Language"
      onChange={(e) => {
        updateSettings({ contentLang: e.target.value });
        // What Auto chose was for the language before.
        localStorage.removeItem('lumina.autoPick.v1');
      }}
    >
      {list.map((x) => (
        <option key={x.l} value={x.l}>{x.name}</option>
      ))}
    </select>
  );
}
