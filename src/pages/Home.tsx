import { useCallback, useEffect, useMemo, useState } from 'react';
import { kitsuHome } from '../lib/kitsu';
import { fetchHome, fetchLibrary, peekHome, visible, type LibraryEntry, type Media } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { ContinueCard } from '../components/ContinueCard';
import { Row } from '../components/Row';
import { HomeHello } from '../components/Friendly';
import { RecapDue } from '../components/RecapParts';
import { Spotlight } from '../components/Spotlight';
import { HomeRowsDialog } from '../components/HomeRowsDialog';
import { ISliders } from '../components/icons';
import { genreRow, genreRows, knownTitles, pickRow, rowOrder, tasteOf, toggleFold } from '../lib/homeRows';
import { homeTurn } from '../lib/homeTurn';
import { ErrorBox, Segmented, SkeletonHome } from '../components/ui';
import { updateSettings, useAppState, type MediaKind } from '../state';
import { getReady } from '../lib/ahead';
import { continueList, continueNow, findNext, peekRecommendations, recommendFor, type ContinueItem, type Recommendations } from '../lib/recommend';

/** Highly rated, not hugely popular, and not a sequel (those need the earlier seasons first). */
const SEQUEL = /\b(season|part|cour)\s*\d|\b\d+(st|nd|rd|th)\s+season|\bfinal\b|\b(ii|iii|iv)\b|\s\d+$|movie|:\s/i;
interface HomeRow {
  title: string;
  subtitle?: string;
  media: Media[];
}
type HomeData = Awaited<ReturnType<typeof fetchHome>>;

export function Home() {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const auth = useAppState((s) => s.auth);
  const kind = useAppState((s) => s.settings.kind);
  const [data, setData] = useState<HomeData | null>(null);
  const [current, setCurrent] = useState<LibraryEntry[]>([]);
  const [allCont, setCont] = useState<ContinueItem[]>([]);
  const contHidden = useAppState((s) => s.settings.contHidden);
  const cont = allCont.filter((c) => !((contHidden?.[c.media.id] ?? -1) >= c.at));
  const [recs, setRecs] = useState<Recommendations | null>(null);
  const history = useAppState((s) => s.history);
  const [error, setError] = useState('');
  const prefs = useAppState((s) => s.settings.homeRows);
  const unwanted = useAppState((s) => s.settings.notInterested);
  const blocked = useAppState((s) => s.settings.blockedTags);
  const [editing, setEditing] = useState(false);
  // The same titles while you look: the rows change with the next visit, not under your finger.
  const [turn] = useState(() => homeTurn());
  const [added, setAdded] = useState<{ kind: MediaKind; rows: Record<string, Media[]> } | null>(null);
  const genres = (prefs?.genres ?? []).join('|');
  useEffect(() => {
    let alive = true;
    if (genres) genreRows(kind, genres.split('|'), turn).then((rows) => alive && setAdded({ kind, rows }), () => {});
    return () => void (alive = false);
  }, [genres, kind, turn, showAdult]);

  const rows = useMemo(() => {
    if (!data) return null;
    const manga = kind === 'manga';
    const used = new Set<number>();
    const known = knownTitles(kind);
    const taste = tasteOf(recs);
    const wanted = (list?: Media[]) => (list ?? []).filter((m) => visible(m) && !unwanted?.[m.id]);
    const pick = (list?: Media[]) => pickRow(wanted(list), { turn, taste, used, known });
    // Built in the order they show in, so a title is in the first row it fits.
    const make: Record<string, () => HomeRow[]> = {
      foryou: () => {
        const media = wanted(recs?.media);
        for (const m of media) used.add(m.id);
        return [{ title: 'Recommended for you', subtitle: recs?.because.length ? `Because you ${manga ? 'read' : 'watched'} ${recs.because.join(', ')}` : undefined, media }];
      },
      // Really what's trending, in that order.
      trending: () => [{ title: 'Trending now', media: wanted(data.trending.media) }],
      genre1: () => (recs?.genres ?? []).slice(0, 1).map((g) => ({ title: `Top ${g.genre} for you`, subtitle: `You ${manga ? 'read' : 'watch'} a lot of ${g.genre}`, media: pick(g.media) })),
      season: () => [{ title: manga ? 'Publishing now' : 'Popular this season', media: pick(data.season.media) }],
      gems: () => {
        const media = pick(data.gems?.media.filter((m) => !SEQUEL.test(m.title.romaji ?? '') && !SEQUEL.test(m.title.english ?? '')));
        return [{ title: 'Hidden gems', subtitle: 'Loved by the people who found them', media: media.length >= 4 ? media : [] }];
      },
      genre2: () => (recs?.genres ?? []).slice(1).map((g) => ({ title: `More ${g.genre}`, media: pick(g.media) })),
      upcoming: () => [{ title: 'Coming soon', media: pick(data.upcoming?.media) }],
      popular: () => [{ title: 'All-time popular', media: pick(data.popular.media) }],
      movies: () => [{ title: "Movies everyone's watching", media: pick(data.movies?.media) }],
      top: () => [{ title: 'Top rated', media: pick(data.top.media) }],
    };
    for (const g of genres ? genres.split('|') : []) make[genreRow(g)] = () => [{ title: g, media: pick(added?.kind === kind ? added.rows[g] : []) }];
    const out: Record<string, HomeRow[]> = {};
    for (const id of rowOrder(prefs)) if (make[id] && !prefs?.off?.includes(id)) out[id] = make[id]().filter((r) => r.media.length);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, recs, kind, turn, genres, added, unwanted, blocked, showAdult, prefs?.order, prefs?.off]);

  const load = useCallback(() => {
    let alive = true;
    setError('');
    // Show the lists from last time right away; the fresh ones replace them when they arrive.
    const stale = peekHome(kind);
    setData(stale);
    fetchHome(kind).then(
      (d) => alive && setData(d),
      (e) => alive && !stale && setError(e.message),
    );
    // Nothing from last time and AniList at its limit: the other catalogue fills Home until AniList answers.
    const fill = window.setTimeout(() => !stale && void kitsuHome(kind).then((d) => alive && d && setData((cur) => cur ?? d), () => {}), 2500);
    if (auth) fetchLibrary(kind, 'CURRENT').then((c) => alive && setCurrent(c), () => alive && setCurrent([]));
    else setCurrent([]);
    // Warm up the other tab so switching to it is instant.
    const other: MediaKind = kind === 'anime' ? 'manga' : 'anime';
    const warm = window.setTimeout(() => {
      fetchHome(other).catch(() => {});
      if (auth) fetchLibrary(other, 'CURRENT').catch(() => {});
    }, 2500);
    return () => {
      alive = false;
      clearTimeout(fill);
      clearTimeout(warm);
    };
  }, [auth, showAdult, kind]);

  useEffect(load, [load]);

  // Continue watching/reading: AniList's current list + whatever you opened in Lumina.
  useEffect(() => {
    let alive = true;
    // What this device already knows first (instant, offline too), then AniList's answer.
    setCont(continueNow(kind, current));
    const fill = () => continueList(kind, current).then((c) => alive && setCont(c), () => {});
    // Then the next season of what you finished, a moment later so it doesn't hold up the page.
    const t = window.setTimeout(() => void findNext(kind).then((changed) => changed && fill(), () => {}), 1500);
    void fill();
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [kind, current, history]);

  const nextUp = cont.slice(0, 2).map((c) => `${c.media.id}:${c.progress}`).join();
  const audio = useAppState((s) => s.settings.audio);
  useEffect(() => (nextUp ? getReady(cont, kind) : undefined), [nextUp, audio, kind]);

  // Recommended for you: rebuilt in the background whenever your history or list changes.
  useEffect(() => {
    let alive = true;
    setRecs(peekRecommendations(kind));
    const t = window.setTimeout(() => {
      recommendFor(kind).then((r) => alive && setRecs(r), () => {});
    }, 600);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [kind, auth, showAdult, history.length, history[0]?.mediaId]);

  const switcher = (
    <>
    <HomeHello />
    <div className="kind-switch">
      <Segmented<MediaKind>
        value={kind}
        onChange={(k) => updateSettings({ kind: k })}
        options={[
          { value: 'anime', label: 'Anime' },
          { value: 'manga', label: 'Manga' },
        ]}
      />
      <button className="btn sm glass" onClick={() => setEditing(true)}>
        <ISliders size={15} /> Rows
      </button>
      {editing && <HomeRowsDialog onClose={() => setEditing(false)} />}
    </div>
    </>
  );
  const foldOf = (id: string) => ({ on: !!prefs?.folded?.includes(id), toggle: () => toggleFold(id) });
  const contRow = cont.length > 0 && !prefs?.off?.includes('continue') && (
    <Row key="continue" title={kind === 'manga' ? 'Continue reading' : 'Continue watching'} fold={foldOf('continue')}>
      {cont.map((c) => (
        <ContinueCard key={c.media.id} c={c} />
      ))}
    </Row>
  );
  // Continue watching doesn't wait for AniList: it shows while the rest loads, and when AniList can't be reached.
  if (error && !data) return <div className="page home">{switcher}{contRow}<ErrorBox error={`Couldn't reach AniList: ${error}`} onRetry={load} /></div>;
  if (!data) return <div className="page home">{switcher}{contRow}<SkeletonHome /></div>;

  const heroes = data.trending.media.filter(visible).slice(0, 8);
  return (
    <div className="page home">
      {switcher}
      {heroes.length > 0 && <Spotlight key={kind} items={heroes} />}
      <RecapDue />
      {rowOrder(prefs).map((id) => {
        if (id === 'continue') return contRow || null;
        if (prefs?.off?.includes(id)) return null;
        return (rows?.[id] ?? []).map((r, i) => (
          <Row key={`${id}:${i}`} title={r.title} subtitle={r.subtitle} fold={foldOf(id)}>
            {r.media.map((m) => <AnimeCard key={m.id} media={m} />)}
          </Row>
        ));
      })}
    </div>
  );
}
