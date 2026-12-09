import { useEffect, useRef, useState } from 'react';
import { RowScroller } from '../components/Row';
import { ADULT_GENRES, currentSeason, FORMAT_LABEL, GENRES, MANGA_FORMAT_LABEL, visible, type Media } from '../lib/anilist';
import { AnimeCard, SourceCard } from '../components/AnimeCard';
import { smartBrowse } from '../lib/smartSearch';
import { searchSourcePage, usableExtensions } from '../lib/extensions';
import { navigate } from '../nav';
import type { ExtSearchItem } from '../types';
import { ErrorBox, Segmented, SkeletonCards, Spinner } from '../components/ui';
import { IShuffle, ISearch, ISliders } from '../components/icons';
import { cx } from '../lib/util';
import { updateSettings, useAppState, type MediaKind } from '../state';
import { usePersisted } from '../lib/persist';
import type { CatalogTitle } from '../lib/catalogs';

const SORTS: [string, string][] = [
  ['POPULARITY_DESC', 'Popular'],
  ['TRENDING_DESC', 'Trending'],
  ['SCORE_DESC', 'Top rated'],
  ['START_DATE_DESC', 'Newest'],
  ['ID_DESC', 'Just added'],
  ['FAVOURITES_DESC', 'Most loved'],
];
const ORIGINS: [string, string][] = [
  ['', 'All'],
  ['JP', 'Manga'],
  ['KR', 'Manhwa'],
  ['CN', 'Manhua'],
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
  const [country, setCountry] = usePersisted<string>('discover.country', '');
  const more = useRef<HTMLDivElement>(null);
  const [sort, setSort] = usePersisted<string>('discover.sort', 'POPULARITY_DESC');
  const [showFilters, setShowFilters] = useState(false);
  const [adult, setAdult] = usePersisted<'safe' | 'all' | 'only'>('discover.adult', 'safe');
  const [results, setResults] = useState<Media[]>([]);
  const [extras, setExtras] = useState<CatalogTitle[]>([]);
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
    smartBrowse({
      kind,
      search: q.trim(),
      genre,
      format,
      season,
      seasonYear: year ? Number(year) : undefined,
      status,
      country: kind === 'manga' ? country : '',
      sort: q.trim() ? 'SEARCH_MATCH' : sort,
      adult,
      page: p,
    })
      .then((r) => {
        if (id !== reqId.current) return;
        setResults((prev) => {
          if (p === 1) return r.media;
          const seen = new Set(prev.map((m) => m.id));
          return [...prev, ...r.media.filter((m) => !seen.has(m.id))];
        });
        setHasNext(r.pageInfo.hasNextPage);
        setPage(p);
        if (p === 1) setExtras(q.trim() ? r.extras ?? [] : []);
      })
      .catch((e) => id === reqId.current && setError(e.message))
      .finally(() => id === reqId.current && setLoading(false));
  };

  useEffect(() => {
    const t = setTimeout(() => run(1), q ? 450 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, genre, format, season, year, status, sort, adult, showAdult, kind, country]);

  // Endless results: the next page loads as you near the bottom (no "Load more").
  const next = useRef(() => {});
  next.current = () => {
    if (!loading && hasNext && !error) run(page + 1);
  };
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && next.current(), { rootMargin: '900px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  // The observer only fires when the marker moves into view. If a page added nothing visible (all hidden by
  // your blocked tags or the 18+ setting), the marker never moves: keep loading until the screen is filled or
  // AniList has no more, so every title in the catalogue can be reached.
  useEffect(() => {
    if (loading || !hasNext || error) return;
    const el = more.current;
    if (!el) return;
    const t = setTimeout(() => {
      if (el.getBoundingClientRect().top < window.innerHeight + 900) next.current();
    }, 150);
    return () => clearTimeout(t);
  }, [loading, hasNext, error, results]);
  const reset = () => {
    setGenre('');
    setFormat('');
    setSeason('');
    setYear('');
    setStatus('');
    setCountry('');
    setSort('POPULARITY_DESC');
  };

  const years = Array.from({ length: 40 }, (_, i) => currentSeason().year + 1 - i);
  const genres = showAdult ? [...GENRES, ...ADULT_GENRES] : GENRES;
  const filtersOn = !!(genre || format || season || year || status || (kind === 'manga' && country) || adult === 'only');
  const shown = results.filter((m) => visible(m) && (kind !== 'manga' || !country || !m.countryOfOrigin || m.countryOfOrigin === country));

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

      {(() => {
        const active = [genre, format, season, year, status].filter(Boolean).length;
        return (
          <div className="discover-actions">
            <button className={cx('btn sm glass filters-toggle', showFilters && 'on')} onClick={() => setShowFilters((x) => !x)}>
              <ISliders size={14} /> Filters{active ? ` · ${active}` : ''}
            </button>
            {active > 0 && (
              <button className="btn sm glass" onClick={reset}>
                Clear filters
              </button>
            )}
            {shown.length > 1 && (
              <button
                className="btn sm glass"
                title="Open a random title from these results"
                onClick={() => navigate({ name: 'anime', id: shown[Math.floor(Math.random() * shown.length)].id })}
              >
                <IShuffle size={14} /> Surprise me
              </button>
            )}
          </div>
        );
      })()}
      <div className="quick-filters">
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
            { value: 'manga', label: 'Read' },
          ]}
        />
        {kind === 'manga' && (
          <div className="pill-group">
            {ORIGINS.map(([k, v]) => (
              <button key={k || 'all'} className={cx('pill', country === k && 'on')} onClick={() => setCountry(k)}>
                {v}
              </button>
            ))}
          </div>
        )}
        {!q.trim() && (
          <div className="pill-group">
            {SORTS.map(([k, v]) => (
              <button key={k} className={cx('pill', sort === k && 'on')} onClick={() => setSort(k)}>
                {v}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={cx('filters glass', showFilters && 'open')}>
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
      {loading && !shown.length && <SkeletonCards count={18} />}
      {!loading && !hasNext && !shown.length && !error && <div className="center-pad muted">No results.</div>}
      {!loading && extras.length > 0 && <MoreTitles items={extras} />}
      {q.trim().length >= 2 &&
        (filtersOn ? (
          <div className="muted small pad">Results from your sources are hidden while filters are on (sources don't say a title's genre, format or year).</div>
        ) : (
          <SourceMatches query={q.trim()} kind={kind} />
        ))}
      <div ref={more} className="load-sentinel">{loading && shown.length > 0 && <Spinner />}</div>
    </div>
  );
}

/** The same search on the user's installed sources, for titles AniList doesn't list (or lists under another name). */
const MAX_SOURCES = 10;
function SourceMatches({ query, kind }: { query: string; kind: MediaKind }) {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const sources = usableExtensions(installed, showAdult, kind).slice(0, MAX_SOURCES);
  const [settled, setSettled] = useState('');
  const [found, setFound] = useState<Record<string, ExtSearchItem[] | null>>({});
  useEffect(() => {
    const t = setTimeout(() => setSettled(query), 450);
    return () => clearTimeout(t);
  }, [query]);
  const ids = sources.map((s) => s.id).join();
  useEffect(() => {
    if (!settled || !sources.length) return;
    let alive = true;
    setFound(Object.fromEntries(sources.map((s) => [s.id, null])));
    for (const s of sources) {
      searchSourcePage(s.id, settled, 1).then(
        (r) => alive && setFound((f) => ({ ...f, [s.id]: r.items.filter((i) => showAdult || !i.nsfw) })),
        () => alive && setFound((f) => ({ ...f, [s.id]: [] })),
      );
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled, ids, showAdult]);
  if (!sources.length || !settled) return null;
  const pending = sources.filter((s) => found[s.id] === null).length;
  const withHits = sources.filter((s) => found[s.id]?.length);
  return (
    <section className="source-matches">
      <div className="row-head">
        <h2>
          Found on your sources{' '}
          {pending > 0 && (
            <span className="muted small">
              searching {pending} of {sources.length}…
            </span>
          )}
        </h2>
        <button className="btn sm glass" onClick={() => navigate({ name: 'source', extId: '*', q: settled })}>
          Search all sources
        </button>
      </div>
      {!pending && !withHits.length && <div className="muted small pad">None of your sources found “{settled}”.</div>}
      {withHits.map((s) => (
        <section key={s.id} className="row">
          <div className="row-head">
            <h3>{s.name}</h3>
            <button className="btn sm glass" onClick={() => navigate({ name: 'source', extId: s.id, q: settled })}>
              More
            </button>
          </div>
          <RowScroller>
            {found[s.id]!.slice(0, 20).map((it) => (
              <SourceCard key={it.id} item={it} extId={s.id} />
            ))}
          </RowScroller>
        </section>
      ))}
    </section>
  );
}

/** Titles found on MyAnimeList or MangaDex that AniList doesn't list: opening one searches your sources for it. */
function MoreTitles({ items }: { items: CatalogTitle[] }) {
  return (
    <section className="row more-titles">
      <div className="row-head">
        <h2>
          More titles <span className="muted small">from MyAnimeList and MangaDex</span>
        </h2>
      </div>
      <RowScroller>
        {items.map((t) => (
          <button key={t.key} className="card catalog-card" onClick={() => navigate({ name: 'source', extId: '*', q: t.title })} title={`Find “${t.title}” on your sources`}>
            <div className="card-img">
              {t.cover ? <img src={t.cover} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <div className="catalog-empty">{t.title.slice(0, 1)}</div>}
              {t.type && <span className="chip badge">{t.type}</span>}
            </div>
            <div className="card-title">{t.title}</div>
            <div className="card-sub muted small">
              {[t.year, t.from].filter(Boolean).join(' · ')}
            </div>
          </button>
        ))}
      </RowScroller>
    </section>
  );
}
