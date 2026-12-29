// Mihon-style source browsing: pick a source, browse its Popular / Latest / Search, open a title.
import { fitsLang } from '../lib/lang';
import { slowLine } from '../lib/images';
import { useEffect, useMemo, useRef, useState } from 'react';
import { RowScroller } from '../components/Row';
import {
  cacheKeys,
  clearSourceDown,
  extMethods,
  latestPage,
  passesAdult,
  peekSaved,
  popularPage,
  searchSourcePage,
  sourceDetails,
  sourceFilters,
  supports,
  usableExtensions,
  type AdultFilter,
} from '../lib/extensions';
import { searchMedia, titleOf, visible, formatLabel, type Media } from '../lib/anilist';
import { addToLibrary, removeFromLibrary, srcKey } from '../lib/library';
import { toast } from '../lib/toast';
import { cleanSourceDescription, cx } from '../lib/util';
import { navigate, openBrowser, useKept } from '../nav';
import { getState, setState, sourceMediaId, updateSettings, useAppState, watchedUpTo } from '../state';
import type { ExtDetails, ExtFilter, ExtMeta, ExtPage, ExtSearchItem } from '../types';
import { SourceCard } from '../components/AnimeCard';
import { Banner, SourceImg } from '../components/Cover';
import { SourceIcon, extIconCandidates } from '../components/SourceIcon';
import { availableMap, useRepoData } from '../lib/repos';
import { ChapterList, EpisodeList } from '../components/Units';
import { Empty, ErrorBox, Modal, Segmented, SkeletonCards, Spinner, Toggle } from '../components/ui';
import { ReplaceSource } from '../components/ReplaceSource';
import { openSourceSite } from '../lib/siteBrowser';
import { IMore, ICompass, IGlobe, ILibrary, ILink, IPuzzle, ISearch, IShield, ISliders } from '../components/icons';
import { TitleMenu } from '../components/TitleMenu';
import { setShowAdult } from '../lib/pin';

/** All / General / 18+ switch for the Sources pages. While 18+ is off only general things show. */
export function AdultFilterBar({ counts }: { counts?: { safe: number; adult: number } }) {
  const showAdult = useAppState((s) => s.settings.showAdult);
  const filter = useAppState((s) => s.settings.sourceAdultFilter ?? 'all');
  if (!showAdult)
    return counts && counts.adult > 0 ? (
      <div className="adult-gate glass small">
        <span>
          <IShield size={14} /> {counts.adult} 18+ source{counts.adult > 1 ? 's' : ''} hidden
        </span>
        <button className="btn sm glass" onClick={() => void setShowAdult(true)}>
          Show 18+
        </button>
      </div>
    ) : null;
  return (
    <Segmented<AdultFilter>
      size="sm"
      value={filter}
      onChange={(v) => updateSettings({ sourceAdultFilter: v })}
      options={[
        { value: 'all', label: counts ? `All (${counts.safe + counts.adult})` : 'All' },
        { value: 'safe', label: counts ? `General (${counts.safe})` : 'General' },
        { value: 'adult', label: counts ? `18+ (${counts.adult})` : '18+' },
      ]}
    />
  );
}
/** A source's titles count as 18+ when the title says so or the whole source is an 18+ one. */
const markAdult = (items: ExtSearchItem[], meta?: ExtMeta) => (meta?.nsfw ? items.map((i) => (i.nsfw ? i : { ...i, nsfw: true })) : items);
/** Runs `fn` over `items`, `n` at a time: on a slow connection a few requests at once beat all of them. */
async function inParallel<T>(items: T[], n: number, fn: (x: T) => Promise<unknown>) {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) await fn(items[i++]);
    }),
  );
}

const TYPE_LABEL = { anime: 'Anime', manga: 'Manga', multi: 'Anime + Manga' } as const;

export function Browse() {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  useAppState((s) => s.disabledExts);
  useAppState((s) => s.offHere);
  const [q, setQ] = useState('');
  const filter = useAppState((s) => s.settings.sourceAdultFilter ?? 'all');
  const all = usableExtensions(installed, true);
  const counts = { safe: all.filter((s) => !s.nsfw).length, adult: all.filter((s) => s.nsfw).length };
  const sources = usableExtensions(installed, showAdult).filter((s) => passesAdult(s.nsfw, showAdult, filter));
  const repoData = useRepoData();
  const available = useMemo(() => availableMap(repoData), [repoData]);
  const groups: [string, ExtMeta[]][] = [
    ['Anime', sources.filter((s) => supports(s, 'anime'))],
    ['Manga', sources.filter((s) => supports(s, 'manga'))],
  ];

  if (!all.length)
    return (
      <Empty title="No sources yet" icon={<ICompass size={34} />}>
        Install extensions from a repository to browse their catalogs.
        <div style={{ marginTop: 16 }}>
          <button className="btn primary" onClick={() => navigate({ name: 'extensions' })}>
            Open Extensions
          </button>{' '}
          <button className="btn glass" onClick={() => openBrowser()}>
            <IGlobe size={15} /> Free anime sites
          </button>
        </div>
      </Empty>
    );

  return (
    <div className="page">
      <div className="page-head">
        <h1>Sources</h1>
        <div className="row-actions">
          <button className="btn sm glass" onClick={() => openBrowser()} title="Free anime sites, your sources' sites, or any address, inside Lumina">
            <IGlobe size={15} /> Free sites & browser
          </button>
          <button className="btn sm glass" onClick={() => navigate({ name: 'extensions' })} title="Install more sources from your repositories">
            <IPuzzle size={15} /> Get more
          </button>
        </div>
      </div>
      <form
        className="search-bar glass strong"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) navigate({ name: 'source', extId: '*', q: q.trim() });
        }}
      >
        <ISearch size={20} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search all sources…" />
      </form>
      <div className="ext-toolbar">
        <AdultFilterBar counts={counts} />
      </div>
      {!sources.length && <div className="center-pad muted">{filter === 'adult' ? 'No 18+ sources installed.' : 'No sources match this filter.'}</div>}
      {groups.map(([label, list]) =>
        list.length ? (
          <section key={label}>
            <h3 className="group-head">
              {label} <span className="count">{list.length}</span>
            </h3>
            <div className="ext-list">
              {list.map((s) => (
                <button key={s.id} className="ext-item glass source-row" onClick={() => navigate({ name: 'source', extId: s.id })}>
                  <SourceIcon className="ext-icon" name={s.name} candidates={extIconCandidates(s, available.get(s.id))} />
                  <div className="ext-body">
                    <div className="ext-name">
                      {s.name}
                      {s.nsfw && <span className="chip adult inline">18+</span>}
                    </div>
                    <div className="muted small">
                      {TYPE_LABEL[s.type ?? 'anime']} · {s.lang.toUpperCase()}
                    </div>
                  </div>
                  <span className="btn sm glass">Browse</span>
                </button>
              ))}
            </div>
          </section>
        ) : null,
      )}
    </div>
  );
}

type Mode = 'popular' | 'latest' | 'search';

/** One source's catalog, or a search across all sources when extId is '*'. */
export function SourceCatalog({ extId, initialQuery = '' }: { extId: string; initialQuery?: string }) {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  if (extId === '*') return <GlobalSearch query={initialQuery} sources={usableExtensions(installed, showAdult)} />;
  const meta = installed[extId];
  if (!meta) return <ErrorBox error="That source isn't installed anymore." />;
  return <Catalog key={extId} meta={meta} initialQuery={initialQuery} />;
}

function Catalog({ meta, initialQuery }: { meta: ExtMeta; initialQuery: string }) {
  const [methods, setMethods] = useState<string[] | null>(null);
  const [mode, setMode] = useKept<Mode>('mode', initialQuery ? 'search' : 'popular');
  const [q, setQ] = useKept('q', initialQuery);
  const [submitted, setSubmitted] = useKept('submitted', initialQuery);
  const [filters, setFilters] = useKept<ExtFilter[]>('filters', []);
  const [fv, setFv] = useKept<Record<string, unknown>>('fv', {});
  const [open, setOpen] = useKept('open', false);
  /** The same choices a moment later: a text filter doesn't ask the site at every letter. */
  const [asked, setAsked] = useKept('asked', fv);
  useEffect(() => {
    if (asked === fv) return;
    const t = setTimeout(() => setAsked(fv), 450);
    return () => clearTimeout(t);
  }, [fv, asked]);
  /** Sets a filter, or takes it off when it is what the source starts with. */
  const pick = (f: ExtFilter, v: string | boolean) => {
    const next = { ...fv };
    if (v === (f.default ?? (f.type === 'toggle' ? false : f.type === 'text' ? '' : f.options?.[0]?.value ?? ''))) delete next[f.key];
    else next[f.key] = v;
    setFv(next);
    setMode('search');
  };
  const picked = Object.keys(fv).length;
  const [items, setItems] = useKept<ExtSearchItem[]>('items', []);
  const [page, setPage] = useKept('page', 1);
  const [hasNext, setHasNext] = useKept('hasNext', false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [visits, setVisits] = useState(0);
  const [replacing, setReplacing] = useState(false);
  const [loaded, setLoaded] = useKept('loaded', '');
  const req = useRef(0);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const adultFilter = useAppState((s) => s.settings.sourceAdultFilter ?? 'all');

  const chosen = useRef(false);
  chosen.current = picked > 0;
  useEffect(() => {
    void extMethods(meta).then((m) => {
      setMethods(m);
      setMode((now) => (now === 'popular' && !m.includes('getPopular') ? (m.includes('getLatest') ? 'latest' : 'search') : now));
    });
    let alive = true;
    void sourceFilters(meta.id).then((f) => alive && f.length && setFilters(f));
    // Asked again once the source had time to fetch its genres. Not after you chose something: the list may have moved.
    const t = setTimeout(() => {
      if (chosen.current) return;
      void sourceFilters(meta.id, true).then((f) => alive && !chosen.current && f.length && setFilters(f));
    }, 5000);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [meta]);

  const want = JSON.stringify([mode, mode === 'search' ? [submitted, asked] : '', visits]);
  const load = (p: number) => {
    const id = ++req.current;
    setLoading(true);
    setError('');
    // Page 1 of Popular / Latest: show last time's page at once; the fresh one replaces it.
    if (p === 1 && mode === 'search') setItems([]);
    if (p === 1 && mode !== 'search') {
      const old = peekSaved<ExtPage>(mode === 'popular' ? cacheKeys.popular(meta.id, 1) : cacheKeys.latest(meta.id, 1));
      setItems(old?.items ?? []);
    }
    const call =
      mode === 'popular' ? popularPage(meta.id, p) : mode === 'latest' ? latestPage(meta.id, p) : searchSourcePage(meta.id, submitted, p, asked);
    call
      .then((r) => {
        if (id !== req.current) return;
        setItems((prev) => (p === 1 ? r.items : [...prev, ...r.items.filter((x) => !prev.some((y) => y.id === x.id))]));
        setHasNext(r.hasNextPage);
        setPage(p);
        setLoaded(want);
      })
      .catch((e) => id === req.current && setError(e.message))
      .finally(() => id === req.current && setLoading(false));
  };

  useEffect(() => {
    if (!methods) return;
    if (mode === 'search' && !submitted && !Object.keys(asked).length) {
      req.current++;
      setLoading(false);
      setItems([]);
      setHasNext(false);
      return;
    }
    if (loaded === want && items.length) return; // back on this page: it's all still here
    load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods, mode, submitted, asked, visits]);

  // The site may work after a visit (a check, a login): load the list again.
  const visit = () => void openSourceSite(meta, () => setVisits((n) => n + 1));

  // Infinite scroll
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver((es) => {
      if (es[0].isIntersecting && hasNext && !loading && !error && loaded === want) load(page + 1);
    });
    io.observe(el);
    return () => io.disconnect();
  });

  const opts = [
    methods?.includes('getPopular') && { value: 'popular' as Mode, label: 'Popular' },
    methods?.includes('getLatest') && { value: 'latest' as Mode, label: 'Latest' },
    { value: 'search' as Mode, label: 'Search' },
  ].filter(Boolean) as { value: Mode; label: string }[];
  const marked = useMemo(() => markAdult(items, meta), [items, meta]);
  // An 18+ source's own page has no General / 18+ switch, so a saved "General" choice mustn't empty it.
  const shown = marked.filter((i) => passesAdult(i.nsfw, showAdult, meta.nsfw ? 'all' : adultFilter));
  const hiddenAdult = marked.length - shown.length;

  return (
    <div className="page">
      <div className="page-head">
        <h1>{meta.name}</h1>
        <span className="muted small">
          {TYPE_LABEL[meta.type ?? 'anime']} · {meta.lang.toUpperCase()}
          {meta.nsfw && <span className="chip adult inline">18+</span>}
        </span>
        <div className="row-actions">
          <button className="btn sm glass" onClick={visit} title="Open its site inside Lumina">
            <IGlobe size={15} /> Open site
          </button>
        </div>
      </div>
      <div className="ext-toolbar">
        <Segmented<Mode> value={mode} onChange={setMode} options={opts} />
        {!meta.nsfw && <AdultFilterBar />}
        <form
          className="inline-form grow"
          onSubmit={(e) => {
            e.preventDefault();
            setMode('search');
            setSubmitted(q.trim());
          }}
        >
          <input className="input glass" placeholder={`Search ${meta.name}…`} value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn primary">Search</button>
        </form>
      </div>
      {filters.length > 0 && (
        <div className="row-actions src-filters-head">
          <button className={cx('btn sm', open || picked ? 'primary' : 'glass')} onClick={() => setOpen(!open)} aria-expanded={open}>
            <ISliders size={14} /> Filters{picked > 0 && ` (${picked})`}
          </button>
          {picked > 0 && (
            <button className="btn sm glass" onClick={() => setFv({})}>
              Clear filters
            </button>
          )}
        </div>
      )}
      {open && filters.length > 0 && (
        <div className="filters glass">
          {filters.map((f) => (
            <label key={f.key}>
              {f.label}
              {f.type === 'select' ? (
                <select value={String(fv[f.key] ?? f.default ?? f.options?.[0]?.value ?? '')} onChange={(e) => pick(f, e.target.value)}>
                  {(f.options ?? []).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : f.type === 'toggle' ? (
                <Toggle checked={!!(fv[f.key] ?? f.default)} onChange={(v) => pick(f, v)} />
              ) : (
                <input className="input glass" value={String(fv[f.key] ?? f.default ?? '')} onChange={(e) => pick(f, e.target.value)} />
              )}
            </label>
          ))}
        </div>
      )}
      {error && (
        <ErrorBox
          error={error}
          onRetry={() => {
            clearSourceDown(meta.id, error);
            load(loaded === want ? page + 1 : 1);
          }}
          onSite={visit}
          onReplace={() => setReplacing(true)}
        />
      )}
      {replacing && <ReplaceSource source={meta} onClose={() => setReplacing(false)} />}
      {!loading && hiddenAdult > 0 && !shown.length && (
        <div className="center-pad muted small">
          {hiddenAdult} title{hiddenAdult > 1 ? 's' : ''} hidden by the 18+ filter.
        </div>
      )}
      <div className="grid">
        {shown.map((it) => (
          <SourceCard key={it.id} item={it} extId={meta.id} />
        ))}
      </div>
      <div ref={sentinel} />
      {loading && (shown.length ? <div className="center-pad"><Spinner /></div> : <SkeletonCards count={12} />)}
      {!loading && !shown.length && !error && !hiddenAdult && (
        <div className="center-pad muted">{mode === 'search' && !submitted && !picked ? 'Type something to search this source.' : 'Nothing found.'}</div>
      )}
    </div>
  );
}

function GlobalSearch({ query, sources }: { query: string; sources: ExtMeta[] }) {
  const [q, setQ] = useKept('q', query);
  const [submitted, setSubmitted] = useKept('submitted', query);
  const [done, setDone] = useKept('done', '');
  const [results, setResults] = useKept<Record<string, { items?: ExtSearchItem[]; error?: string }>>('results', {});
  const round = useRef(0);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const adultFilter = useAppState((s) => s.settings.sourceAdultFilter ?? 'all');
  // "18+" also searches general sources: their 18+ titles are kept, the rest filtered out below.
  const list = sources.filter((s) => adultFilter === 'adult' || passesAdult(s.nsfw, showAdult, adultFilter));
  const ids = list.map((s) => s.id).join();
  // Answers to the words before these are dropped: a slow source used to put them under the new search.
  const run = (s: ExtMeta, n = round.current) =>
    searchSourcePage(s.id, submitted, 1).then(
      (r) => n === round.current && setResults((prev) => ({ ...prev, [s.id]: { items: markAdult(r.items, s) } })),
      (e) => n === round.current && setResults((prev) => ({ ...prev, [s.id]: { error: e.message } })),
    );
  useEffect(() => {
    const want = `${submitted}|${ids}`;
    if (!submitted || (done === want && list.every((s) => results[s.id]))) return;
    const n = ++round.current;
    setDone(want);
    setResults({});
    // On a slow connection a few at a time: all at once made every one of them slow.
    void inParallel([...list].sort((a, b) => fitsLang(a.lang) - fitsLang(b.lang)), slowLine() ? 4 : 12, (s) => (n === round.current ? run(s, n) : Promise.resolve()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitted, ids]);
  return (
    <div className="page">
      <div className="page-head">
        <h1>Search all sources</h1>
      </div>
      <form
        className="search-bar glass strong"
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(q.trim());
        }}
      >
        <ISearch size={20} />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search all sources…" autoFocus />
      </form>
      <div className="ext-toolbar">
        <AdultFilterBar />
      </div>
      {list.map((s) => {
        const r = results[s.id];
        const items = (r?.items ?? []).filter((i) => passesAdult(i.nsfw, showAdult, adultFilter));
        return (
          <section key={s.id} className="row">
            <div className="row-head">
              <h2>
                {s.name} <span className="muted small">{TYPE_LABEL[s.type ?? 'anime']}</span>
              </h2>
              <button className="btn sm glass" onClick={() => navigate({ name: 'source', extId: s.id, q: submitted })}>
                More
              </button>
            </div>
            {!r ? (
              <div className="pad"><Spinner size={20} /></div>
            ) : r.error ? (
              <div className="small err-text pad">
                {r.error}{' '}
                <button
                  className="btn sm glass"
                  onClick={() => {
                    clearSourceDown(s.id, r.error);
                    setResults((prev) => {
                      const next = { ...prev };
                      delete next[s.id];
                      return next;
                    });
                    void run(s);
                  }}
                >
                  Retry
                </button>
              </div>
            ) : items.length ? (
              <RowScroller>
                {items.map((it) => (
                  <SourceCard key={it.id} item={it} extId={s.id} />
                ))}
              </RowScroller>
            ) : (
              <div className="muted small pad">No results.</div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/** AniList id this source title is linked to, if any. */
export function linkedMediaId(extId: string, itemId: string): number | null {
  for (const [k, m] of Object.entries(getState().mappings)) {
    if (m.extId === extId && m.itemId === itemId) return Number(k.split(':')[0]);
  }
  return null;
}

export function SourceItemPage({ extId, itemId, title, cover }: { extId: string; itemId: string; title?: string; cover?: string }) {
  const meta = useAppState((s) => s.installed[extId]);
  const lib = useAppState((s) => s.localLibrary);
  const readLocal = useAppState((s) => s.readLocal);
  const kindPref = useAppState((s) => s.settings.kind);
  useAppState((s) => s.mappings);
  // Shows what we had last time at once; the fresh details replace it.
  const [details, setDetails] = useState<ExtDetails | null>(() => {
    const old = peekSaved<ExtDetails>(cacheKeys.details(extId, itemId));
    return old ? { ...old, title: old.title || title || itemId, cover: old.cover || cover } : null;
  });
  const [error, setError] = useState('');
  const [linking, setLinking] = useState(false);
  const [descOpen, setDescOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const linked = linkedMediaId(extId, itemId);
  const description = useMemo(() => cleanSourceDescription(details?.description), [details?.description]);

  useEffect(() => {
    if (!meta) return;
    let alive = true;
    extMethods(meta).then((m) => {
      if (!m.includes('getDetails')) {
        if (alive) setDetails((d) => d ?? { id: itemId, title: title ?? itemId, cover });
        return;
      }
      sourceDetails(extId, itemId).then(
        (d) => alive && setDetails({ ...d, title: d?.title || title || itemId, cover: d?.cover || cover }),
        (e) => {
          if (!alive) return;
          setError(e.message);
          setDetails((d) => d ?? { id: itemId, title: title ?? itemId, cover });
        },
      );
    });
    return () => {
      alive = false;
    };
  }, [meta, extId, itemId, title, cover]);

  if (!meta) return <ErrorBox error="That source isn't installed anymore." />;
  if (!details) return <div className="center-fill"><Spinner /></div>;

  const kind: 'anime' | 'manga' = meta.type === 'manga' ? 'manga' : meta.type === 'multi' ? kindPref : 'anime';
  const mediaId = sourceMediaId(extId, itemId);
  const key = srcKey(extId, itemId);
  const inLib = !!lib[key];
  const t = {
    extId,
    itemId,
    mediaId,
    title: details.title,
    cover: details.cover,
    total: null,
    progress: kind === 'manga' ? readLocal[mediaId] ?? 0 : maxWatched(mediaId),
  };

  return (
    <div className="page anime">
      <div className="anime-banner">
        <Banner src={details.banner} cover={details.cover} headers={details.coverHeaders} />
      </div>
      <div className="anime-head glass strong">
        <SourceImg className="anime-cover" wide={230} src={details.cover} headers={details.coverHeaders} />
        <div className="anime-info">
          <div className="anime-top">
          <h1>{details.title}</h1>
          <div className="hero-meta">
            <span>{meta.name}</span>
            {details.status && <span>{details.status}</span>}
            {details.authors?.length ? <span>{details.authors.join(', ')}</span> : null}
            {details.studios?.length ? <span>{details.studios.join(', ')}</span> : null}
            {details.nsfw && <span className="chip adult inline">18+</span>}
          </div>
          </div>
          {details.genres?.length ? (
            <div className="genres">
              {details.genres.map((g) => (
                <span key={g} className="pill">
                  {g}
                </span>
              ))}
            </div>
          ) : null}
          {description && (
            <p className={cx('desc', descOpen && 'open')} onClick={() => setDescOpen(!descOpen)} title={descOpen ? undefined : 'Show more'}>
              {description}
            </p>
          )}
          {error && <div className="small err-text">Details: {error}</div>}
          <div className="anime-actions">
            {linked ? (
              <button className="btn primary" onClick={() => navigate({ name: 'anime', id: linked })}>
                <ILink size={16} /> Open AniList page (tracking)
              </button>
            ) : (
              <button className="btn primary" onClick={() => setLinking(true)}>
                <ILink size={16} /> Track on AniList
              </button>
            )}
            <button
              className={cx('btn glass', inLib && 'on')}
              onClick={() => {
                if (inLib) {
                  removeFromLibrary(key);
                  toast('Removed from library');
                } else {
                  addToLibrary({ key, kind, title: details.title, cover: details.cover, mediaId, extId, itemId, nsfw: details.nsfw || meta.nsfw });
                  toast('Added to library', 'success');
                }
              }}
            >
              <ILibrary size={16} /> {inLib ? 'In library' : 'Add to library'}
            </button>
            <button className="btn glass" onClick={() => setMenu(true)}>
              <IMore size={16} /> More
            </button>
            {menu && <TitleMenu t={{ key, kind, mediaId, title: details.title, cover: details.cover, extId, itemId, nsfw: details.nsfw || meta.nsfw }} onClose={() => setMenu(false)} />}
          </div>
        </div>
      </div>
      <section className="episodes glass">
        <div className="episodes-head">
          <h2>{kind === 'manga' ? 'Chapters' : 'Episodes'}</h2>
          <div className="spacer" />
          {linked && <span className="muted small">Progress syncs through the AniList page</span>}
        </div>
        {kind === 'manga' ? <ChapterList t={t} /> : <EpisodeList t={t} />}
      </section>
      {linking && (
        <LinkModal
          kind={kind}
          initial={details.title}
          onClose={() => setLinking(false)}
          onPick={(m) => {
            const s = getState();
            setState('mappings', { ...s.mappings, [`${m.id}:${extId}`]: { extId, itemId, title: details.title, by: 'you' } });
            setState('preferredSource', { ...s.preferredSource, [m.id]: extId });
            if (inLib) {
              removeFromLibrary(key);
              addToLibrary({ key: `al:${m.id}`, kind, title: titleOf(m), cover: m.coverImage.large ?? undefined, mediaId: m.id, status: m.status ?? undefined, nsfw: m.isAdult });
            }
            setLinking(false);
            toast(`Linked to ${titleOf(m)} on AniList`, 'success');
            navigate({ name: 'anime', id: m.id }, true);
          }}
        />
      )}
    </div>
  );
}

const maxWatched = (mediaId: number) => watchedUpTo(getState(), mediaId);

/** Search AniList and pick the matching title. */
export function LinkModal({ kind, initial, onPick, onClose }: { kind: 'anime' | 'manga'; initial: string; onPick: (m: Media) => void; onClose: () => void }) {
  const [q, setQ] = useState(initial);
  const [results, setResults] = useState<Media[] | null>(null);
  const [error, setError] = useState('');
  const turn = useRef(0);
  const run = (query: string) => {
    setResults(null);
    setError('');
    const mine = ++turn.current; // a slower, earlier search must not replace this one
    searchMedia(query, kind).then(
      (r) => mine === turn.current && setResults(r),
      (e) => mine === turn.current && setError(e.message),
    );
  };
  useEffect(() => run(initial), []); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = useMemo(() => (results ?? []).filter(visible), [results]);
  return (
    <Modal title="Link to AniList" onClose={onClose}>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          run(q);
        }}
      >
        <input className="input glass" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <button className="btn primary">Search</button>
      </form>
      {error && <ErrorBox error={error} />}
      {!results && !error && <div className="center-pad"><Spinner /></div>}
      {results && !shown.length && <div className="center-pad muted">No matches on AniList.</div>}
      <div className="match-results">
        {shown.map((m) => (
          <button key={m.id} className="match-item glass" onClick={() => onPick(m)}>
            <SourceImg src={m.coverImage.large} wide={44} />
            <span>
              {titleOf(m)}
              <span className="muted">
                {' '}
                · {[formatLabel(m.format), m.seasonYear].filter(Boolean).join(' · ')}
              </span>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
