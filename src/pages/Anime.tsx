import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  cleanDescription,
  deleteEntry,
  fetchMedia,
  formatLabel,
  isManga,
  saveEntry,
  statusLabel,
  titleOf,
  unitCount,
  visible,
  type FuzzyDate,
  type ListEntry,
  type ListStatus,
  type MediaDetail,
} from '../lib/anilist';
import { autoMatch, searchSource, usableExtensions } from '../lib/extensions';
import { addToLibrary, alKey, createCategory, removeFromLibrary, setEntryCategories } from '../lib/library';
import { toast } from '../lib/toast';
import { cap, cx, timeUntil } from '../lib/util';
import { navigate } from '../nav';
import { getState, setState, useAppState, type MediaKind } from '../state';
import type { ExtSearchItem } from '../types';
import { AnimeCard } from '../components/AnimeCard';
import { Row } from '../components/Row';
import { ChapterList, EpisodeList } from '../components/Units';
import { AudioToggle, ErrorBox, Modal, Spinner } from '../components/ui';
import { IFilm, ILibrary, IPuzzle, ISearch, IStar, ITag } from '../components/icons';

const STATUSES: ListStatus[] = ['CURRENT', 'PLANNING', 'COMPLETED', 'PAUSED', 'DROPPED', 'REPEATING'];

export function AnimePage({ id }: { id: number }) {
  const [media, setMedia] = useState<MediaDetail | null>(null);
  const [error, setError] = useState('');
  const [entry, setEntry] = useState<ListEntry | null>(null);
  const [showTrailer, setShowTrailer] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const auth = useAppState((s) => s.auth);
  const lib = useAppState((s) => s.localLibrary);
  const cats = useAppState((s) => s.entryCategories[alKey(id)]);
  const readLocal = useAppState((s) => s.readLocal[id]);
  useAppState((s) => s.settings.titleLang);
  useAppState((s) => s.settings.showAdult);
  useAppState((s) => s.settings.blockedTags);

  const load = useCallback(
    (fresh = false) => {
      setError('');
      fetchMedia(id, fresh).then(
        (m) => {
          setMedia(m);
          setEntry(m.mediaListEntry ?? null);
        },
        (e) => setError(e.message),
      );
    },
    [id],
  );
  useEffect(() => {
    setMedia(null);
    load();
  }, [load]);

  if (error) return <ErrorBox error={error} onRetry={() => load(true)} />;
  if (!media) return <div className="center-fill"><Spinner /></div>;
  if (!visible(media))
    return (
      <ErrorBox
        error="This title is hidden by your content filters (18+ or blocked tags). Change them in Settings to view it."
        onRetry={() => navigate({ name: 'settings' })}
      />
    );

  const manga = isManga(media);
  const kind: MediaKind = manga ? 'manga' : 'anime';
  const total = unitCount(media);
  const desc = cleanDescription(media.description);
  const relations = media.relations.edges.filter((e) => visible(e.node));
  const recs = media.recommendations.nodes.map((n) => n.mediaRecommendation).filter((m): m is NonNullable<typeof m> => !!m && visible(m));
  const yt = media.trailer?.site === 'youtube' ? media.trailer.id : null;
  const key = alKey(media.id);
  const inLib = !!lib[key];
  const authors = (media.staff?.edges ?? []).filter((e) => /story|art|original/i.test(e.role)).map((e) => e.node.name.full);
  const progress = Math.max(entry?.progress ?? 0, manga ? readLocal ?? 0 : 0);

  return (
    <div className="page anime" style={{ ['--accent' as any]: media.coverImage.color ?? undefined }}>
      <div className="anime-banner">
        {media.bannerImage ? <img src={media.bannerImage} alt="" /> : <img className="blur" src={media.coverImage.extraLarge ?? ''} alt="" />}
        <div className="hero-fade" />
      </div>

      <div className="anime-head glass strong">
        <img className="anime-cover" src={media.coverImage.extraLarge ?? media.coverImage.large ?? ''} alt="" />
        <div className="anime-info">
          <h1>{titleOf(media)}</h1>
          {media.title.native && <div className="muted">{media.title.native}</div>}
          <div className="hero-meta">
            {media.averageScore ? (
              <span className="score-text">
                <IStar size={13} /> {media.averageScore}%
              </span>
            ) : null}
            <span>{formatLabel(media.format)}</span>
            {total ? <span>{total} {manga ? 'chapters' : 'episodes'}</span> : null}
            {manga && media.volumes ? <span>{media.volumes} volumes</span> : null}
            {media.duration ? <span>{media.duration} min</span> : null}
            {media.season && <span>{cap(media.season)} {media.seasonYear}</span>}
            <span>{cap(media.status)}</span>
            {!manga && media.studios?.nodes?.[0] && <span>{media.studios.nodes[0].name}</span>}
            {manga && authors.length > 0 && <span>{[...new Set(authors)].slice(0, 2).join(', ')}</span>}
            {media.isAdult && <span className="chip adult inline">18+</span>}
          </div>
          {media.nextAiringEpisode && (
            <div className="airing glass">
              Episode {media.nextAiringEpisode.episode} airs in {timeUntil(media.nextAiringEpisode.airingAt)}
            </div>
          )}
          <div className="genres">
            {media.genres.map((g) => (
              <button key={g} className="pill" onClick={() => navigate({ name: 'search', genre: g })}>
                {g}
              </button>
            ))}
          </div>
          <p className={cx('desc', expanded && 'open')} onClick={() => setExpanded(!expanded)}>
            {desc || 'No description available.'}
          </p>
          <div className="anime-actions">
            {yt && (
              <button className="btn glass" onClick={() => setShowTrailer(true)}>
                <IFilm size={16} /> Trailer
              </button>
            )}
            <button
              className={cx('btn glass', inLib && 'on')}
              onClick={() => {
                if (inLib) {
                  removeFromLibrary(key);
                  toast('Removed from library');
                } else {
                  addToLibrary({ key, kind, title: titleOf(media), cover: media.coverImage.large ?? undefined, mediaId: media.id, status: media.status ?? undefined, nsfw: media.isAdult });
                  toast('Added to library', 'success');
                }
              }}
            >
              <ILibrary size={16} /> {inLib ? 'In library' : 'Add to library'}
            </button>
            <button className="btn glass" onClick={() => setCatOpen(true)}>
              <ITag size={16} /> Categories{cats?.length ? ` (${cats.length})` : ''}
            </button>
          </div>
        </div>
      </div>

      {auth && <Tracker media={media} entry={entry} onChange={setEntry} kind={kind} />}

      <SourcesPanel media={media} kind={kind} progress={progress} />

      {relations.length > 0 && (
        <Row title="Related">
          {relations.map((e) => (
            <AnimeCard key={e.node.id} media={e.node} badge={cap(e.relationType)} />
          ))}
        </Row>
      )}
      {recs.length > 0 && (
        <Row title="You might also like">
          {recs.map((m) => (
            <AnimeCard key={m.id} media={m} />
          ))}
        </Row>
      )}

      {showTrailer && yt && (
        <Modal title="Trailer" onClose={() => setShowTrailer(false)} wide>
          <div className="trailer-frame">
            <iframe
              title="Trailer"
              src={`https://www.youtube-nocookie.com/embed/${yt}?autoplay=1&rel=0`}
              allow="autoplay; encrypted-media; fullscreen"
              allowFullScreen
            />
          </div>
        </Modal>
      )}
      {catOpen && (
        <CategoryPicker
          entryKey={key}
          onClose={() => setCatOpen(false)}
          ensure={() =>
            !getState().localLibrary[key] &&
            addToLibrary({ key, kind, title: titleOf(media), cover: media.coverImage.large ?? undefined, mediaId: media.id, status: media.status ?? undefined, nsfw: media.isAdult })
          }
        />
      )}
    </div>
  );
}

// ───────────── AniList tracker ─────────────
const toInput = (d?: FuzzyDate | null) =>
  d?.year ? `${d.year}-${String(d.month ?? 1).padStart(2, '0')}-${String(d.day ?? 1).padStart(2, '0')}` : '';
const fromInput = (s: string): FuzzyDate | null => {
  if (!s) return null;
  const [y, m, d] = s.split('-').map(Number);
  return { year: y, month: m, day: d };
};

function Tracker({ media, entry, onChange, kind }: { media: MediaDetail; entry: ListEntry | null; onChange: (e: ListEntry | null) => void; kind: MediaKind }) {
  const [busy, setBusy] = useState(false);
  const total = unitCount(media);
  const unit = kind === 'manga' ? 'Ch' : 'Ep';
  const run = async (fn: () => Promise<ListEntry | null>) => {
    setBusy(true);
    try {
      const r = await fn();
      onChange(r);
      if (r?.pending) toast('Offline: saved, will sync to AniList when you’re back online');
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const save = (patch: Parameters<typeof saveEntry>[1]) => run(() => saveEntry(media.id, patch, entry));
  const setStatus = (v: string) => {
    if (v === 'NONE') {
      if (entry?.id) void run(async () => (await deleteEntry(entry.id), null));
      return;
    }
    const patch: Parameters<typeof saveEntry>[1] = { status: v as ListStatus };
    if (v === 'COMPLETED' && total) patch.progress = total;
    if (v === 'REPEATING') patch.progress = 0;
    void save(patch);
  };
  const setProgress = (p: number) => {
    const progress = Math.max(0, Math.min(total ?? Infinity, p));
    const status: ListStatus | undefined =
      total && progress >= total ? 'COMPLETED' : !entry || entry.status === 'PLANNING' ? 'CURRENT' : undefined;
    void save({ progress, status });
  };

  return (
    <section className={cx('tracker glass', busy && 'busy')}>
      <div className="tracker-head">
        <h2>AniList</h2>
        {entry?.pending && <span className="chip inline">Waiting to sync</span>}
        <div className="spacer" />
        <button className="btn sm glass" onClick={() => window.lumina.openExternal(`https://anilist.co/${kind}/${media.id}`)}>
          Open on AniList
        </button>
      </div>
      <div className="tracker-grid">
        <label>
          Status
          <select value={entry?.status ?? 'NONE'} onChange={(e) => setStatus(e.target.value)} disabled={busy}>
            <option value="NONE">Not in list</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {statusLabel(s, kind)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Progress
          <div className="stepper">
            <button onClick={() => setProgress((entry?.progress ?? 0) - 1)} disabled={busy || !entry?.progress}>−</button>
            <input
              type="number"
              min={0}
              max={total ?? undefined}
              value={entry?.progress ?? 0}
              onChange={(e) => onChange(entry ? { ...entry, progress: Number(e.target.value) } : entry)}
              onBlur={(e) => setProgress(Number(e.target.value))}
            />
            <span className="muted">
              {unit}
              {total ? ` / ${total}` : ''}
            </span>
            <button onClick={() => setProgress((entry?.progress ?? 0) + 1)} disabled={busy}>+</button>
          </div>
        </label>
        <label>
          Score
          <div className="score-input">
            <input
              type="range"
              min={0}
              max={10}
              step={0.5}
              value={entry?.score ?? 0}
              disabled={busy}
              onChange={(e) => onChange({ ...(entry ?? { id: 0, progress: 0, status: 'PLANNING' }), score: Number(e.target.value) })}
              onPointerUp={(e) => void save({ score: Number((e.target as HTMLInputElement).value) })}
              onKeyUp={(e) => void save({ score: Number((e.target as HTMLInputElement).value) })}
            />
            <b>{entry?.score ? entry.score.toFixed(1) : '–'}</b>
            <span className="muted">/ 10</span>
          </div>
        </label>
        <label>
          Started
          <input type="date" value={toInput(entry?.startedAt)} disabled={busy} onChange={(e) => void save({ startedAt: fromInput(e.target.value) })} />
        </label>
        <label>
          Finished
          <input type="date" value={toInput(entry?.completedAt)} disabled={busy} onChange={(e) => void save({ completedAt: fromInput(e.target.value) })} />
        </label>
        <label>
          {kind === 'manga' ? 'Rereads' : 'Rewatches'}
          <input
            type="number"
            min={0}
            value={entry?.repeat ?? 0}
            disabled={busy}
            onChange={(e) => void save({ repeat: Math.max(0, Number(e.target.value)) })}
          />
        </label>
      </div>
    </section>
  );
}

// ───────────── Categories ─────────────
export function CategoryPicker({ entryKey, onClose, ensure }: { entryKey: string; onClose: () => void; ensure?: () => void }) {
  const categories = useAppState((s) => s.categories);
  const current = useAppState((s) => s.entryCategories[entryKey]) ?? [];
  const [name, setName] = useState('');
  const toggle = (id: string) => {
    if (!current.includes(id)) ensure?.();
    setEntryCategories(entryKey, current.includes(id) ? current.filter((x) => x !== id) : [...current, id]);
  };
  return (
    <Modal title="Categories" onClose={onClose}>
      <div className="cat-pick">
        {categories.map((c) => (
          <label key={c.id} className="cat-row glass">
            <input type="checkbox" checked={current.includes(c.id)} onChange={() => toggle(c.id)} />
            <span>{c.name}</span>
            {c.hidden && <span className="chip inline">Hidden</span>}
          </label>
        ))}
        {!categories.length && <div className="muted small">No categories yet. Create one below.</div>}
      </div>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          const c = createCategory(name);
          ensure?.();
          setEntryCategories(entryKey, [...current, c.id]);
          setName('');
        }}
      >
        <input className="input glass" placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary">Create</button>
      </form>
    </Modal>
  );
}

// ───────────── Sources ─────────────
function SourcesPanel({ media, kind, progress }: { media: MediaDetail; kind: MediaKind; progress: number }) {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const mappings = useAppState((s) => s.mappings);
  useAppState((s) => s.disabledExts);
  const sources = useMemo(() => usableExtensions(installed, showAdult, kind), [installed, showAdult, kind]);

  const [extId, setExtId] = useState(() => {
    const pref = getState().preferredSource[media.id];
    return sources.find((s) => s.id === pref)?.id ?? sources[0]?.id ?? '';
  });
  useEffect(() => {
    if (!sources.find((s) => s.id === extId)) setExtId(sources[0]?.id ?? '');
  }, [sources, extId]);

  const mapping = extId ? mappings[`${media.id}:${extId}`] : undefined;
  const [matcher, setMatcher] = useState(false);
  const [autoState, setAutoState] = useState<'idle' | 'searching' | 'failed'>('idle');
  const [autoError, setAutoError] = useState('');

  const saveMapping = useCallback(
    (item: ExtSearchItem) => {
      const s = getState();
      setState('mappings', { ...s.mappings, [`${media.id}:${extId}`]: { extId, itemId: item.id, title: item.title } });
      setState('preferredSource', { ...s.preferredSource, [media.id]: extId });
      setMatcher(false);
    },
    [extId, media.id],
  );

  // Find this title on the chosen source automatically.
  useEffect(() => {
    if (!extId || mapping) return;
    let alive = true;
    setAutoState('searching');
    setAutoError('');
    const query = media.title.english || media.title.romaji || '';
    searchSource(extId, query)
      .then((results) => {
        if (!alive) return;
        const hit = autoMatch(results ?? [], media);
        if (hit) {
          saveMapping(hit);
          setAutoState('idle');
        } else setAutoState('failed');
      })
      .catch((e) => {
        if (!alive) return;
        setAutoState('failed');
        setAutoError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [extId, mapping, media, saveMapping]);

  if (!sources.length) {
    return (
      <section className="episodes glass">
        <div className="no-sources">
          <IPuzzle size={30} />
          <div>
            <h3>No {kind} sources installed</h3>
            <div className="muted">
              Install a {kind === 'manga' ? 'manga' : 'video'} extension from a repository to {kind === 'manga' ? 'read and download chapters' : 'watch and download episodes'}.
            </div>
          </div>
          <button className="btn primary" onClick={() => navigate({ name: 'extensions' })}>
            Browse extensions
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="episodes glass">
      <div className="episodes-head">
        <h2>{kind === 'manga' ? 'Chapters' : 'Episodes'}</h2>
        <div className="spacer" />
        <label className="source-select">
          Source
          <select
            value={extId}
            onChange={(e) => {
              setExtId(e.target.value);
              setState('preferredSource', { ...getState().preferredSource, [media.id]: e.target.value });
            }}
          >
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.nsfw ? ' (18+)' : ''}
              </option>
            ))}
          </select>
        </label>
        {kind === 'anime' && <AudioToggle size="sm" />}
      </div>

      <div className="match-line">
        {mapping ? (
          <>
            <span className="muted">Matched:</span> <b>{mapping.title}</b>
          </>
        ) : autoState === 'searching' ? (
          <span className="muted">Searching {installed[extId]?.name}…</span>
        ) : (
          <span className="muted">Couldn't match this title automatically.{autoError ? ` (${autoError})` : ''}</span>
        )}
        <button className="btn sm glass" onClick={() => setMatcher(true)}>
          <ISearch size={14} /> {mapping ? 'Wrong match?' : 'Search manually'}
        </button>
      </div>

      {mapping && (
        <>
          {kind === 'manga' ? (
            <ChapterList
              t={{ extId, itemId: mapping.itemId, mediaId: media.id, title: titleOf(media), cover: media.coverImage.large ?? undefined, total: media.chapters, progress }}
            />
          ) : (
            <EpisodeList
              t={{
                extId,
                itemId: mapping.itemId,
                mediaId: media.id,
                malId: media.idMal,
                title: titleOf(media),
                cover: media.coverImage.large ?? undefined,
                total: media.episodes,
                progress,
              }}
            />
          )}
        </>
      )}

      {matcher && (
        <Matcher
          extId={extId}
          extName={installed[extId]?.name ?? extId}
          initial={media.title.english || media.title.romaji || ''}
          onPick={saveMapping}
          onClose={() => setMatcher(false)}
        />
      )}
    </section>
  );
}

function Matcher({
  extId,
  extName,
  initial,
  onPick,
  onClose,
}: {
  extId: string;
  extName: string;
  initial: string;
  onPick: (i: ExtSearchItem) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(initial);
  const [results, setResults] = useState<ExtSearchItem[] | null>(null);
  const [error, setError] = useState('');
  const run = (query: string) => {
    setResults(null);
    setError('');
    searchSource(extId, query).then((r) => setResults(r ?? []), (e) => setError(e.message));
  };
  useEffect(() => run(initial), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal title={`Find on ${extName}`} onClose={onClose}>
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
      {results && !results.length && <div className="center-pad muted">No results on this source.</div>}
      <div className="match-results">
        {results?.map((r) => (
          <button key={r.id} className="match-item glass" onClick={() => onPick(r)}>
            {r.cover ? <img src={r.cover} alt="" /> : <div className="match-ph" />}
            <span>
              {r.title}
              {r.year ? <span className="muted"> · {r.year}</span> : null}
            </span>
          </button>
        ))}
      </div>
    </Modal>
  );
}
