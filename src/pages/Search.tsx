import { useEffect, useRef, useState } from 'react';
import { ADULT_GENRES, browse, currentSeason, FORMAT_LABEL, GENRES, MANGA_FORMAT_LABEL, visible, type Media } from '../lib/anilist';
import { AnimeCard } from '../components/AnimeCard';
import { ErrorBox, Segmented, Spinner } from '../components/ui';
import { ISearch } from '../components/icons';
import { updateSettings, useAppState, type MediaKind } from '../state';

const SORTS: [string, string][] = [
  ['POPULARITY_DESC', 'Popularity'],
  ['TRENDING_DESC', 'Trending'],
  ['SCORE_DESC', 'Score'],
  ['START_DATE_DESC', 'Newest'],
  ['FAVOURITES_DESC', 'Favourites'],
];

export function Search({ initialQuery = '', initialGenre = '' }: { initialQuery?: string; initialGenre?: string }) {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const kind = useAppState((s) => s.settings.kind);
  useAppState((s) => s.settings.blockedTags);
  const [q, setQ] = useState(initialQuery);
  const [genre, setGenre] = useState(initialGenre);
  const [format, setFormat] = useState('');
  const [season, setSeason] = useState('');
  const [year, setYear] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('POPULARITY_DESC');
  const [adult, setAdult] = useState<'safe' | 'all' | 'only'>('safe');
  const [results, setResults] = useState<Media[]>([]);
  const [page, setPage] = useState(1);
  const [hasNext, setHasNext] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reqId = useRef(0);

  useEffect(() => setQ(initialQuery), [initialQuery]);
  useEffect(() => {
    if (!showAdult) setAdult('safe');
  }, [showAdult]);

  const run = (p: number) => {
    const id = ++reqId.current;
    setLoading(true);
    setError('');
    browse({
      kind,
      search: q.trim(),
      genre,
      format,
      season,
      seasonYear: year ? Number(year) : undefined,
      status,
      sort: q.trim() ? 'SEARCH_MATCH' : sort,
      adult,
      page: p,
    })
      .then((r) => {
        if (id !== reqId.current) return;
        setResults((prev) => (p === 1 ? r.media : [...prev, ...r.media]));
        setHasNext(r.pageInfo.hasNextPage);
        setPage(p);
      })
      .catch((e) => id === reqId.current && setError(e.message))
      .finally(() => id === reqId.current && setLoading(false));
  };

  useEffect(() => {
    const t = setTimeout(() => run(1), q ? 400 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, genre, format, season, year, status, sort, adult, showAdult, kind]);

  const years = Array.from({ length: 40 }, (_, i) => currentSeason().year + 1 - i);
  const genres = showAdult ? [...GENRES, ...ADULT_GENRES] : GENRES;
  const shown = results.filter(visible);

  return (
    <div className="page">
      <div className="search-bar glass strong">
        <ISearch size={20} />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={kind === 'manga' ? 'Search manga…' : 'Search anime…'} />
        {q && (
          <button className="icon-btn" onClick={() => setQ('')} aria-label="Clear">
            ✕
          </button>
        )}
      </div>

      <div className="filters glass">
        <label>
          Type
          <Segmented<MediaKind>
            size="sm"
            value={kind}
            onChange={(k) => {
              setFormat('');
              setSeason('');
              setYear('');
              updateSettings({ kind: k });
            }}
            options={[
              { value: 'anime', label: 'Anime' },
              { value: 'manga', label: 'Manga' },
            ]}
          />
        </label>
        <label>
          Genre
          <select value={genre} onChange={(e) => setGenre(e.target.value)}>
            <option value="">Any</option>
            {genres.map((g) => <option key={g}>{g}</option>)}
          </select>
        </label>
        <label>
          Format
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            <option value="">Any</option>
            {Object.entries(kind === 'manga' ? MANGA_FORMAT_LABEL : FORMAT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {kind === 'anime' && <label>
          Season
          <select value={season} onChange={(e) => setSeason(e.target.value)}>
            <option value="">Any</option>
            {['WINTER', 'SPRING', 'SUMMER', 'FALL'].map((s) => <option key={s} value={s}>{s[0] + s.slice(1).toLowerCase()}</option>)}
          </select>
        </label>}
        {kind === 'anime' && <label>
          Year
          <select value={year} onChange={(e) => setYear(e.target.value)}>
            <option value="">Any</option>
            {years.map((y) => <option key={y}>{y}</option>)}
          </select>
        </label>}
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Any</option>
            <option value="RELEASING">{kind === 'manga' ? 'Publishing' : 'Airing'}</option>
            <option value="FINISHED">Finished</option>
            <option value="NOT_YET_RELEASED">Upcoming</option>
          </select>
        </label>
        <label>
          Sort
          <select value={sort} onChange={(e) => setSort(e.target.value)} disabled={!!q.trim()}>
            {SORTS.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        {showAdult && (
          <label>
            Content
            <Segmented
              size="sm"
              value={adult}
              onChange={setAdult}
              options={[
                { value: 'safe', label: 'Safe' },
                { value: 'all', label: 'All' },
                { value: 'only', label: '18+' },
              ]}
            />
          </label>
        )}
      </div>

      {error && <ErrorBox error={error} onRetry={() => run(1)} />}
      <div className="grid">
        {shown.map((m) => <AnimeCard key={m.id} media={m} />)}
      </div>
      {loading && <div className="center-pad"><Spinner /></div>}
      {!loading && !shown.length && !error && <div className="center-pad muted">No results.</div>}
      {!loading && hasNext && (
        <div className="center-pad">
          <button className="btn glass" onClick={() => run(page + 1)}>Load more</button>
        </div>
      )}
    </div>
  );
}
