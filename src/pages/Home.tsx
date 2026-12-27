import { useCallback, useEffect, useState } from 'react';
import { fetchHome, fetchLibrary, peekHome, visible, type LibraryEntry } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { ContinueCard } from '../components/ContinueCard';
import { Row } from '../components/Row';
import { Spotlight } from '../components/Spotlight';
import { ErrorBox, Segmented, SkeletonHome } from '../components/ui';
import { updateSettings, useAppState, type MediaKind } from '../state';
import { getReady } from '../lib/ahead';
import { continueList, continueNow, findNext, peekRecommendations, recommendFor, type ContinueItem, type Recommendations } from '../lib/recommend';

type HomeData = Awaited<ReturnType<typeof fetchHome>>;

export function Home() {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const auth = useAppState((s) => s.auth);
  const kind = useAppState((s) => s.settings.kind);
  useAppState((s) => s.settings.blockedTags);
  const [data, setData] = useState<HomeData | null>(null);
  const [current, setCurrent] = useState<LibraryEntry[]>([]);
  const [cont, setCont] = useState<ContinueItem[]>([]);
  const [recs, setRecs] = useState<Recommendations | null>(null);
  const history = useAppState((s) => s.history);
  const [error, setError] = useState('');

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
    <div className="kind-switch">
      <Segmented<MediaKind>
        value={kind}
        onChange={(k) => updateSettings({ kind: k })}
        options={[
          { value: 'anime', label: 'Anime' },
          { value: 'manga', label: 'Manga' },
        ]}
      />
    </div>
  );
  const contRow = cont.length > 0 && (
    <Row title={kind === 'manga' ? 'Continue reading' : 'Continue watching'}>
      {cont.map((c) => (
        <ContinueCard key={c.media.id} c={c} />
      ))}
    </Row>
  );
  // Continue watching doesn't wait for AniList: it shows while the rest loads, and when AniList can't be reached.
  if (error) return <div className="page home">{switcher}{contRow}<ErrorBox error={`Couldn't reach AniList: ${error}`} onRetry={load} /></div>;
  if (!data) return <div className="page home">{switcher}{contRow}<SkeletonHome /></div>;

  const heroes = data.trending.media.filter(visible).slice(0, 8);
  const forYou = (recs?.media ?? []).filter(visible);
  // Hidden gems: highly rated, not hugely popular, and not a sequel (those need the earlier seasons first).
  const SEQUEL = /\b(season|part|cour)\s*\d|\b\d+(st|nd|rd|th)\s+season|\bfinal\b|\b(ii|iii|iv)\b|\s\d+$|movie|:\s/i;
  const gems = (data.gems?.media ?? []).filter((m) => visible(m) && !SEQUEL.test(m.title.romaji ?? '') && !SEQUEL.test(m.title.english ?? ''));

  return (
    <div className="page home">
      {switcher}
      {heroes.length > 0 && <Spotlight key={kind} items={heroes} />}
      {contRow}
      {forYou.length > 0 && (
        <Row title="Recommended for you" subtitle={recs?.because.length ? `Because you ${kind === 'manga' ? 'read' : 'watched'} ${recs.because.join(', ')}` : undefined}>
          {forYou.map((m) => (
            <AnimeCard key={m.id} media={m} />
          ))}
        </Row>
      )}
      <Row title="Trending now">{data.trending.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      {(recs?.genres ?? []).slice(0, 1).map((g) => (
        <Row key={g.genre} title={`Top ${g.genre} for you`} subtitle={`You ${kind === 'manga' ? 'read' : 'watch'} a lot of ${g.genre}`}>
          {g.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}
        </Row>
      ))}
      <Row title={kind === 'manga' ? 'Publishing now' : 'Popular this season'}>{data.season.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      {gems.length >= 4 && (
        <Row title="Hidden gems" subtitle="Loved by the people who found them">
          {gems.map((m) => <AnimeCard key={m.id} media={m} />)}
        </Row>
      )}
      {(recs?.genres ?? []).slice(1).map((g) => (
        <Row key={g.genre} title={`More ${g.genre}`}>
          {g.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}
        </Row>
      ))}
      {kind === 'anime' && (data.upcoming?.media.length ?? 0) > 0 && (
        <Row title="Coming soon">{data.upcoming!.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      )}
      <Row title="All-time popular">{data.popular.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      {kind === 'anime' && (data.movies?.media.length ?? 0) > 0 && (
        <Row title="Movies everyone's watching">{data.movies!.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      )}
      <Row title="Top rated">{data.top.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
    </div>
  );
}
