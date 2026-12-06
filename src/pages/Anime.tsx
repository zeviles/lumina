import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  cleanDescription,
  deleteEntry,
  fetchMedia,
  FORMAT_LABEL,
  saveEntry,
  STATUS_LABEL,
  titleOf,
  visible,
  type ListEntry,
  type ListStatus,
  type MediaDetail,
} from '../lib/anilist';
import { autoMatch, searchSource, sortStreams, sourceEpisodes, sourceStreams, usableExtensions } from '../lib/extensions';
import { toast } from '../lib/toast';
import { cap, cx, timeUntil } from '../lib/util';
import { navigate, openPlayer } from '../nav';
import { getState, setState, useAppState } from '../state';
import type { ExtEpisode, ExtSearchItem } from '../types';
import { AnimeCard } from '../components/AnimeCard';
import { Row } from '../components/Row';
import { AudioToggle, ErrorBox, Modal, Spinner } from '../components/ui';
import { ICheck, IDownload, IFilm, IPlay, IPuzzle, ISearch, IStar } from '../components/icons';

export function AnimePage({ id }: { id: number }) {
  const [media, setMedia] = useState<MediaDetail | null>(null);
  const [error, setError] = useState('');
  const [entry, setEntry] = useState<ListEntry | null>(null);
  const [showTrailer, setShowTrailer] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const auth = useAppState((s) => s.auth);
  useAppState((s) => s.settings.titleLang);
  useAppState((s) => s.settings.showAdult);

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
      <ErrorBox error="This title is 18+. Turn on “Show 18+ content” in Settings to view it." onRetry={() => navigate({ name: 'settings' })} />
    );

  const desc = cleanDescription(media.description);
  const relations = media.relations.edges.filter((e) => e.node.type === 'ANIME' && visible(e.node));
  const recs = media.recommendations.nodes.map((n) => n.mediaRecommendation).filter((m): m is NonNullable<typeof m> => !!m && visible(m));
  const yt = media.trailer?.site === 'youtube' ? media.trailer.id : null;

  return (
    <div className="page anime" style={{ ['--accent' as any]: media.coverImage.color ?? '#8b7bff' }}>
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
            <span>{FORMAT_LABEL[media.format ?? ''] ?? media.format}</span>
            {media.episodes ? <span>{media.episodes} episodes</span> : null}
            {media.duration ? <span>{media.duration} min</span> : null}
            {media.season && <span>{cap(media.season)} {media.seasonYear}</span>}
            <span>{cap(media.status)}</span>
            {media.studios?.nodes?.[0] && <span>{media.studios.nodes[0].name}</span>}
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
            {auth && <ListControls media={media} entry={entry} onChange={setEntry} />}
          </div>
        </div>
      </div>

      <Episodes media={media} progress={entry?.progress ?? 0} />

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
    </div>
  );
}

function ListControls({ media, entry, onChange }: { media: MediaDetail; entry: ListEntry | null; onChange: (e: ListEntry | null) => void }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<ListEntry | null>) => {
    setBusy(true);
    try {
      onChange(await fn());
    } catch (e: any) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const setStatus = (v: string) => {
    if (v === 'NONE') {
      if (entry) void run(async () => (await deleteEntry(entry.id), null));
      return;
    }
    void run(() => saveEntry(media.id, { status: v as ListStatus }));
  };
  const setProgress = (p: number) => {
    const max = media.episodes ?? Infinity;
    const progress = Math.max(0, Math.min(max, p));
    const status: ListStatus | undefined = media.episodes && progress >= media.episodes ? 'COMPLETED' : !entry || entry.status === 'PLANNING' ? 'CURRENT' : undefined;
    void run(() => saveEntry(media.id, { progress, status }));
  };
  return (
    <div className={cx('list-controls glass', busy && 'busy')}>
      <select value={entry?.status ?? 'NONE'} onChange={(e) => setStatus(e.target.value)} disabled={busy}>
        <option value="NONE">Not in list</option>
        {(Object.keys(STATUS_LABEL) as ListStatus[]).map((s) => (
          <option key={s} value={s}>
            {STATUS_LABEL[s]}
          </option>
        ))}
      </select>
      <div className="stepper">
        <button onClick={() => setProgress((entry?.progress ?? 0) - 1)} disabled={busy || !entry?.progress}>−</button>
        <span>
          Ep {entry?.progress ?? 0}
          {media.episodes ? ` / ${media.episodes}` : ''}
        </span>
        <button onClick={() => setProgress((entry?.progress ?? 0) + 1)} disabled={busy}>+</button>
      </div>
    </div>
  );
}

function Episodes({ media, progress }: { media: MediaDetail; progress: number }) {
  const installed = useAppState((s) => s.installed);
  const showAdult = useAppState((s) => s.settings.showAdult);
  const audio = useAppState((s) => s.settings.audio);
  const mappings = useAppState((s) => s.mappings);
  const watch = useAppState((s) => s.watch);
  const sources = useMemo(() => usableExtensions(installed, showAdult), [installed, showAdult]);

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
  const [episodes, setEpisodes] = useState<ExtEpisode[] | null>(null);
  const [epError, setEpError] = useState('');
  const [reload, setReload] = useState(0);

  const saveMapping = useCallback(
    (item: ExtSearchItem) => {
      const s = getState();
      setState('mappings', { ...s.mappings, [`${media.id}:${extId}`]: { extId, itemId: item.id, title: item.title } });
      setState('preferredSource', { ...s.preferredSource, [media.id]: extId });
      setMatcher(false);
    },
    [extId, media.id],
  );

  // Find this anime on the chosen source automatically.
  useEffect(() => {
    if (!extId || mapping) return;
    let alive = true;
    setAutoState('searching');
    setEpisodes(null);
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
        setEpError(e.message);
      });
    return () => {
      alive = false;
    };
  }, [extId, mapping, media, saveMapping]);

  // Load episodes for the mapped item (again whenever Sub/Dub changes).
  useEffect(() => {
    if (!extId || !mapping) return;
    let alive = true;
    setEpisodes(null);
    setEpError('');
    sourceEpisodes(extId, mapping.itemId, audio)
      .then((eps) => alive && setEpisodes([...(eps ?? [])].sort((a, b) => a.number - b.number)))
      .catch((e) => alive && setEpError(e.message));
    return () => {
      alive = false;
    };
  }, [extId, mapping, audio, reload]);

  const play = (index: number) => {
    if (!episodes) return;
    openPlayer({
      kind: 'online',
      mediaId: media.id,
      title: titleOf(media),
      cover: media.coverImage.large ?? undefined,
      totalEpisodes: media.episodes,
      extId,
      episodes,
      index,
    });
  };

  const download = async (ep: ExtEpisode, quiet = false) => {
    try {
      const streams = sortStreams((await sourceStreams(extId, ep.id, audio)) ?? [], audio);
      if (!streams.length) throw new Error('No streams found');
      await window.lumina.dl.start({
        mediaId: media.id,
        title: titleOf(media),
        episode: ep.number,
        episodeTitle: ep.title,
        cover: media.coverImage.large ?? undefined,
        audio: streams[0].audio ?? audio,
        totalEpisodes: media.episodes,
        stream: streams[0],
      });
      if (!quiet) toast(`Downloading episode ${ep.number}`, 'success');
    } catch (e: any) {
      toast(`Episode ${ep.number}: ${e.message}`, 'error');
    }
  };

  const downloadUnwatched = async () => {
    const todo = (episodes ?? []).filter((e) => e.number > progress);
    if (!todo.length) return toast('No unwatched episodes to download');
    toast(`Queued ${todo.length} episodes`, 'success');
    for (const ep of todo) await download(ep, true);
  };

  if (!sources.length) {
    return (
      <section className="episodes glass">
        <div className="no-sources">
          <IPuzzle size={30} />
          <div>
            <h3>No sources installed</h3>
            <div className="muted">Install an extension from a repository to watch and download episodes.</div>
          </div>
          <button className="btn primary" onClick={() => navigate({ name: 'extensions' })}>
            Browse extensions
          </button>
        </div>
      </section>
    );
  }

  const nextIdx = episodes ? episodes.findIndex((e) => e.number > progress) : -1;

  return (
    <section className="episodes glass">
      <div className="episodes-head">
        <h2>Episodes</h2>
        <div className="spacer" />
        <label className="source-select">
          Source
          <select value={extId} onChange={(e) => setExtId(e.target.value)}>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.nsfw ? ' (18+)' : ''}
              </option>
            ))}
          </select>
        </label>
        <AudioToggle size="sm" />
      </div>

      <div className="match-line">
        {mapping ? (
          <>
            <span className="muted">Matched:</span> <b>{mapping.title}</b>
          </>
        ) : autoState === 'searching' ? (
          <span className="muted">Searching {installed[extId]?.name}…</span>
        ) : (
          <span className="muted">Couldn't match this title automatically.</span>
        )}
        <button className="btn sm glass" onClick={() => setMatcher(true)}>
          <ISearch size={14} /> {mapping ? 'Wrong match?' : 'Search manually'}
        </button>
        {episodes && episodes.length > 0 && (
          <>
            {nextIdx >= 0 && (
              <button className="btn sm primary" onClick={() => play(nextIdx)}>
                <IPlay size={14} /> {progress ? `Continue: Ep ${episodes[nextIdx].number}` : 'Start watching'}
              </button>
            )}
            <button className="btn sm glass" onClick={downloadUnwatched}>
              <IDownload size={14} /> Download unwatched
            </button>
          </>
        )}
      </div>

      {epError && <ErrorBox error={epError} onRetry={() => setReload((x) => x + 1)} />}
      {mapping && !episodes && !epError && <div className="center-pad"><Spinner /></div>}
      {episodes && !episodes.length && <div className="center-pad muted">This source has no episodes for this title.</div>}

      {episodes && episodes.length > 0 && (
        <div className="ep-grid">
          {episodes.map((ep, i) => {
            const w = watch[`${media.id}:${ep.number}`];
            const watched = ep.number <= progress;
            const missingAudio = ep.audio && !ep.audio.includes(audio);
            return (
              <div key={ep.id} className={cx('ep glass', watched && 'watched', missingAudio && 'dim')} onClick={() => play(i)}>
                <div className="ep-num">{ep.number}</div>
                <div className="ep-body">
                  <div className="ep-title">{ep.title || `Episode ${ep.number}`}</div>
                  <div className="ep-tags">
                    {(ep.audio ?? []).map((a) => (
                      <span key={a} className={cx('tag', a === audio && 'on')}>
                        {a.toUpperCase()}
                      </span>
                    ))}
                    {watched && (
                      <span className="tag ok">
                        <ICheck size={11} /> Watched
                      </span>
                    )}
                  </div>
                  {w && w.d > 0 && !watched && (
                    <div className="ep-progress">
                      <span style={{ width: `${Math.min(100, (w.t / w.d) * 100)}%` }} />
                    </div>
                  )}
                </div>
                <button
                  className="icon-btn"
                  title="Download for offline"
                  onClick={(e) => {
                    e.stopPropagation();
                    void download(ep);
                  }}
                >
                  <IDownload size={17} />
                </button>
              </div>
            );
          })}
        </div>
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
