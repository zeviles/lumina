import { useCallback, useEffect, useState } from 'react';
import { cleanDescription, fetchHome, fetchLibrary, FORMAT_LABEL, titleOf, visible, type LibraryEntry, type Media } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { Row } from '../components/Row';
import { ErrorBox, Spinner } from '../components/ui';
import { IPlay, IStar } from '../components/icons';
import { navigate } from '../nav';
import { useAppState } from '../state';
import { cap } from '../lib/util';

type HomeData = Awaited<ReturnType<typeof fetchHome>>;

export function Home() {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const auth = useAppState((s) => s.auth);
  const [data, setData] = useState<HomeData | null>(null);
  const [current, setCurrent] = useState<LibraryEntry[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    fetchHome().then(setData, (e) => setError(e.message));
    if (auth) fetchLibrary('CURRENT').then(setCurrent, () => setCurrent([]));
    else setCurrent([]);
  }, [auth, showAdult]);

  useEffect(load, [load]);

  if (error) return <ErrorBox error={`Couldn't reach AniList: ${error}`} onRetry={load} />;
  if (!data) return <div className="center-fill"><Spinner /></div>;

  const heroes = data.trending.media.filter((m) => m.bannerImage && visible(m)).slice(0, 6);
  const watching = current.filter((e) => visible(e.media));

  return (
    <div className="page home">
      {heroes.length > 0 && <Hero items={heroes} />}
      {watching.length > 0 && (
        <Row title="Continue watching">
          {watching.map((e) => (
            <AnimeCard key={e.id} media={e.media} progress={e.progress} />
          ))}
        </Row>
      )}
      <Row title="Trending now">{data.trending.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      <Row title="Popular this season">{data.season.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      <Row title="All-time popular">{data.popular.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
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
  const m = items[i];
  return (
    <section className="hero" style={{ ['--accent' as any]: m.coverImage.color ?? '#8b7bff' }}>
      {items.map((it, j) => (
        <img key={it.id} className={j === i ? 'on' : ''} src={it.bannerImage!} alt="" />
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
          <span>{FORMAT_LABEL[m.format ?? ''] ?? m.format}</span>
          {m.episodes ? <span>{m.episodes} episodes</span> : null}
          {m.season && <span>{cap(m.season)} {m.seasonYear}</span>}
        </div>
        <p>{cleanDescription(m.description)}</p>
        <div className="hero-actions">
          <button className="btn primary" onClick={() => navigate({ name: 'anime', id: m.id })}>
            <IPlay size={16} /> Watch now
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
