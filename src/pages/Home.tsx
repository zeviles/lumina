import { useCallback, useEffect, useState } from 'react';
import { cleanDescription, fetchHome, fetchLibrary, formatLabel, isManga, peekHome, titleOf, unitCount, visible, type LibraryEntry, type Media } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { Row } from '../components/Row';
import { ErrorBox, Segmented, SkeletonHome } from '../components/ui';
import { IPlay, IStar } from '../components/icons';
import { navigate } from '../nav';
import { updateSettings, useAppState, type MediaKind } from '../state';
import { cap } from '../lib/util';
import { getReady } from '../lib/ahead';
import { quiet, slowLine } from '../lib/images';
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

  const nextUp = kind === 'anime' ? cont.slice(0, 2).map((c) => `${c.media.id}:${c.progress}`).join() : '';
  const audio = useAppState((s) => s.settings.audio);
  useEffect(() => (nextUp ? getReady(cont) : undefined), [nextUp, audio]);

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
        <AnimeCard key={c.media.id} media={c.media} progress={c.next ? undefined : c.progress} badge={c.next ? `Next: ${c.next}` : undefined} />
      ))}
    </Row>
  );
  // Continue watching doesn't wait for AniList: it shows while the rest loads, and when AniList can't be reached.
  if (error) return <div className="page home">{switcher}{contRow}<ErrorBox error={`Couldn't reach AniList: ${error}`} onRetry={load} /></div>;
  if (!data) return <div className="page home">{switcher}{contRow}<SkeletonHome /></div>;

  const heroes = data.trending.media.filter((m) => m.bannerImage && visible(m)).slice(0, 6);
  const forYou = (recs?.media ?? []).filter(visible);
  // Hidden gems: highly rated, not hugely popular, and not a sequel (those need the earlier seasons first).
  const SEQUEL = /\b(season|part|cour)\s*\d|\b\d+(st|nd|rd|th)\s+season|\bfinal\b|\b(ii|iii|iv)\b|\s\d+$|movie|:\s/i;
  const gems = (data.gems?.media ?? []).filter((m) => visible(m) && !SEQUEL.test(m.title.romaji ?? '') && !SEQUEL.test(m.title.english ?? ''));

  return (
    <div className="page home">
      {switcher}
      {heroes.length > 0 && <Hero items={heroes} />}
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

function Hero({ items }: { items: Media[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setI((x) => (x + 1) % items.length), 9000);
    return () => clearInterval(t);
  }, [items.length]);
  // Only the banner on screen and the next one are loaded, so the covers below don't wait for all of them.
  // On a slow line they come after the covers too: one banner is as big as thirty of those.
  const [reach, setReach] = useState(-1);
  useEffect(() => {
    let alive = true;
    void quiet().then(() => alive && setReach((r) => Math.max(r, i)));
    const t = setTimeout(() => void quiet().then(() => alive && !slowLine() && setReach((r) => Math.max(r, i + 1))), 4000);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [i]);
  const m = items[i];
  return (
    <section className="hero" style={{ ['--accent' as any]: m.coverImage.color ?? '#8b7bff' }}>
      {items.map((it, j) => (
        <img key={it.id} className={j === i ? 'on' : ''} src={j <= reach ? it.bannerImage! : undefined} alt="" />
      ))}
      <div className="hero-fade" />
      <div className="hero-panel glass strong">
        <div className="hero-kicker">#{i + 1} trending</div>
        <h1>{titleOf(m)}</h1>
        <div className="hero-meta">
          {m.averageScore ? (
            <span className="score-text">
              <IStar size={13} /> {m.averageScore}%
            </span>
          ) : null}
          <span>{formatLabel(m.format)}</span>
          {unitCount(m) ? <span>{unitCount(m)} {isManga(m) ? 'chapters' : 'episodes'}</span> : null}
          {m.season && <span>{cap(m.season)} {m.seasonYear}</span>}
        </div>
        <p>{cleanDescription(m.description)}</p>
        <div className="hero-actions">
          <button className="btn primary" onClick={() => navigate({ name: 'anime', id: m.id })}>
            <IPlay size={16} /> {isManga(m) ? 'Read now' : 'Watch now'}
          </button>
          <div className="hero-dots">
            {items.map((it, j) => (
              <button key={it.id} className={j === i ? 'on' : ''} onClick={() => setI(j)} aria-label={`Show ${titleOf(it)}`} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
