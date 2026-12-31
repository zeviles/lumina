// Your numbers: recaps, activity, streak, hours, genres and badges. Counted on this device (lib/recap.ts).
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { DayGrid, RecapCard } from '../components/RecapParts';
import { SourceImg } from '../components/Cover';
import { IBook, ICalendar, IClock, ICompass, IFilm, IGrid, IPlay, IInfo } from '../components/icons';
import { GoalCard } from '../components/Friendly';
import { goalDone, memoryOf } from '../lib/friendly';
import { Empty, Segmented } from '../components/ui';
import { navigate } from '../nav';
import { useAppState } from '../state';
import { badgesOf, counts, daysOf, idsIn, loadTitles, nextDay, partOfDay, recapList, recapOf, spellTime, streaksOf, TIERS, type Badge, type Top } from '../lib/recap';
import { dayOf } from '../lib/diary';
import { spell } from '../lib/watchStats';
import { cx } from '../lib/util';

const mark = (d: ReactNode) => () => <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>;
const ICONS: Record<string, () => ReactNode> = {
  play: () => <IPlay size={22} />,
  clock: () => <IClock size={24} />,
  book: () => <IBook size={24} />,
  compass: () => <ICompass size={24} />,
  grid: () => <IGrid size={24} />,
  film: () => <IFilm size={24} />,
  calendar: () => <ICalendar size={24} />,
  pages: mark(<><rect x="8" y="3.5" width="12" height="15" rx="2" /><path d="M16 21H6a2 2 0 0 1-2-2V7" /></>),
  flame: mark(<path d="M12 3c.6 3.4 5.5 5.4 5.5 10.4a5.5 5.5 0 0 1-11 0c0-2 .9-3.3 2-4.4.3 1.5 1 2.3 1.9 2.6C10 8.5 10.5 5.5 12 3z" />),
  bolt: mark(<path d="M13 2.5 5 13.500h6l-1 8 8-11h-6z" />),
  flag: mark(<><path d="M6 21V4" /><path d="M6 4.500h11.500l-2.5 4 2.5 4H6" /></>),
  gem: mark(<><path d="M7 4h10l4 5.500L12 20.5 3 9.500z" /><path d="M3 9.500h18M9 9.500l3 11 3-11" /></>),
  hourglass: mark(<><path d="M7 3h10M7 21h10" /><path d="M8 3c0 5 8 5.5 8 9s-8 4-8 9M16 3c0 5-8 5.5-8 9s8 4 8 9" /></>),
  moon: mark(<path d="M20 14.500A8.5 8.5 0 1 1 9.5 4a6.8 6.8 0 0 0 10.5 10.500z" />),
  sun: mark(<><circle cx="12" cy="12" r="4" /><path d="M12 2.500v2M12 19.500v2M2.5 12h2M19.5 12h2M5.3 5.300l1.4 1.400M17.3 17.300l1.4 1.400M18.7 5.300l-1.4 1.400M6.7 17.300l-1.4 1.4" /></>),
  both: mark(<><rect x="3" y="4" width="11" height="9" rx="2" /><path d="M10 17h9a2 2 0 0 0 2-2V8" /><path d="M7.5 7v3l2.5-1.500z" fill="currentColor" /></>),
};

function Medal({ b }: { b: Badge }) {
  const next = b.steps[b.tier];
  const from = b.tier ? b.steps[b.tier - 1] : 0;
  const part = next ? Math.max(0, Math.min(1, (b.value - from) / (next - from))) : 1;
  const Icon = ICONS[b.icon];
  return (
    <div className={cx('medal', `t${b.tier}`)}>
      <div className="medal-face"><span>{Icon()}</span></div>
      <div className="medal-text">
        <b>{b.name}</b>
        <span className="muted small">{next ? b.what(next) : `${b.what(b.steps[3])}. Done.`}</span>
        <div className="medal-bar" role="progressbar" aria-valuemin={0} aria-valuemax={next ?? b.steps[3]} aria-valuenow={b.value}><i style={{ '--w': part } as CSSProperties} /></div>
        <span className="medal-foot small"><em>{TIERS[b.tier] || 'Not yet'}</em>{next ? <span>{b.value.toLocaleString('en')} / {next.toLocaleString('en')}</span> : <span>{b.value.toLocaleString('en')}</span>}</span>
      </div>
    </div>
  );
}

type Span = '7' | '30' | 'year' | 'all';
export function Stats() {
  const s = useAppState((x) => x);
  const [known, setKnown] = useState(0);
  const [span, setSpan] = useState<Span>('30');
  const days = useMemo(() => daysOf(s), [s.diary, s.watch, s.readPos, s.syncStamps, s.settings.historyHiddenExts]);
  useEffect(() => {
    let alive = true;
    void loadTitles(idsIn(s)).then(() => alive && setKnown((n) => n + 1));
    return () => void (alive = false);
    // Once per visit: what is new since is asked for the next time.
  }, []);
  const today = dayOf(Date.now());
  const streak = useMemo(() => streaksOf(days), [days]);
  const badges = useMemo(() => badgesOf(s), [days, known]);
  const recaps = useMemo(() => recapList(s), [days]);
  const cells = useMemo(() => {
    const out: { day: string; value: number }[] = [];
    for (let k = nextDay(today, -364); k <= today; k = nextDay(k)) out.push({ day: k, value: days.get(k)?.seconds || (counts(days.get(k)) ? 300 : 0) });
    return out;
  }, [days, today]);
  const r = useMemo(() => {
    const from = span === 'all' ? '' : span === 'year' ? `${today.slice(0, 4)}-01-01` : nextDay(today, 1 - Number(span));
    let sum = { seconds: 0, episodes: 0, chapters: 0, days: 0 };
    const time = new Map<string, { id: number; kind: 'anime' | 'manga'; w: number }>();
    const hours = Array<number>(24).fill(0);
    for (const [k, d] of days) if (k >= from) {
      sum = { seconds: sum.seconds + d.seconds, episodes: sum.episodes + d.episodes, chapters: sum.chapters + d.chapters, days: sum.days + (counts(d) ? 1 : 0) };
      for (const [h, v] of d.h) hours[h] += v;
      for (const [id, v] of d.w) time.set(`a${id}`, { id, kind: 'anime', w: (time.get(`a${id}`)?.w ?? 0) + v[0] });
      for (const [id, v] of d.r) time.set(`m${id}`, { id, kind: 'manga', w: (time.get(`m${id}`)?.w ?? 0) + Math.max(v[0], v[1] * 300) });
    }
    return { ...sum, hours, time };
  }, [days, span, today]);
  // Genres and favourites of everything so far come from the recap engine, a year at a time.
  const year = useMemo(() => recapOf(s, today.slice(0, 4), Date.now(), true), [days, known, today]);
  const lastYear = useMemo(() => (year.anime.length + year.manga.length >= 3 ? year : recapOf(s, String(Number(today.slice(0, 4)) - 1), Date.now(), true)), [year, days, known]);

  if (!days.size)
    return (
      <div className="page">
        <div className="page-head"><h1>Your stats</h1></div>
        <Empty title="Nothing to count yet" icon={<IInfo size={28} />}>Watch an episode or read a chapter, and this page starts to fill: your activity, your streak, badges, and a recap for every month and year.</Empty>
      </div>
    );
  const good = recaps.filter((x) => x.enough);
  const years = good.filter((x) => x.month === undefined);
  const months = good.filter((x) => x.month !== undefined).slice(0, 12);
  const most = Math.max(...r.hours, 1);
  const peak = r.hours.indexOf(Math.max(...r.hours));
  const time = spellTime(r.seconds);
  const memory = memoryOf(s, today);
  const won = badges.filter((b) => b.tier).length;
  const fav = [...lastYear.anime.slice(0, 5), ...lastYear.manga.slice(0, 5)].sort((a, b) => b.seconds - a.seconds).slice(0, 8);
  const chips: [string, string][] = [[String(r.episodes), r.episodes === 1 ? 'episode' : 'episodes'], [String(r.chapters), r.chapters === 1 ? 'chapter' : 'chapters'], [String(r.days), r.days === 1 ? 'active day' : 'active days']];
  return (
    <div className="page stats">
      <div className="page-head">
        <h1>Your stats</h1>
        <Segmented size="sm" value={span} onChange={setSpan} options={[{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'year', label: today.slice(0, 4) }, { value: 'all', label: 'All' }]} />
      </div>
      <section className="st-top">
        <div className="glass st-time">
          <span className="muted">Watched and read</span>
          <p><b>{time.n.toLocaleString('en')}</b> {time.unit}</p>
          <div className="st-chips">{chips.map(([n, what]) => <span key={what}><b>{n}</b> {what}</span>)}</div>
        </div>
        <div className={cx('glass st-streak', streak.now > 0 && 'on')}>
          <div className="st-flame">{ICONS.flame()}</div>
          <div>
            <p><b>{streak.now}</b> {streak.now === 1 ? 'day' : 'days'} in a row</p>
            <span className="muted small">{streak.now > 0 && !streak.today ? 'Watch or read today to keep it going.' : streak.now > 0 && streak.now === streak.best ? 'Your longest one so far.' : streak.best > 1 ? `Your longest: ${streak.best} days.` : 'Two days in a row make a streak.'}</span>
            <div className="st-week">
              {Array.from({ length: 7 }, (_, n) => nextDay(today, n - 6)).map((k) => <i key={k} className={cx(counts(days.get(k)) && 'on', k === today && 'now')} title={k} />)}
            </div>
          </div>
        </div>
      </section>

      <GoalCard done={s.settings.weekGoal ? goalDone(days, s.settings.weekGoal, today) : 0} />

      {memory && (
        <button className="glass st-memory" disabled={memory.title.id <= 0} onClick={() => navigate({ name: 'anime', id: memory.title.id })}>
          <SourceImg src={memory.title.cover} wide={80} />
          <span><small className="muted">{memory.ago} {memory.what}</small><b>{memory.title.name}</b></span>
        </button>
      )}

      {good.length > 0 && (
        <section>
          <h2 className="section-title">Recaps</h2>
          <div className="st-recaps">
            {[...years, ...months].map((x) => <RecapCard key={x.id} id={x.id} known={known} running={x.running} />)}
          </div>
        </section>
      )}

      <section className="glass card-section">
        <div className="st-head"><h3>The last year</h3><span className="muted small">{cells.filter((c) => c.value).length} active days</span></div>
        <div className="st-scroll" ref={(el) => void (el && (el.scrollLeft = el.scrollWidth))}><DayGrid cells={cells} from={cells[0].day} /></div>
      </section>

      <div className="st-two">
        {r.hours.some(Boolean) && (
          <section className="glass card-section">
            <div className="st-head"><h3>Your hours</h3><span className="muted small">Mostly in the {partOfDay(peak)}</span></div>
            <div className="st-hours">{r.hours.map((v, h) => <div key={h} title={`${h}:00 – ${h + 1}:00: ${spell(v)}`} className={cx(h === peak && 'top')}><i style={{ '--v': v / most } as CSSProperties} /><small>{h % 6 === 0 ? h : ''}</small></div>)}</div>
          </section>
        )}
        {lastYear.genres.length > 1 && (
          <section className="glass card-section">
            <div className="st-head"><h3>Your genres</h3><span className="muted small">{lastYear.label}</span></div>
            <ul className="st-genres">{lastYear.genres.slice(0, 6).map((g) => <li key={g.name}><span>{g.name}</span><i style={{ '--v': g.share / lastYear.genres[0].share } as CSSProperties} /><em>{Math.round(g.share * 100)} %</em></li>)}</ul>
          </section>
        )}
      </div>

      {fav.length > 2 && (
        <section>
          <h2 className="section-title">Most time in {lastYear.label}</h2>
          <div className="st-fav">{fav.map((t: Top) => (
            <button key={`${t.kind}${t.id}`} onClick={() => t.id > 0 && navigate({ name: 'anime', id: t.id })} disabled={t.id <= 0}>
              <SourceImg src={t.cover} wide={150} />
              <b>{t.name}</b>
              <span className="muted small">{t.seconds >= 60 ? spell(t.seconds) : `${t.count} ${t.kind === 'manga' ? 'chapters' : 'episodes'}`}</span>
            </button>
          ))}</div>
        </section>
      )}

      <section>
        <div className="st-head"><h2 className="section-title">Badges</h2><span className="muted small">{won} of {badges.length}</span></div>
        <div className="medals">{[...badges].sort((a, b) => b.tier - a.tier).map((b) => <Medal key={b.id} b={b} />)}</div>
      </section>
      <p className="muted small st-foot">Counted on your own devices. Incognito, private sources and what you removed from History are left out.</p>
    </div>
  );
}
