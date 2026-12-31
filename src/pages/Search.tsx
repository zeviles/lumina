import { fitsLang } from '../lib/lang';
import { SourceImg } from '../components/Cover';
import { useEffect, useRef, useState } from 'react';
import { RowScroller } from '../components/Row';
import { ADULT_GENRES, browse, currentSeason, FORMAT_LABEL, GENRES, MANGA_FORMAT_LABEL, THEMES, titleOf, visible, type BrowseOptions, type Media } from '../lib/anilist';
import { AnimeCard, SourceCard } from '../components/AnimeCard';
import { Cover } from '../components/Cover';
import { knownMatches, rankByTitle, searchSourceLoose, seenMatches, smartBrowse } from '../lib/smartSearch';
import { usableExtensions } from '../lib/extensions';
import { navigate, useKept } from '../nav';
import type { ExtSearchItem } from '../types';
import { ErrorBox, Segmented, SkeletonCards, Spinner } from '../components/ui';
import { IGrid, IMenu, IShuffle, ISearch, ISliders, IStar, IX } from '../components/icons';
import { cx } from '../lib/util';
import { coverSteps, slowLine, warmBanners } from '../lib/images';
import { getState, updateSettings, useAppState, type MediaKind } from '../state';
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
const SEASONS = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
const SCORES = [60, 70, 80, 90];
const STATUSES = (manga: boolean): [string, string][] => [
  ['RELEASING', manga ? 'Publishing' : 'Airing'],
  ['FINISHED', 'Finished'],
  ['NOT_YET_RELEASED', 'Upcoming'],
  ['HIATUS', 'On hiatus'],
  ['CANCELLED', 'Cancelled'],
];
const NONE: string[] = [];
const cap = (s: string) => s[0] + s.slice(1).toLowerCase();

/** The list with a fresh first page: its titles first, then the rest of what was already loaded. */
function mergeFresh(shown: Media[], fresh: Media[]): Media[] {
  if (shown.length <= fresh.length) return fresh;
  const ids = new Set(fresh.map((m) => m.id));
  return [...fresh, ...shown.slice(fresh.length).filter((m) => !ids.has(m.id))];
}

const keptChoice = (key: string, initial: string): string => {
  try {
    return JSON.parse(localStorage.getItem('lumina.ui.' + key) ?? 'null') ?? initial;
  } catch {
    return initial;
  }
};
/** Loads Discover's first page ahead of time, so it's there when you open it. */
export function warmDiscover() {
  const { showAdult, kind } = getState().settings;
  const adult = showAdult ? (keptChoice('discover.adult', 'safe') as 'safe' | 'all' | 'only') : 'safe';
  void browse({ kind, sort: keptChoice('discover.sort', 'POPULARITY_DESC'), released: keptChoice('discover.sort', '') === 'START_DATE_DESC', adult, country: kind === 'manga' ? keptChoice('discover.country', '') : '' }).then(
    // The first covers too, unless that would get in the way on a slow connection.
    (p) => !slowLine() && p.media.filter(visible).slice(0, 18).forEach((m) => (new Image().src = coverSteps(m.coverImage.extraLarge ?? '', 100)[0] ?? '')),
    () => {},
  );
}

export function Search({ initialQuery = '', initialGenre = '' }: { initialQuery?: string; initialGenre?: string }) {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const kind = useAppState((s) => s.settings.kind);
  const loggedIn = useAppState((s) => !!s.auth);
  useAppState((s) => s.settings.blockedTags);
  // Kept while you can come back here: opening a title and going back leaves your filters and results as they were.
  const [q, setQ] = useKept('q', initialQuery);
  const [genres, setGenres] = useKept<string[]>('genres', initialGenre ? [initialGenre] : NONE);
  const [notGenres, setNotGenres] = useKept<string[]>('notGenres', NONE);
  const [tags, setTags] = useKept<string[]>('tags', NONE);
  const [notTags, setNotTags] = useKept<string[]>('notTags', NONE);
  const [format, setFormat] = useKept('format', '');
  const [season, setSeason] = useKept('season', '');
  const [year, setYear] = useKept('year', '');
  const [status, setStatus] = useKept('status', '');
  const [minScore, setMinScore] = useKept('minScore', 0);
  const [notOnList, setNotOnList] = usePersisted<boolean>('discover.notOnList', false);
  const [country, setCountry] = usePersisted<string>('discover.country', '');
  const [view, setView] = usePersisted<'grid' | 'list'>('discover.view', 'grid');
  const more = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [sort, setSort] = usePersisted<string>('discover.sort', 'POPULARITY_DESC');
  const [showFilters, setShowFilters] = useKept('open', false);
  const [adult, setAdult] = usePersisted<'safe' | 'all' | 'only'>('discover.adult', 'safe');
  const [results, setResults] = useKept<Media[]>('results', []);
  const [extras, setExtras] = useKept<CatalogTitle[]>('extras', []);
  const [page, setPage] = useKept('page', 1);
  const [hasNext, setHasNext] = useKept('hasNext', false);
  /** What was asked for the titles on screen, and when the whole answer was in. */
  const [shownFor, setShownFor] = useKept('shownFor', '');
  const [loaded, setLoaded] = useKept('loaded', { key: '', at: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const reqId = useRef(0);
  /** The request that started the list on screen (its later pages have their own). */
  const listId = useRef(0);

  useEffect(() => {
    if (!showAdult) setAdult('safe');
  }, [showAdult]);
  // "/" jumps to the search box.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key !== '/' || e.ctrlKey || e.metaKey || /input|textarea|select/i.test(t.tagName) || t.isContentEditable) return;
      e.preventDefault();
      input.current?.focus();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  const manga = kind === 'manga';
  // Your list is only known to searches that go out with your login, which 18+ ones don't.
  const hideMine = loggedIn && notOnList && adult === 'safe';
  const asked = JSON.stringify([q.trim(), genres, notGenres, tags, notTags, format, season, year, status, minScore, hideMine, sort, adult, showAdult, kind, manga ? country : '']);
  const optionsFor = (p: number): BrowseOptions => ({
    kind,
    search: q.trim(),
    genres,
    excludeGenres: notGenres,
    tags,
    excludeTags: notTags,
    format,
    season: manga ? '' : season,
    seasonYear: year && !manga ? Number(year) : undefined,
    startYear: year && manga ? Number(year) : undefined,
    // "Newest" is what came out last, not titles announced for next year.
    released: !q.trim() && sort === 'START_DATE_DESC',
    status,
    minScore: minScore || undefined,
    notOnList: hideMine,
    country: kind === 'manga' ? country : '',
    sort: q.trim() ? 'SEARCH_MATCH' : sort,
    adult,
    page: p,
  });
  const run = (p: number) => {
    const id = ++reqId.current;
    if (p === 1) listId.current = id;
    setLoading(true);
    setError('');
    const o = optionsFor(p);
    // AniList takes its time (or a break): what this device already knows that fits, meanwhile.
    if (p === 1 && !o.search)
      setTimeout(() => {
        const known = id === reqId.current && !settled ? knownMatches(o) : [];
        if (!known.length) return;
        setResults(known);
        setHasNext(false);
        setShownFor(asked);
      }, 900);
    let settled = false;
    smartBrowse(o, (r) => {
      // AniList's answer, shown at once while the other catalogues are still looking.
      // Without a search: the fresh page, after the saved one was already up (later pages stay in place).
      if (p !== 1 || (q.trim() ? id !== reqId.current : id !== listId.current)) return;
      setResults((prev) => (q.trim() ? r.media : mergeFresh(prev, r.media)));
      setShownFor(asked);
      if (q.trim()) setExtras([]);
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
        if (p !== 1) return;
        setExtras(q.trim() ? r.extras ?? [] : []);
        setShownFor(asked);
        setLoaded({ key: asked, at: Date.now() });
      })
      .catch((e) => id === reqId.current && setError(e.message))
      .finally(() => {
        settled = true;
        if (id === reqId.current) setLoading(false);
      });
  };

  useEffect(() => {
    // Back on this page (or a filter put on and off again): what's here is the answer already.
    if (loaded.key === asked && shownFor === asked && Date.now() - loaded.at < 10 * 60_000) {
      reqId.current++;
      setLoading(false);
      setError('');
      return;
    }
    // What Lumina has seen before is there with the letter just typed, pictures and all.
    if (q.trim().length >= 3) {
      const known = seenMatches(optionsFor(1));
      if (known.length) {
        reqId.current++;
        setResults(known);
        setExtras([]);
        setHasNext(false);
        setShownFor(asked);
      }
    }
    // Several chips in a row are one question: AniList takes 30 a minute.
    const t = setTimeout(() => run(1), shownFor || q ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  // The banners of the first ones come along, so a title opens with its banner there.
  const heads = results.slice(0, 6).map((m) => m.id).join();
  useEffect(() => {
    if (results.length) void warmBanners(results);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heads]);
  /** The titles on screen still belong to the filters from before. */
  const updating = shownFor !== asked && !error;

  // Endless results: the next page loads as you near the bottom (no "Load more").
  const next = useRef(() => {});
  next.current = () => {
    if (!loading && hasNext && !error && !updating) run(page + 1);
  };
  useEffect(() => {
    const el = more.current;
    if (!el) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && next.current(), { rootMargin: '1500px 0px' });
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
      if (el.getBoundingClientRect().top < window.innerHeight + 1500) next.current();
    }, 150);
    return () => clearTimeout(t);
  }, [loading, hasNext, error, results]);

  /** Everything that narrows the results, the remembered choices (origin, 18+ only) included. */
  const reset = () => {
    setGenres([]);
    setNotGenres([]);
    setTags([]);
    setNotTags([]);
    setFormat('');
    setSeason('');
    setYear('');
    setStatus('');
    setMinScore(0);
    setNotOnList(false);
    setCountry('');
    if (adult === 'only') setAdult('safe');
  };
  /** Genre and theme chips: off → include → exclude → off. */
  const cycle = (g: string, on: string[], setOn: (v: string[]) => void, not: string[], setNot: (v: string[]) => void) => {
    if (on.includes(g)) {
      setOn(on.filter((x) => x !== g));
      setNot([...not, g]);
    } else if (not.includes(g)) setNot(not.filter((x) => x !== g));
    else {
      setOn([...on, g]);
      // An 18+ genre finds nothing among safe titles.
      if (ADULT_GENRES.includes(g) && adult === 'safe') setAdult('all');
    }
  };
  const thisSeason = currentSeason();
  const isThisSeason = season === thisSeason.season && year === String(thisSeason.year);

  const formats = manga ? MANGA_FORMAT_LABEL : FORMAT_LABEL;
  const years = Array.from({ length: thisSeason.year + 2 - 1940 }, (_, i) => thisSeason.year + 1 - i);
  const allGenres = showAdult ? [...GENRES, ...ADULT_GENRES] : GENRES;
  // What's narrowing the results, as removable chips.
  const chips: { key: string; label: string; off: () => void; neg?: boolean }[] = [
    ...genres.map((g) => ({ key: 'g' + g, label: g, off: () => setGenres(genres.filter((x) => x !== g)) })),
    ...tags.map((g) => ({ key: 't' + g, label: g, off: () => setTags(tags.filter((x) => x !== g)) })),
    ...notTags.map((g) => ({ key: 'nt' + g, label: `No ${g}`, neg: true, off: () => setNotTags(notTags.filter((x) => x !== g)) })),
    ...notGenres.map((g) => ({ key: 'n' + g, label: `No ${g}`, neg: true, off: () => setNotGenres(notGenres.filter((x) => x !== g)) })),
    ...(format ? [{ key: 'f', label: (formats as Record<string, string>)[format] ?? format, off: () => setFormat('') }] : []),
    ...(status ? [{ key: 's', label: STATUSES(manga).find(([k]) => k === status)?.[1] ?? status, off: () => setStatus('') }] : []),
    ...((season && !manga) || year
      ? [{ key: 'y', label: [season && !manga && cap(season), year].filter(Boolean).join(' '), off: () => (setSeason(''), setYear('')) }]
      : []),
    ...(minScore ? [{ key: 'sc', label: `${minScore}%+`, off: () => setMinScore(0) }] : []),
    ...(hideMine ? [{ key: 'l', label: 'Not on my list', off: () => setNotOnList(false) }] : []),
    // These two are remembered between visits, so they must be seen: "Manga" alone hides every manhwa.
    ...(manga && country ? [{ key: 'c', label: `${ORIGINS.find(([k]) => k === country)?.[1] ?? country} only`, off: () => setCountry('') }] : []),
    ...(showAdult && adult === 'only' ? [{ key: 'a', label: '18+ only', off: () => setAdult('safe') }] : []),
  ];
  const filtersOn = chips.length > 0;
  const shown = (error && shownFor !== asked ? [] : results).filter((m) => visible(m) && (!manga || !country || !m.countryOfOrigin || m.countryOfOrigin === country));
  const sortLabel = SORTS.find(([k]) => k === sort)?.[1] ?? 'Popular';
  const noun = manga ? (country === 'KR' ? 'manhwa' : country === 'CN' ? 'manhua' : 'manga') : 'anime';
  const heading = q.trim() ? `Results for “${q.trim()}”` : `${sortLabel} ${noun}`;

  return (
    <div className="page discover">
      <div className="search-bar glass strong">
        <ISearch size={20} />
        <input
          ref={input}
          autoFocus
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={manga ? 'Search manga, manhwa, manhua…' : 'Search anime…'}
        />
        {q && (
          <button className="icon-btn" onClick={() => setQ('')} aria-label="Clear search">
            <IX size={16} />
          </button>
        )}
        <button className={cx('filters-btn', (showFilters || chips.length > 0) && 'on')} onClick={() => setShowFilters((x) => !x)} aria-expanded={showFilters}>
          <ISliders size={15} /> <span className="hide-sm">Filters</span>
          {chips.length > 0 && <span className="count">{chips.length}</span>}
        </button>
      </div>

      <div className="disc-bar">
        <Segmented<MediaKind>
          size="sm"
          value={kind}
          onChange={(k) => {
            setFormat('');
            setSeason('');
            updateSettings({ kind: k });
          }}
          options={[
            { value: 'anime', label: 'Anime' },
            { value: 'manga', label: 'Read' },
          ]}
        />
        {manga && (
          <div className="pill-group">
            {ORIGINS.map(([k, v]) => (
              <button key={k || 'all'} className={cx('pill', country === k && 'on')} onClick={() => setCountry(k)}>
                {v}
              </button>
            ))}
          </div>
        )}
        <div className="grow" />
        {!q.trim() && (
          <label className="sort-pick" title="Sort">
            <span className="muted">Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value)}>
              {SORTS.map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="view-pick" role="group" aria-label="View">
          <button className={cx('icon-btn', view === 'grid' && 'on')} onClick={() => setView('grid')} title="Covers" aria-pressed={view === 'grid'}>
            <IGrid size={16} />
          </button>
          <button className={cx('icon-btn', view === 'list' && 'on')} onClick={() => setView('list')} title="List" aria-pressed={view === 'list'}>
            <IMenu size={16} />
          </button>
        </div>
        <button
          className="icon-btn"
          disabled={shown.length < 2}
          title="Surprise me: open a random title from these results"
          onClick={() => navigate({ name: 'anime', id: shown[Math.floor(Math.random() * shown.length)].id })}
        >
          <IShuffle size={16} />
        </button>
      </div>

      {chips.length > 0 && (
        <div className="active-chips">
          {chips.map((c) => (
            <button key={c.key} className={cx('chip-x', c.neg && 'neg')} onClick={c.off} title="Remove">
              {c.label} <IX size={12} />
            </button>
          ))}
          <button className="link-btn" onClick={reset}>
            Clear all
          </button>
        </div>
      )}

      {showFilters && (
        <div className="disc-panel glass">
          <div className="fp-row">
            <div className="fp-label">
              Genres <span className="muted small">tap twice to exclude</span>
            </div>
            <div className="chip-cloud">
              {allGenres.map((g) => (
                <button key={g} className={cx('fchip', genres.includes(g) && 'on', notGenres.includes(g) && 'neg')} onClick={() => cycle(g, genres, setGenres, notGenres, setNotGenres)}>
                  {notGenres.includes(g) && '− '}
                  {g}
                </button>
              ))}
            </div>
          </div>
          <div className="fp-row">
            <div className="fp-label">Themes</div>
            <div className="chip-cloud">
              {[...new Set([...THEMES[kind], ...tags, ...notTags])].map((g) => (
                <button key={g} className={cx('fchip', tags.includes(g) && 'on', notTags.includes(g) && 'neg')} onClick={() => cycle(g, tags, setTags, notTags, setNotTags)}>
                  {notTags.includes(g) && '− '}
                  {g}
                </button>
              ))}
            </div>
          </div>
          <div className="fp-row">
            <div className="fp-label">Format</div>
            <div className="chip-cloud">
              {Object.entries(formats).map(([k, v]) => (
                <button key={k} className={cx('fchip', format === k && 'on')} onClick={() => setFormat(format === k ? '' : k)}>
                  {v}
                </button>
              ))}
            </div>
          </div>
          <div className="fp-row">
            <div className="fp-label">Status</div>
            <div className="chip-cloud">
              {STATUSES(manga).map(([k, v]) => (
                <button key={k} className={cx('fchip', status === k && 'on')} onClick={() => setStatus(status === k ? '' : k)}>
                  {v}
                </button>
              ))}
            </div>
          </div>
          <div className="fp-row">
            <div className="fp-label">{manga ? 'Started in' : 'Season'}</div>
            <div className="chip-cloud">
              {!manga && (
                <>
                  <button
                    className={cx('fchip accent', isThisSeason && 'on')}
                    onClick={() => (isThisSeason ? (setSeason(''), setYear('')) : (setSeason(thisSeason.season), setYear(String(thisSeason.year))))}
                  >
                    This season
                  </button>
                  {SEASONS.map((s) => (
                    <button key={s} className={cx('fchip', season === s && 'on')} onClick={() => setSeason(season === s ? '' : s)}>
                      {cap(s)}
                    </button>
                  ))}
                </>
              )}
                <select className="fchip-select" value={year} onChange={(e) => setYear(e.target.value)} aria-label="Year">
                  <option value="">Any year</option>
                  {years.map((y) => (
                    <option key={y}>{y}</option>
                  ))}
                </select>
            </div>
          </div>
          <div className="fp-row">
            <div className="fp-label">Score</div>
            <div className="chip-cloud">
              <button className={cx('fchip', !minScore && 'on')} onClick={() => setMinScore(0)}>
                Any
              </button>
              {SCORES.map((s) => (
                <button key={s} className={cx('fchip', minScore === s && 'on')} onClick={() => setMinScore(minScore === s ? 0 : s)}>
                  <IStar size={11} /> {s}%+
                </button>
              ))}
            </div>
          </div>
          {(loggedIn || showAdult) && (
            <div className="fp-row">
              <div className="fp-label">More</div>
              <div className="chip-cloud">
                {loggedIn && adult === 'safe' && (
                  <button
                    className={cx('fchip', notOnList && 'on')}
                    onClick={() => setNotOnList(!notOnList)}
                  >
                    Hide titles on my list
                  </button>
                )}
                {showAdult && (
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
                )}
              </div>
            </div>
          )}
          <div className="fp-done">
            {filtersOn && (
              <button className="btn glass sm" onClick={reset}>
                Clear all
              </button>
            )}
            <button className="btn primary sm" onClick={() => setShowFilters(false)}>
              {updating || (loading && !shown.length) ? 'Searching…' : shown.length ? 'Show results' : 'No results: change a filter'}
            </button>
          </div>
        </div>
      )}

      <div className="results-head">
        <h2>{heading}</h2>
        {(updating || (loading && loaded.key !== asked)) && results.length > 0 && <Spinner size={18} />}
      </div>

      {error && <ErrorBox error={error} onRetry={() => run(1)} />}
      {view === 'grid' ? (
        <div className={cx('grid', updating && 'updating')}>
          {shown.map((m) => (
            <AnimeCard key={m.id} media={m} />
          ))}
        </div>
      ) : (
        <div className={cx('disc-list', updating && 'updating')}>
          {shown.map((m) => (
            <ListRow key={m.id} m={m} />
          ))}
        </div>
      )}
      {(loading || updating) && !shown.length && <SkeletonCards count={18} />}
      {!loading && !updating && !hasNext && !shown.length && !extras.length && !error && (
        <div className="center-pad muted">
          {filtersOn ? 'No results with these filters.' : 'No results.'}{' '}
          {filtersOn && (
            <button className="link-btn" onClick={reset}>
              Clear filters
            </button>
          )}
        </div>
      )}
      {!loading && !updating && extras.length > 0 && <MoreTitles items={extras} />}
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

/** One title in the compact list view: cover, name, the key facts and score at a glance. */
function ListRow({ m }: { m: Media }) {
  const manga = m.type === 'MANGA';
  const count = manga ? m.chapters : m.episodes;
  const facts = [
    m.format && ((manga ? MANGA_FORMAT_LABEL : FORMAT_LABEL) as Record<string, string>)[m.format],
    m.seasonYear ?? undefined,
    count ? `${count} ${manga ? 'ch' : 'ep'}` : undefined,
    m.liveStatus === 'HIATUS' ? 'On hiatus' : m.status === 'RELEASING' ? (manga ? 'Publishing' : 'Airing') : m.status === 'NOT_YET_RELEASED' ? 'Upcoming' : undefined,
  ].filter(Boolean);
  const entry = m.mediaListEntry;
  return (
    <button className="disc-row" onClick={() => navigate({ name: 'anime', id: m.id })}>
      <Cover media={m} wide={60} />
      <div className="dr-main">
        <div className="dr-title">{titleOf(m)}</div>
        <div className="dr-facts muted small">{facts.join(' · ')}</div>
        <div className="dr-genres">
          {(m.genres ?? []).slice(0, 3).map((g) => (
            <span key={g} className="chip">
              {g}
            </span>
          ))}
          {entry && <span className="chip on-list">On your list</span>}
        </div>
      </div>
      {m.averageScore ? (
        <div className="dr-score">
          <IStar size={12} /> {m.averageScore}%
        </div>
      ) : null}
    </button>
  );
}

/** The same search on the user's installed sources, for titles AniList doesn't list (or lists under another name). */
const MAX_SOURCES = 10;
function SourceMatches({ query, kind }: { query: string; kind: MediaKind }) {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const sources = usableExtensions(installed, showAdult, kind).sort((a, b) => fitsLang(a.lang) - fitsLang(b.lang)).slice(0, MAX_SOURCES);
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
      searchSourceLoose(s.id, settled).then(
        (items) => alive && setFound((f) => ({ ...f, [s.id]: rankByTitle(settled, items.filter((i) => showAdult || !i.nsfw)) })),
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
          More titles <span className="muted small">from MyAnimeList, Shikimori and MangaDex</span>
        </h2>
      </div>
      <RowScroller>
        {items.map((t) => (
          <button key={t.key} className="card catalog-card" onClick={() => navigate({ name: 'source', extId: '*', q: t.title })} title={`Find “${t.title}” on your sources`}>
            <div className="card-img">
              <SourceImg src={t.cover} none={<div className="catalog-empty">{t.title.slice(0, 1)}</div>} />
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
