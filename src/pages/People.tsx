// Characters and staff: everyone in a title, and a page for each of them.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { titleOf, visible, type Media } from '../lib/anilist';
import { fetchCast, fetchCharacter, fetchStaff, lifeStory, type CastEdge, type CharacterDetail, type Person, type StaffDetail, type StaffEdge, type Voice } from '../lib/people';
import { cap } from '../lib/util';
import { navigate, useKept } from '../nav';
import { useAppState } from '../state';
import { AnimeCard } from '../components/AnimeCard';
import { SourceImg } from '../components/Cover';
import { Row } from '../components/Row';
import { ErrorBox, Segmented, Spinner } from '../components/ui';
import { IExternal, IUsers } from '../components/icons';

const Face = ({ p, wide = 120 }: { p: Person; wide?: number }) => (
  <span className="face">
    <SourceImg src={/default\.jpg$/.test(p.image?.large ?? '') ? null : p.image?.large} wide={wide} none={<IUsers size={26} />} />
  </span>
);

function PersonCard({ p, sub, kind }: { p: Person; sub?: string; kind: 'character' | 'staff' }) {
  return (
    <button className="person" onClick={() => navigate({ name: kind, id: p.id })}>
      <Face p={p} />
      <b>{p.name.full}</b>
      {sub && <span className="small muted">{sub}</span>}
    </button>
  );
}

/** On a title's page. Asked for when you get near it: AniList only answers 30 questions a minute. */
export function CastRow({ id, title }: { id: number; title: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [cast, setCast] = useState<CastEdge[] | null>(null);
  const [staff, setStaff] = useState<StaffEdge[]>([]);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(
      (list) => {
        if (!list.some((e) => e.isIntersecting)) return;
        io.disconnect();
        fetchCast(id).then(
          (c) => {
            if (!alive) return;
            setCast(c.characters.edges);
            setStaff(c.staff.edges);
            setGone(!c.characters.edges.length && !c.staff.edges.length);
          },
          () => alive && setGone(true),
        );
      },
      { rootMargin: '500px' },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [id]);
  if (gone) return null;
  const people = cast?.length
    ? cast.slice(0, 16).map((e) => <PersonCard key={e.node.id} p={e.node} sub={cap(e.role)} kind="character" />)
    : staff.slice(0, 16).map((e, i) => <PersonCard key={`${e.node.id}:${i}`} p={e.node} sub={e.role} kind="staff" />);
  return (
    <div ref={ref} className="cast-row">
      <Row title="Characters and staff" action={<button className="btn sm glass" onClick={() => navigate({ name: 'cast', id, title })}>See all</button>}>
        {cast ? people : Array.from({ length: 8 }, (_, i) => <div key={i} className="person skel-person" />)}
      </Row>
    </div>
  );
}

export function CastPage({ id, title }: { id: number; title: string }) {
  const [tab, setTab] = useKept<'cast' | 'staff'>('tab', 'cast');
  const [lang, setLang] = useKept('voices', 'Japanese');
  const [cast, setCast] = useState<CastEdge[]>([]);
  const [staff, setStaff] = useState<StaffEdge[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState({ cast: false, staff: false });
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    setBusy(true);
    setError('');
    fetchCast(id, page)
      .then(
        (c) => {
          if (!alive) return;
          const add = <T,>(old: T[], now: T[]) => (page === 1 ? now : [...old, ...now]);
          setCast((o) => add(o, c.characters.edges));
          setStaff((o) => add(o, c.staff.edges));
          setMore({ cast: c.characters.pageInfo.hasNextPage, staff: c.staff.pageInfo.hasNextPage });
        },
        (e) => alive && setError(e.message),
      )
      .finally(() => alive && setBusy(false));
    return () => void (alive = false);
  }, [id, page, again]);
  const langs = [...new Set(cast.flatMap((e) => e.voiceActors.map((v) => v.languageV2 ?? '')))].filter(Boolean).sort();
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Characters and staff</h1>
          <button className="link muted" onClick={() => navigate({ name: 'anime', id })}>{title}</button>
        </div>
        <div className="row-actions">
          {tab === 'cast' && langs.length > 1 && (
            <select className="input glass" aria-label="Voices" value={langs.includes(lang) ? lang : langs[0]} onChange={(e) => setLang(e.target.value)}>
              {langs.map((l) => <option key={l}>{l}</option>)}
            </select>
          )}
          <Segmented<'cast' | 'staff'> size="sm" value={tab} onChange={setTab} options={[{ value: 'cast', label: 'Characters' }, { value: 'staff', label: 'Staff' }]} />
        </div>
      </div>
      {tab === 'cast' ? (
        <div className="cast-grid">
          {cast.map((e) => {
            const v = e.voiceActors.find((x) => x.languageV2 === (langs.includes(lang) ? lang : langs[0]));
            return (
              <div key={e.node.id} className="cast-line glass">
                <button onClick={() => navigate({ name: 'character', id: e.node.id })}>
                  <Face p={e.node} wide={64} />
                  <span><b>{e.node.name.full}</b><span className="small muted">{cap(e.role)}</span></span>
                </button>
                {v && (
                  <button className="voice" onClick={() => navigate({ name: 'staff', id: v.id })}>
                    <span><b>{v.name.full}</b><span className="small muted">{v.languageV2}</span></span>
                    <Face p={v} wide={64} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="people-grid">{staff.map((e, i) => <PersonCard key={`${e.node.id}:${i}`} p={e.node} sub={e.role} kind="staff" />)}</div>
      )}
      {error ? <ErrorBox error={error} onRetry={() => setAgain(again + 1)} /> : busy ? <div className="center-pad"><Spinner /></div> : null}
      {!busy && !error && !(tab === 'cast' ? cast : staff).length && <p className="muted">AniList has nobody listed here.</p>}
      {!busy && !error && more[tab] && <button className="btn glass center-btn" onClick={() => setPage(page + 1)}>Show more</button>}
    </div>
  );
}

function LifeStory({ d }: { d?: string | null }) {
  const [open, setOpen] = useState(false);
  const [told, setTold] = useState(false);
  const parts = lifeStory(d);
  if (!parts.length) return null;
  const long = (d ?? '').length > 420;
  return (
    <div className="life">
      <p className={open || !long ? 'open' : ''}>
        {parts.map((p, i) => (p.spoiler && !told ? <button key={i} className="spoiler-pill" onClick={() => setTold(true)}>Spoiler: tap to show</button> : <span key={i}>{p.text}</span>))}
      </p>
      {long && <button className="link" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Read more'}</button>}
    </div>
  );
}

function Head({ p, facts, site, children }: { p: Person; facts: string[]; site?: string | null; children?: ReactNode }) {
  return (
    <div className="person-head glass strong">
      <Face p={p} wide={200} />
      <div>
        <h1>{p.name.full}</h1>
        {p.name.native && <div className="muted">{p.name.native}</div>}
        {facts.length > 0 && <div className="hero-meta">{facts.map((f) => <span key={f}>{f}</span>)}</div>}
        {children}
        {site && /^https:\/\/anilist\.co\//.test(site) && (
          <button className="btn sm glass" onClick={() => void window.lumina.openExternal(site)}><IExternal size={14} /> AniList</button>
        )}
      </div>
    </div>
  );
}

function useAsked<T>(ask: () => Promise<T>, id: number) {
  const [got, setGot] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let alive = true;
    setError('');
    ask().then((x) => alive && setGot(x), (e) => alive && setError(e.message));
    return () => void (alive = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, again]);
  const wait = error ? <ErrorBox error={error} onRetry={() => setAgain(again + 1)} /> : <div className="center-fill"><Spinner /></div>;
  return { got, wait };
}

/** The same title once, however many times it is listed. */
const once = <T extends { node: Media }>(list: T[]) => list.filter((e, i) => e.node && visible(e.node) && list.findIndex((x) => x.node?.id === e.node.id) === i);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function CharacterPage({ id }: { id: number }) {
  useAppState((s) => s.settings.showAdult);
  const { got: c, wait } = useAsked<CharacterDetail>(() => fetchCharacter(id), id);
  if (!c) return wait;
  const born = c.dateOfBirth?.month ? `Born ${MONTHS[c.dateOfBirth.month - 1]}${c.dateOfBirth.day ? ` ${c.dateOfBirth.day}` : ''}` : '';
  const voices = new Map<number, Voice>();
  for (const e of c.media.edges) for (const v of e.voiceActors ?? []) voices.set(v.id, v);
  return (
    <div className="page">
      <Head p={c} facts={[c.gender ?? '', c.age ? `Age ${c.age}` : '', born].filter(Boolean)} site={c.siteUrl}><LifeStory d={c.description} /></Head>
      {voices.size > 0 && (
        <Row title="Voices">{[...voices.values()].slice(0, 24).map((v) => <PersonCard key={v.id} p={v} sub={v.languageV2 ?? undefined} kind="staff" />)}</Row>
      )}
      <Titles title="Appears in" list={once(c.media.edges).map((e) => ({ m: e.node, tag: cap(e.characterRole) }))} />
    </div>
  );
}

function Titles({ title, list }: { title: string; list: { m: Media; tag: string }[] }) {
  if (!list.length) return null;
  return (
    <section>
      <h2 className="grid-title">{title}</h2>
      <div className="grid">{list.map((x) => <AnimeCard key={x.m.id} media={x.m} badge={x.tag} typeTag />)}</div>
    </section>
  );
}

export function StaffPage({ id }: { id: number }) {
  useAppState((s) => s.settings.showAdult);
  const { got: p, wait } = useAsked<StaffDetail>(() => fetchStaff(id), id);
  if (!p) return wait;
  const roles = p.characterMedia.edges.flatMap((e) => (e.node && visible(e.node) ? e.characters.flatMap((c) => (c ? [{ c, m: e.node }] : [])) : []));
  const seen = new Set<number>();
  const parts = roles.filter((r) => !seen.has(r.c.id) && seen.add(r.c.id));
  return (
    <div className="page">
      <Head p={p} facts={[...(p.primaryOccupations ?? []), p.homeTown ?? ''].filter(Boolean)} site={p.siteUrl}><LifeStory d={p.description} /></Head>
      {parts.length > 0 && (
        <section>
          <h2 className="grid-title">Characters played</h2>
          <div className="people-grid">{parts.map((r) => <PersonCard key={r.c.id} p={r.c} sub={titleOf(r.m)} kind="character" />)}</div>
        </section>
      )}
      <Titles title="Worked on" list={once(p.staffMedia.edges).map((e) => ({ m: e.node, tag: e.staffRole }))} />
    </div>
  );
}
