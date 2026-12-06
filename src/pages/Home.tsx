import { useCallback, useEffect, useState } from 'react';
import { cleanDescription, fetchHome, fetchLibrary, formatLabel, isManga, titleOf, unitCount, visible, type LibraryEntry, type Media } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { Row } from '../components/Row';
import { ErrorBox, Segmented, Spinner } from '../components/ui';
import { IPlay, IStar } from '../components/icons';
import { navigate } from '../nav';
import { updateSettings, useAppState, type MediaKind } from '../state';
import { cap } from '../lib/util';

type HomeData = Awaited<ReturnType<typeof fetchHome>>;

export function Home() {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const auth = useAppState((s) => s.auth);
  const kind = useAppState((s) => s.settings.kind);
  useAppState((s) => s.settings.blockedTags);
  const [data, setData] = useState<HomeData | null>(null);
  const [current, setCurrent] = useState<LibraryEntry[]>([]);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setError('');
    setData(null);
    fetchHome(kind).then(setData, (e) => setError(e.message));
    if (auth) fetchLibrary(kind, 'CURRENT').then(setCurrent, () => setCurrent([]));
    else setCurrent([]);
  }, [auth, showAdult, kind]);

  useEffect(load, [load]);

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
  if (error) return <div className="page home">{switcher}<ErrorBox error={`Couldn't reach AniList: ${error}`} onRetry={load} /></div>;
  if (!data) return <div className="page home">{switcher}<div className="center-fill"><Spinner /></div></div>;

  const heroes = data.trending.media.filter((m) => m.bannerImage && visible(m)).slice(0, 6);
  const watching = current.filter((e) => visible(e.media));

  return (
    <div className="page home">
      {switcher}
      {heroes.length > 0 && <Hero items={heroes} />}
      {watching.length > 0 && (
        <Row title={kind === 'manga' ? 'Continue reading' : 'Continue watching'}>
          {watching.map((e) => (
            <AnimeCard key={e.id} media={e.media} progress={e.progress} />
          ))}
        </Row>
      )}
      <Row title="Trending now">{data.trending.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
      <Row title={kind === 'manga' ? 'Publishing now' : 'Popular this season'}>{data.season.media.filter(visible).map((m) => <AnimeCard key={m.id} media={m} />)}</Row>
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
