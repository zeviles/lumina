// Under the source line of a title: is everything here, who fills in what, and what nobody has.
import { useEffect, useRef, useState } from 'react';
import type { Media } from '../lib/anilist';
import { addSource, type Holder, type Report, survey } from '../lib/coverage';
import { langName } from '../lib/lang';
import { officialPlaces, type Place } from '../lib/official';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { countIn, type Kind, lacking, sayStretches, type Stretch } from '../lib/whereis';
import { openBrowser, usePlayer, useReader } from '../nav';
import { useAppState } from '../state';
import { Modal, Spinner } from './ui';

interface Props {
  media: Media;
  kind: Kind;
  /** What the title is linked to. */
  extId: string;
  itemId: string;
  onUse: (h: Holder) => void;
}

export function Coverage({ media, kind, extId, itemId, onUse }: Props) {
  const audio = useAppState((s) => s.settings.audio);
  const manual = useAppState((s) => !!s.manualSource[media.id]);
  const lang = useAppState((s) => s.settings.contentLang);
  const mangaLang = useAppState((s) => s.settings.mangaLang);
  const [r, setR] = useState<Report | null>(null);
  const [open, setOpen] = useState(false);
  const [round, setRound] = useState(0);
  const now = useRef(false);
  const heard = kind === 'anime' ? audio : 'sub';
  // While you watch or read, the connection is for that. It goes on afterwards from what is known by then.
  const player = usePlayer();
  const reader = useReader();
  const away = !!player || !!reader;
  const what = `${media.id}|${kind}|${extId}|${itemId}|${heard}|${manual}|${lang}|${mangaLang}|${round}`;
  const done = useRef('');
  const shown = useRef('');
  useEffect(() => {
    if (away || done.current === what) return;
    let alive = true;
    setR((x) => (shown.current === what ? x : null));
    shown.current = what;
    // The page's own list goes first.
    const wait = setTimeout(() => {
      const repos = now.current ? 'now' : 'auto';
      now.current = false;
      void survey(media, kind, { alive: () => alive, base: { extId, itemId }, audio: heard, repos, onReport: (x) => alive && (setR(x), !x.busy && (done.current = what)) }).catch(() => alive && setR((x) => x && { ...x, busy: '' }));
    }, now.current ? 0 : 1200);
    return () => {
      alive = false;
      clearTimeout(wait);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [what, away]);
  // Nobody has it: the places that may show it officially.
  const lacks = !!r && !r.busy && r.missing.length > 0;
  const [places, setPlaces] = useState<Place[]>([]);
  useEffect(() => {
    setPlaces([]);
    // An anime's official sites have a line of their own (FreeHere).
    if (!lacks || kind === 'anime') return;
    let alive = true;
    officialPlaces(media).then((p) => alive && setPlaces(p), () => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [media.id, lacks]);
  if (!r || media.status === 'NOT_YET_RELEASED') return null;

  const units = kind === 'manga' ? 'Chapters' : 'Episodes';
  const unit = (s: Stretch[]) => (countIn(s) === 1 ? units.slice(0, -1) : units);
  const lines: { text: React.ReactNode; tone?: 'warn' }[] = [];
  if (r.filled.length) {
    lines.push({
      text: (
        <>
          {r.missing.length ? 'Put together' : 'The whole series, put together'} from several sources:{' '}
          {r.filled.map((f, i) => (
            <span key={f.ext.id}>
              {i > 0 && ', '}
              {unit(f.nums).toLowerCase()} {sayStretches(f.nums, 3)} from <b>{f.ext.name}</b>
            </span>
          ))}
          .
        </>
      ),
    });
  }
  // Said once the other sources have answered, not while they are still asked.
  if (r.missing.length && r.busy !== 'sources') {
    const has = r.holders.filter((h) => h.ext.id !== extId && !r.filled.some((f) => f.ext.id === h.ext.id) && holdsSome(h, r.missing));
    lines.push({
      tone: 'warn',
      text: (
        <>
          {unit(r.missing)} {sayStretches(r.missing)} {countIn(r.missing) === 1 ? 'is' : 'are'} missing here
          {r.guessed ? '' : ` (AniList lists ${r.expected}${media.nextAiringEpisode ? ' so far' : ''})`}.{' '}
          {has.length ? (
            <>
              Found on <b>{has.slice(0, 3).map((h) => h.ext.name).join(', ')}</b>.
            </>
          ) : r.busy ? null : r.repos?.of ? (
            'None of your sources or the repositories tried has them.'
          ) : (
            'None of your sources has them.'
          )}
        </>
      ),
    });
  }
  const name = langName(lang || 'en');
  const asked = r.asked === 1 ? `your only source for ${name} doesn't have` : `none of your ${r.asked} sources for ${name} has`;
  const state = stateOf(media, kind, r);
  if (state) lines.push({ text: state });
  if (kind === 'anime' && r.has.sub && r.has.dub === false) lines.push({ text: r.unsure.dub ? <>Only in <b>Sub</b>, it seems: no Dub was found on your sources.</> : <>Only in <b>Sub</b>: {asked} a Dub.</> });
  if (kind === 'anime' && r.has.dub && r.has.sub === false) lines.push({ text: r.unsure.sub ? <>Only in <b>Dub</b>, it seems: no Sub was found on your sources.</> : <>Only in <b>Dub</b>: {asked} a Sub.</> });
  const busy = r.busy === 'repos' ? `Looking in your repositories${r.repos?.of ? ` (${r.repos.done} of ${r.repos.of})` : ''}…` : r.busy === 'sources' ? 'Comparing your sources with AniList…' : '';
  if (!lines.length && !busy) return null;
  return (
    <div className="coverage">
      <div className="coverage-text">
        {lines.map((l, i) => (
          <div key={i} className={cx(l.tone === 'warn' ? 'coverage-warn' : 'muted')}>{l.text}</div>
        ))}
        {busy && (
          <div className="muted coverage-busy">
            <Spinner size={13} /> {busy}
          </div>
        )}
      </div>
      <div className="coverage-actions">
        {r.holders.length > 0 && (
          <button className="btn sm glass" onClick={() => setOpen(true)}>Who has what</button>
        )}
        {!r.busy && !manual && r.missing.length > 0 && (
          <button className="btn sm glass" onClick={() => ((now.current = true), setRound((n) => n + 1))}>Look in repositories</button>
        )}
        {places.map((p) => (
          <button key={p.url} className="btn sm glass" title={`The official ${p.site} page, inside Lumina`} onClick={() => openBrowser({ url: p.url, title: p.site })}>
            Open {p.site}
          </button>
        ))}
      </div>
      {open && <Holders r={r} current={extId} onClose={() => setOpen(false)} onUse={(h) => (setOpen(false), onUse(h))} />}
    </div>
  );
}

const holdsSome = (h: Holder, want: Stretch[]) => want.some(([a, b]) => h.held.nums?.some(([x, y]) => x <= b && y >= a));

/** Not finished? Says so, with how far it is. */
function stateOf(m: Media, kind: Kind, r: Report): string {
  const what = kind === 'manga' ? 'chapter' : 'episode';
  if (m.status === 'RELEASING') {
    if (kind === 'anime' && r.expected) return `Not finished yet: ${r.expected}${m.episodes ? ` of ${m.episodes}` : ''} episodes are out.`;
    return r.expected ? `Not finished yet: ${what} ${r.expected} is the newest on your sources.` : 'Not finished yet.';
  }
  if (m.status === 'HIATUS') return `On a break${r.expected ? `: it stops at ${what} ${r.expected} for now` : ''}.`;
  if (m.status === 'CANCELLED') return `It was cancelled${r.expected ? ` after ${what} ${r.expected}` : ''}, so there is no ending.`;
  return '';
}

function Holders({ r, current, onClose, onUse }: { r: Report; current: string; onClose: () => void; onUse: (h: Holder) => void }) {
  const installed = useAppState((s) => s.installed);
  const [busy, setBusy] = useState('');
  const list = [...r.holders].sort((a, b) => countIn(b.held.nums ?? []) - countIn(a.held.nums ?? []));
  const use = async (h: Holder) => {
    if (!installed[h.ext.id]) {
      setBusy(h.ext.id);
      try {
        await addSource(h.ext);
        toast(`${h.ext.name} installed`, 'success');
      } catch (e: any) {
        toast(`Couldn't install ${h.ext.name}: ${e.message}`, 'error');
        return;
      } finally {
        setBusy('');
      }
    }
    onUse(h);
  };
  return (
    <Modal title="Who has what" onClose={onClose}>
      <div className="muted small">
        {r.expected > 0 && `${r.guessed ? 'The furthest source has' : 'AniList lists'} ${r.expected} ${r.kind === 'manga' ? 'chapters' : 'episodes'}. `}
        {r.silent.length > 0 && `No answer from ${r.silent.slice(0, 4).join(', ')}${r.silent.length > 4 ? ` and ${r.silent.length - 4} more` : ''}.`}
      </div>
      <div className="holders">
        {list.map((h) => {
          const lacks = lacking(h.held.nums ?? [], r.expected);
          return (
            <div key={h.ext.id} className="holder glass">
              <div className="holder-body">
                <b>{h.ext.name}</b>
                <span className="small muted">
                  {[langName(h.ext.lang), !installed[h.ext.id] && (h.ext.repoName ? `not installed, from ${h.ext.repoName}` : 'not installed')].filter(Boolean).join(' · ')}
                </span>
                <span className={cx('small', lacks.length ? 'coverage-warn' : 'muted')}>
                  {lacks.length ? `Has ${sayStretches(h.held.nums ?? [])}` : 'Has everything'}
                  {h.held.dubNums && countIn(h.held.dubNums) < countIn(h.held.nums ?? []) ? ` · Dub ${sayStretches(h.held.dubNums)}` : ''}
                </span>
              </div>
              {h.held.sub && <span className="tag">SUB</span>}
              {h.held.dub && <span className="tag">DUB</span>}
              {h.ext.id === current ? (
                <span className="small muted">In use</span>
              ) : (
                <button className="btn sm glass" disabled={!!busy} onClick={() => void use(h)}>
                  {busy === h.ext.id ? <Spinner size={13} /> : installed[h.ext.id] ? 'Use' : 'Install'}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
