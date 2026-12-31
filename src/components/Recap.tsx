// The recap of a year or a month, told in full-screen pages: tap, swipe, arrow keys or just watch. Its colours are your
// theme's, its pictures your titles', and every number comes from lib/recap.ts. Only transform and opacity move, so it
// stays smooth on phones; with "reduce motion" nothing moves and you turn the pages yourself.
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { closeRecap, navigate, useRecap } from '../nav';
import { getState } from '../state';
import { useProfileName } from '../lib/profile';
import { dateOf, idsIn, loadTitles, monthName, partOfDay, recapOf, spellTime, type Recap as Data, type Top } from '../lib/recap';
import { drawCard } from '../lib/recapCard';
import { markRecapSeen } from '../lib/recapNews';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { Banner, SourceImg } from './Cover';
import { IChevronL, IChevronR, IDownload, ILibrary, IPause, IPlay, IRefresh, ISend, IX } from './icons';
import { calm, DayGrid, Emblem, i, nice } from './RecapParts';
import { Spinner } from './ui';

/** "12 episodes", but a film was seen once or three times. */
const seen = (t: Top, unit: 'episode' | 'chapter') => (t.format === 'MOVIE' ? (t.count === 1 ? 'seen once' : `seen ${t.count} times`) : many(t.count, unit));
const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`;

/** A number that runs up to its value. */
export function Count({ to, ms = 1500 }: { to: number; ms?: number }) {
  const [n, setN] = useState(() => (calm() ? to : 0));
  useEffect(() => {
    if (calm()) return setN(to);
    let raf = 0;
    const from = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - from) / ms);
      setN(Math.round(to * (1 - (1 - p) ** 4)));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    // A window in the background draws no frames: the number is there all the same.
    const sure = window.setTimeout(() => setN(to), ms + 300);
    return () => (cancelAnimationFrame(raf), clearTimeout(sure));
  }, [to, ms]);
  return <>{n.toLocaleString('en')}</>;
}

const Head = ({ over, children }: { over: string; children?: ReactNode }) => (
  <header className="rc-head">
    <p className="rc-over rc-in" style={i(0)}>{over}</p>
    {children && <h2 className="rc-in" style={i(1)}>{children}</h2>}
  </header>
);

/** The titles as a wall that drifts by. */
function Wall({ titles }: { titles: Top[] }) {
  const covers = titles.filter((t) => t.cover).slice(0, 18);
  if (covers.length < 3) return null;
  const cols = [0, 1, 2, 3, 4].map((c) => Array.from({ length: 6 }, (_, n) => covers[(c * 4 + n) % covers.length]));
  return (
    <div className="rc-wall" aria-hidden>
      {cols.map((col, c) => (
        <div key={c} className="rc-wall-col" style={i(c)}>
          {[...col, ...col].map((t, n) => <SourceImg key={n} src={t.cover} wide={170} none={<span className="img-ph" />} />)}
        </div>
      ))}
    </div>
  );
}

function Five({ list, unit }: { list: Top[]; unit: 'episode' | 'chapter' }) {
  const of = (t: Top) => (unit === 'episode' ? t.seconds : Math.max(t.seconds, t.count * 300, t.pages));
  const most = Math.max(...list.map(of), 1);
  return (
    <ol className="rc-five">
      {list.map((t, n) => (
        <li key={t.id} className="rc-in" style={i(n + 2)}>
          <b className="rc-rank">{n + 1}</b>
          <SourceImg src={t.cover} wide={80} />
          <div>
            <strong>{t.name}</strong>
            <span>{[t.count ? seen(t, unit) : '', t.seconds >= 600 ? `${spellTime(t.seconds).n} ${spellTime(t.seconds).unit}` : ''].filter(Boolean).join(' · ') || many(t.pages, 'page')}</span>
            <i className="rc-line" style={{ '--w': of(t) / most } as CSSProperties} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function pagesOf(r: Data, name: string, share: ReactNode): { id: string; body: ReactNode; ms?: number }[] {
  const year = r.month === undefined;
  const out: { id: string; body: ReactNode; ms?: number }[] = [];
  const all = [...r.anime, ...r.manga];
  const time = spellTime(r.seconds);
  const when = year ? `in ${r.year}` : `in ${monthName(r.month!)}`;
  const so = r.running ? ' so far' : '';
  out.push({
    id: 'start',
    ms: 6500,
    body: (
      <div className="rc-start">
        <Wall titles={all} />
        <div className="rc-title">
          <p className="rc-over rc-in" style={i(1)}>{name === 'You' ? 'Your recap' : `${name}'s recap`}{so}</p>
          <h1 className={cx('rc-year', !year && 'month')}>{(year ? String(r.year) : monthName(r.month!)).split('').map((c, n) => <span key={n} style={i(n)}>{c}</span>)}</h1>
          <p className="rc-lead rc-in" style={i(6)}>{year ? 'Every opening, every cliffhanger, every last page.' : 'What this month was made of.'}</p>
        </div>
      </div>
    ),
  });
  if (r.seconds >= 1800)
    out.push({
      id: 'time',
      body: (
        <div className="rc-mid">
          <Head over={`Your time ${when}`} />
          <p className="rc-huge rc-in" style={i(1)}><Count to={time.n} /></p>
          <p className="rc-unit rc-in" style={i(2)}>{time.unit}</p>
          <p className="rc-lead rc-in" style={i(4)}>
            {time.more && <>That is {time.more} without a break. </>}
            {r.watched >= 6 * 3600 ? `About as long as ${many(Math.round(r.watched / 6900), 'film')} back to back.` : ''}
          </p>
          <div className="rc-facts rc-in" style={i(6)}>
            {r.episodes > 0 && <span><b>{r.episodes.toLocaleString('en')}</b>{r.episodes === 1 ? 'episode' : 'episodes'}</span>}
            {r.chapters > 0 && <span><b>{r.chapters.toLocaleString('en')}</b>{r.chapters === 1 ? 'chapter' : 'chapters'}</span>}
            <span><b>{r.shows + r.series}</b>{r.shows + r.series === 1 ? 'title' : 'titles'}</span>
            {r.last && r.last.seconds > 0 && !r.running && <span><b>{r.seconds >= r.last.seconds ? '+' : '−'}{Math.abs(Math.round((r.seconds / r.last.seconds - 1) * 100))} %</b>than {r.last.label}</span>}
          </div>
        </div>
      ),
    });
  else if (r.chapters)
    out.push({
      id: 'time',
      body: (
        <div className="rc-mid">
          <Head over={`You read ${when}`} />
          <p className="rc-huge rc-in" style={i(1)}><Count to={r.chapters} /></p>
          <p className="rc-unit rc-in" style={i(2)}>{r.chapters === 1 ? 'chapter' : 'chapters'}</p>
          {r.pages > r.chapters && <p className="rc-lead rc-in" style={i(4)}>{many(r.pages, 'page')}, turned one by one.</p>}
        </div>
      ),
    });
  if (r.parts.filter((p) => p.value).length >= 2) {
    const most = Math.max(...r.parts.map((p) => p.value), 1);
    const b = r.parts[r.best];
    out.push({
      id: 'months',
      body: (
        <div className="rc-col">
          <Head over={year ? 'Month by month' : 'Day by day'}>{year ? `${b.long} was your month` : `${b.long} was your day`}</Head>
          <div className={cx('rc-bars', !year && 'days')}>
            {r.parts.map((p, n) => (
              <div key={n} className={cx(n === r.best && 'top')} title={p.long} style={{ '--v': p.value / most, '--i': n } as CSSProperties}>
                {n === r.best && b.seconds >= 600 && <em>{spellTime(b.seconds).n} {spellTime(b.seconds).unit}</em>}
                <i />
                <small>{year || n % 5 === 0 || n === r.best ? p.label : ''}</small>
              </div>
            ))}
          </div>
        </div>
      ),
    });
  }
  if (r.genres.length >= 2) {
    const list = r.genres.slice(0, 5);
    out.push({
      id: 'genres',
      body: (
        <div className="rc-col">
          <Head over={`Out of ${many(r.genres.length, 'genre')}, you came back to`} />
          <ol className="rc-genres">
            {list.map((g, n) => (
              <li key={g.name} style={{ '--i': n, '--v': g.share / list[0].share } as CSSProperties}>
                <i />
                <b>{g.name}</b>
                <span>{many(g.count, 'title')}</span>
              </li>
            ))}
          </ol>
        </div>
      ),
    });
  }
  const one = (t: Top, unit: 'episode' | 'chapter') => ({
    id: `one-${unit}`,
    ms: 8000,
    body: (
      <div className="rc-one">
        <div className="rc-one-back"><Banner src={t.banner} cover={t.cover} /></div>
        <div className="rc-one-cover"><SourceImg src={t.cover} wide={320} /></div>
        <div className="rc-one-text">
          <p className="rc-over rc-in" style={i(4)}>Your number one {unit === 'episode' ? 'anime' : 'manga'}</p>
          <h2 className="rc-in" style={i(5)}>{t.name}</h2>
          <p className="rc-lead rc-in" style={i(7)}>
            {[t.count ? seen(t, unit) : '', t.seconds >= 600 ? `${spellTime(t.seconds).n} ${spellTime(t.seconds).unit}` : '', unit === 'chapter' && t.pages ? many(t.pages, 'page') : ''].filter(Boolean).join(' · ')}
          </p>
        </div>
      </div>
    ),
  });
  if (r.anime[0]) out.push(one(r.anime[0], 'episode'));
  if (r.anime.length >= 3) out.push({ id: 'anime', ms: 8000, body: <div className="rc-col"><Head over="What you watched most">Your top {Math.min(5, r.anime.length)} anime</Head><Five list={r.anime.slice(0, 5)} unit="episode" /></div> });
  if (r.manga[0]) out.push(one(r.manga[0], 'chapter'));
  if (r.manga.length >= 3) out.push({ id: 'manga', ms: 8000, body: <div className="rc-col"><Head over="What you read most">Your top {Math.min(5, r.manga.length)} manga</Head><Five list={r.manga.slice(0, 5)} unit="chapter" /></div> });
  if (r.hours.some(Boolean)) {
    const h = r.hour;
    const say = (n: number) => `${n % 12 || 12} ${n < 12 ? 'am' : 'pm'}`;
    out.push({
      id: 'clock',
      body: (
        <div className="rc-split">
          <div className="rc-clock rc-in" style={i(1)}>
            <Emblem r={r} />
            <span><b>{say(h)}</b>your hour</span>
          </div>
          <div>
            <Head over="Around the clock">The {partOfDay(h)} is yours</Head>
            <p className="rc-lead rc-in" style={i(3)}>Most of it happened between {say(h)} and {say((h + 1) % 24)}, and {dateOf('2024-01-07').getDay() === 0 ? ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][r.weekday] : ''} was your favourite day. Each petal is an hour, the longer the more.</p>
          </div>
        </div>
      ),
    });
  }
  if (r.binge)
    out.push({
      id: 'binge',
      body: (
        <div className="rc-split">
          <div className="rc-stack rc-in" style={i(1)}>{[2, 1, 0].map((n) => <SourceImg key={n} src={r.binge!.title.cover} wide={240} style={i(n)} />)}</div>
          <div>
            <Head over={`${nice(r.binge.day)}, just one more`}>{many(r.binge.count, 'episode')} in one day</Head>
            <p className="rc-lead rc-in" style={i(3)}>{r.binge.title.name} did not let you go.{r.finished > 1 ? ` You saw ${many(r.finished, 'season')} through to the last episode.` : ''}</p>
          </div>
        </div>
      ),
    });
  if (r.days >= 3)
    out.push({
      id: 'days',
      body: (
        <div className="rc-col">
          <Head over={r.streak.best >= 2 ? `Longest streak: ${many(r.streak.best, 'day')}` : 'Your days'}>You were here on {many(r.days, 'day')}</Head>
          <DayGrid cells={r.cells} from={r.from} />
          {r.streak.best >= 2 && <p className="rc-lead rc-in" style={i(5)}>From {nice(r.streak.from!)} to {nice(r.streak.to!)}, without missing one.</p>}
        </div>
      ),
    });
  if (r.gem && r.gem.id !== r.anime[0]?.id && r.gem.id !== r.manga[0]?.id)
    out.push({
      id: 'gem',
      body: (
        <div className="rc-split">
          <div className="rc-gem rc-in" style={i(1)}><SourceImg src={r.gem.cover} wide={260} /></div>
          <div>
            <Head over="Not everyone knows this one">{r.gem.name}</Head>
            <p className="rc-lead rc-in" style={i(3)}>Only {r.gem.popularity!.toLocaleString('en')} people on AniList have it on their list. You found it anyway.</p>
          </div>
        </div>
      ),
    });
  out.push({
    id: 'you',
    ms: 8000,
    body: (
      <div className="rc-mid rc-you">
        <Emblem r={r} />
        <Head over={year ? 'This year you were' : 'This month you were'}>{r.persona.name}</Head>
        <p className="rc-lead rc-in" style={i(4)}>{r.persona.line}</p>
        <p className="rc-why rc-in" style={i(6)}>{r.persona.why}</p>
      </div>
    ),
  });
  out.push({ id: 'card', ms: 0, body: share });
  return out;
}

function ShareCard({ r, draw, again }: { r: Data; draw: () => Promise<Blob>; again: () => void }) {
  const [pic, setPic] = useState<{ url: string; blob: Blob } | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState('');
  const phone = window.lumina.platform === 'android';
  useEffect(() => {
    let url = '';
    let alive = true;
    draw().then((blob) => alive && setPic({ blob, url: (url = URL.createObjectURL(blob)) }), () => alive && setFailed(true));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [draw]);
  const keep = async (how: 'save' | 'share') => {
    if (!pic) return;
    setBusy(how);
    try {
      const where = await window.lumina.keepPicture?.(how, `Lumina recap ${r.label}.png`, new Uint8Array(await pic.blob.arrayBuffer()));
      if (how === 'save' && where) toast(`Saved to ${where}`, 'success');
    } catch (e: any) {
      toast(e?.message || "The picture couldn't be saved.", 'error');
    } finally {
      setBusy('');
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pic!.blob })]);
      toast('Picture copied. Paste it anywhere, Discord for example.', 'success');
    } catch {
      toast("The picture couldn't be copied. Save it instead.", 'error');
    }
  };
  return (
    <div className="rc-split rc-card-page">
      <div className={cx('rc-card rc-in', pic && 'on')} style={i(1)}>{pic ? <img src={pic.url} alt={`Recap of ${r.label}`} /> : failed ? <p className="muted">The picture couldn't be drawn.</p> : <Spinner />}</div>
      <div>
        <Head over="That was it">{r.month === undefined ? `Thank you for ${r.year}` : `See you next month`}</Head>
        <p className="rc-lead rc-in" style={i(3)}>All of it in one picture. It was made on this device, and nobody sees it until you share it.</p>
        <div className="rc-actions rc-in" style={i(5)}>
          {phone && <button className="btn primary" disabled={!pic || !!busy} onClick={() => void keep('share')}><ISend size={17} /> Share</button>}
          <button className={cx('btn', phone ? 'glass' : 'primary')} disabled={!pic || !!busy} onClick={() => void keep('save')}><IDownload size={17} /> Save picture</button>
          {!phone && <button className="btn glass" disabled={!pic} onClick={() => void copy()}>Copy</button>}
          <button className="btn glass" onClick={again}><IRefresh size={17} /> Again</button>
          <button className="btn glass" onClick={() => (closeRecap(), navigate({ name: 'stats' }))}><ILibrary size={17} /> All my stats</button>
        </div>
      </div>
    </div>
  );
}

function Story({ id }: { id: string }) {
  const name = useProfileName();
  const [r, setR] = useState<Data | null>(null);
  const [at, setAt] = useState(0);
  const [round, setRound] = useState(0);
  const [held, setHeld] = useState(false);
  const [paused, setPaused] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const still = useMemo(calm, []);
  useEffect(() => {
    let alive = true;
    const s = getState();
    // Details that take too long to come don't hold it up: covers and names are known from History.
    void Promise.race([loadTitles(idsIn(s, id)), new Promise((ok) => setTimeout(ok, 9000))]).then(() => alive && (setR(recapOf(getState(), id)), markRecapSeen(id)));
    return () => void (alive = false);
  }, [id]);
  useEffect(() => box.current?.focus(), []);
  const again = useCallback(() => (setAt(0), setRound((n) => n + 1)), []);
  // The picture is drawn while you are still looking at the pages before it.
  const draw = useMemo(() => {
    let p: Promise<Blob> | null = null;
    return () => (p ??= drawCard(r!, name));
  }, [r, name]);
  const share = useMemo(() => r && <ShareCard r={r} draw={draw} again={again} />, [r, draw, again]);
  const list = useMemo(() => (r ? pagesOf(r, name, share) : []), [r, name, share]);
  const last = list.length - 1;
  useEffect(() => {
    if (at >= Math.min(3, last) && r) void draw().catch(() => {});
  }, [at, last, r, draw]);
  const go = useCallback((by: number) => setAt((n) => Math.max(0, Math.min(last, n + by))), [last]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key;
      if (k === 'Escape') closeRecap();
      else if (k === 'ArrowRight' || k === 'PageDown') go(1);
      else if (k === 'ArrowLeft' || k === 'PageUp') go(-1);
      else if (k === ' ' && !(e.target as HTMLElement).closest('button')) setPaused((p) => !p);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [go]);
  // Tap the left third to go back, anywhere else to go on; hold to stop the time; swipe either way, or down to leave.
  const down = useRef<{ x: number; y: number; at: number } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('button, a')) return;
    down.current = { x: e.clientX, y: e.clientY, at: Date.now() };
    setHeld(true);
  };
  const onUp = (e: React.PointerEvent) => {
    const d = down.current;
    down.current = null;
    setHeld(false);
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (dy > 110 && dy > Math.abs(dx) * 1.5) return closeRecap();
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) return go(dx < 0 ? 1 : -1);
    if (Date.now() - d.at < 350 && Math.hypot(dx, dy) < 12) go(e.clientX < window.innerWidth / 3 ? -1 : 1);
  };
  const stop = held || paused;
  const now = list[at];
  return (
    <div ref={box} className={cx('recap', stop && 'stop', still && 'still')} role="dialog" aria-label="Recap" tabIndex={-1} style={{ '--k': at } as CSSProperties} onPointerDown={onDown} onPointerUp={onUp} onPointerCancel={() => ((down.current = null), setHeld(false))}>
      <div className="rc-sky" aria-hidden><i /><i /><i /></div>
      <div className="rc-top">
        <div className="rc-steps">
          {list.map((p, n) => (
            <button key={p.id} aria-label={`Page ${n + 1}`} className={cx(n < at && 'done', n === at && 'now')} onClick={() => setAt(n)}>
              <i key={`${round}:${n === at}`} style={{ animationDuration: `${p.ms ?? 7000}ms` }} onAnimationEnd={() => n === at && !still && p.ms !== 0 && go(1)} />
            </button>
          ))}
        </div>
        <div className="rc-tools">
          <span className="logo-mark" />
          <b>{r?.label ?? ''}</b>
          <div className="spacer" />
          {!still && at < last && <button className="icon-btn" onClick={() => setPaused(!paused)} aria-label={paused ? 'Go on' : 'Pause'}>{paused ? <IPlay size={18} /> : <IPause size={18} />}</button>}
          <button className="icon-btn" onClick={closeRecap} aria-label="Close"><IX size={20} /></button>
        </div>
      </div>
      {now ? <section key={`${round}:${now.id}`} className={`rc-page rc-p-${now.id}`}>{now.body}</section> : <div className="rc-wait"><Spinner /><p>Putting your {id.length > 4 ? 'month' : 'year'} together…</p></div>}
      {at > 0 && <button className="icon-btn rc-arrow left" onClick={() => go(-1)} aria-label="Back"><IChevronL size={24} /></button>}
      {at < last && <button className="icon-btn rc-arrow right" onClick={() => go(1)} aria-label="Next"><IChevronR size={24} /></button>}
    </div>
  );
}

export function RecapLayer() {
  const id = useRecap();
  return id ? <Story key={id} id={id} /> : null;
}
