import { kitsuByIds } from '../lib/kitsu';
import { Coverage } from '../components/Coverage';
import { FreeHere } from '../components/FreeAnime';
import { fitsLang, langName } from '../lib/lang';
import { Banner, SourceImg } from '../components/Cover';
import { SourcePicker } from '../components/SourcePicker';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Talks } from '../components/Talks';
import {
  cleanDescription,
  deleteEntry,
  entryLists,
  fetchCustomLists,
  fetchMedia,
  peekMedia,
  formatLabel,
  isManga,
  saveCustomLists,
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
import { NEEDS_CHECK, adultOnly, callIsMetadataOnly, clearSourceDown, findMapping, mappingKey, healthOf, langRank, rankMatches, searchFor, searchQueries, sourceChapters, sourceEpisodes, usableExtensions } from '../lib/extensions';
import { addToLibrary, alKey, createCategory, deleteCategory, removeFromLibrary, setEntryCategories, setLocalList } from '../lib/library';
import { toast } from '../lib/toast';
import { bestEntry, dropTrial, findInRepos, findOnInstalled, findSeasonSlice, fitLink, keepTrial, rightEntry, type RepoFind } from '../lib/sourceFinder';
import { sourcesFor } from '../lib/coverage';
import { useActiveArt } from '../lib/backdrop';
import { checkLinks, checkNow, doubtful, dropLink, wrongKind } from '../lib/savedLinks';
import { findBestSource, forgetPick, lastPick, linkSource, rememberPick, isManualSource, setManualSource } from '../lib/autoSource';
import { cap, cx, timeUntil } from '../lib/util';
import { navigate } from '../nav';
import { getState, setState, useAppState, watchedUpTo, type MediaKind } from '../state';
import type { ExtEpisode, ExtSearchItem } from '../types';
import { AnimeCard } from '../components/AnimeCard';
import { TrailerPlayer } from '../components/TrailerPlayer';
import { dropTrailer, useTrailers } from '../lib/trailers';
import { Row } from '../components/Row';
import { ChapterList, EpisodeList } from '../components/Units';
import { UncutDialog } from '../components/UncutDialog';
import { CUT_NAMES, cutOf } from '../lib/uncut';
import { ComingSoon, NovelNote, RemindButton, StartHere } from '../components/Remind';
import { notOut } from '../lib/reminders';
import { WORLD_NAMES, worldGroups, worldOf, type WorldGroup } from '../lib/world';
import { SeriesSection, useWholeStory } from '../components/SeriesSection';
import { TitleMenu } from '../components/TitleMenu';
import { CastRow } from './People';
import { SeriesDialog } from '../components/SeriesDialog';
import { AudioToggle, ErrorBox, LangToggle, Modal, Segmented, Spinner, usePageKind } from '../components/ui';
import { rankByTitle, searchSourceLoose } from '../lib/smartSearch';
import { Cover } from '../components/Cover';
import { askDevices } from '../lib/devices';
import { SITE_MAY_HELP, openSourceSite } from '../lib/siteBrowser';
import { ICheck, IDownload, IFilm, IGlobe, ILibrary, IMore, IPuzzle, IRefresh, ISearch, IStar, ITag, ITrash } from '../components/icons';

const STATUSES: ListStatus[] = ['CURRENT', 'PLANNING', 'COMPLETED', 'PAUSED', 'DROPPED', 'REPEATING'];

export function AnimePage({ id }: { id: number }) {
  const [media, setMedia] = useState<MediaDetail | null>(null);
  useActiveArt(media?.coverImage.large);
  const [error, setError] = useState('');
  const [entry, setEntry] = useState<ListEntry | null>(null);
  const [showTrailer, setShowTrailer] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [catOpen, setCatOpen] = useState(false);
  const [libOpen, setLibOpen] = useState(false);
  const [dlOpen, setDlOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  useEffect(() => setDlOpen(false), [id]);
  const trailers = useTrailers(media && media.description !== undefined ? media : null);
  const story = useWholeStory(id);
  const [searchFor, setSearchFor] = useState(0);
  const [worldGroup, setWorldGroup] = useState<WorldGroup | 'all'>('all');
  const [trailerAt, setTrailerAt] = useState(0);
  useEffect(() => (setShowTrailer(false), setTrailerAt(0)), [id]);
  const auth = useAppState((s) => s.auth);
  // Your other devices send their latest progress for this title right away.
  useEffect(() => askDevices(id), [id]);
  const lib = useAppState((s) => s.localLibrary);
  const cats = useAppState((s) => s.entryCategories[alKey(id)]);
  const readLocal = useAppState((s) => s.readLocal[id]);
  // Re-reads when resume spots or the local watched marks change (cheap: one show's keys).
  useAppState((s) => s.watch);
  const watchedHere = useAppState((s) => s.watchLocal[id]);
  useAppState((s) => s.settings.titleLang);
  useAppState((s) => s.settings.showAdult);
  useAppState((s) => s.settings.blockedTags);
  usePageKind(media ? (isManga(media) ? 'manga' : 'anime') : null);

  const asked = useRef(0);
  const known = useRef(media);
  known.current = media;
  const load = useCallback(
    (fresh = false) => {
      setError('');
      const fill = (m: MediaDetail) => {
        setMedia(m);
        setEntry(m.mediaListEntry ?? null);
      };
      // A saved copy shows at once; AniList's fresh answer replaces it in place when it arrives.
      const mine = ++asked.current;
      const now = (m: MediaDetail) => void (mine === asked.current && fill(m));
      fetchMedia(id, fresh, now).then(now, (e) => mine === asked.current && setError(e.message));
    },
    [id],
  );
  // Gone from this title: its late answer doesn't replace the next one's.
  useEffect(() => () => void asked.current++, [id]);
  useEffect(() => {
    const on = (ev: Event) => {
      const d = (ev as CustomEvent<{ mediaId: number; entry: ListEntry | null }>).detail;
      if (d?.mediaId === id && d.entry) setEntry(d.entry);
    };
    window.addEventListener('lumina:entry', on);
    return () => window.removeEventListener('lumina:entry', on);
  }, [id]);
  useEffect(() => {
    // Instant: what the list or search you came from already knows (title, cover, score, your list status).
    // Related titles and recommendations fill in when the full page arrives.
    const p = peekMedia(id);
    setMedia(p ? ({ ...p, relations: { edges: [] }, recommendations: { nodes: [] } } as MediaDetail) : null);
    setEntry(p?.mediaListEntry ?? null);
    load();
    // AniList at its limit or down: the other catalogue has the description (and the title itself, when nothing is known).
    let here = true;
    const t = setTimeout(async () => {
      if (known.current?.id === id && known.current.description != null) return;
      const kinds: MediaKind[] = p ? [isManga(p) ? 'manga' : 'anime'] : ['anime', 'manga'];
      const got = (await Promise.all(kinds.map((k) => kitsuByIds(k, [id], [], true).catch(() => [])))).flat().find((m) => m.id === id);
      if (!here || !got) return;
      setMedia((cur) => (cur?.description != null ? cur : ({ ...got, relations: { edges: [] }, recommendations: { nodes: [] }, ...cur, description: got.description, bannerImage: cur?.bannerImage ?? got.bannerImage } as MediaDetail)));
    }, 2500);
    return () => {
      here = false;
      clearTimeout(t);
    };
  }, [load, id]);

  // AniList failing (offline, a title it won't show this account…) doesn't block the page when the title is already
  // known from where you came from: its sources still work.
  if (error && !media) return <ErrorBox error={/not found/i.test(error) ? "AniList couldn't load this title. Retry, or search for it on your sources." : error} onRetry={() => load(true)} />;
  if (!media) return <div className="center-fill"><Spinner /></div>;
  if (!visible(media))
    return (
      <ErrorBox
        error="This title is hidden by your content filters (18+ or blocked tags). Change them in Settings to view it."
        retry="Open settings"
        onRetry={() => navigate({ name: 'settings', tab: 'content' })}
      />
    );

  const manga = isManga(media);
  const kind: MediaKind = manga ? 'manga' : 'anime';
  const total = unitCount(media);
  const desc = cleanDescription(media.description);
  // Folded, the empty lines and "(Source: …)" would only push a lone "…" into the last line.
  const short = desc.replace(/\s*\((?:Source|Written by)[^)]*\)\s*$/i, '').replace(/\n{2,}/g, '\n') || desc;
  // Seasons, films and the rest of the story have their own section above.
  // Not out yet: nothing to look for, unless you want to (a source may be early, or AniList late).
  const unreleased = notOut(media);
  const world = worldOf(story, id, { main: false, related: media.relations.edges });
  const groups = worldGroups(world);
  const around = groups.includes(worldGroup as WorldGroup) ? world.filter((x) => x.group === worldGroup) : world;
  const recs = media.recommendations.nodes.map((n) => n.mediaRecommendation).filter((m): m is NonNullable<typeof m> => !!m && visible(m));
  const trailer = trailers[trailerAt] ?? trailers[0];
  const key = alKey(media.id);
  const inLib = !!lib[key];
  const authors = (media.staff?.edges ?? []).filter((e) => /story|art|original/i.test(e.role)).map((e) => e.node.name.full);
  // Episodes / chapters done: AniList's count, or what this device (and your others) recorded, whichever is further.
  const progress = Math.max(entry?.progress ?? 0, manga ? readLocal ?? 0 : Math.max(watchedHere ?? 0, watchedUpTo(getState(), id)));

  return (
    <div className="page anime" style={{ ['--accent' as any]: media.coverImage.color ?? undefined }}>
      <div className="anime-banner">
        <Banner src={media.bannerImage} cover={media.coverImage.large ?? media.coverImage.extraLarge} />
      </div>

      <div className="anime-head glass strong">
        <Cover className="anime-cover" media={media} wide={230} />
        <div className="anime-info">
          <div className="anime-top">
          <h1>{titleOf(media)}</h1>
          {media.title.native && <div className="muted">{media.title.native}</div>}
          <div className="hero-meta">
            {media.averageScore ? (
              <span className="score-text">
                <IStar size={13} /> {media.averageScore}%
              </span>
            ) : null}
            <span>{formatLabel(media.format)}</span>
            {total ? <span>{total} {manga ? 'chapter' : 'episode'}{total === 1 ? '' : 's'}</span> : null}
            {manga && media.volumes ? <span>{media.volumes} volume{media.volumes === 1 ? '' : 's'}</span> : null}
            {media.duration ? <span>{media.duration} min</span> : null}
            {media.season && <span>{cap(media.season)} {media.seasonYear}</span>}
            <span>{cap(media.status)}</span>
            {!manga && media.studios?.nodes?.[0] && <span>{media.studios.nodes[0].name}</span>}
            {manga && authors.length > 0 && <span>{[...new Set(authors)].slice(0, 2).join(', ')}</span>}
            {media.isAdult && <span className="chip adult inline">18+</span>}
          </div>
          {media.nextAiringEpisode && (
            <div className="airing-row">
            <div className="airing glass">
              Episode {media.nextAiringEpisode.episode} airs in {timeUntil(media.nextAiringEpisode.airingAt)}
            </div>
            {!unreleased && <RemindButton media={media} small />}
            </div>
          )}
          </div>
          <div className="genres">
            {media.genres.map((g) => (
              <button key={g} className="pill" onClick={() => navigate({ name: 'search', genre: g })}>
                {g}
              </button>
            ))}
          </div>
          <p className={cx('desc', expanded && 'open')} onClick={() => setExpanded(!expanded)}>
            {(expanded ? desc : short) || (media.description === undefined ? 'Loading…' : 'No description available.')}
          </p>
          <div className="anime-actions">
            {trailer && (
              <button className="btn glass" onClick={() => setShowTrailer(true)}>
                <IFilm size={16} /> {trailer.anime ? 'Anime trailer' : 'Trailer'}
              </button>
            )}
            <button className={cx('btn glass', (inLib || entry) && 'on')} onClick={() => setLibOpen(true)}>
              <ILibrary size={16} /> {entry && !entry.pending ? statusLabel(entry.status, kind) : entry ? `${statusLabel(entry.status, kind)} (syncing)` : inLib ? (lib[key]?.list ? statusLabel(lib[key].list!, kind) : 'Saved') : 'Add to library'}
            </button>
            <button className="btn glass" onClick={() => setCatOpen(true)}>
              <ITag size={16} /> Categories
              {auth ? (entryLists(entry).length ? ` (${entryLists(entry).length})` : '') : cats?.length ? ` (${cats.length})` : ''}
            </button>
            {media.format !== 'NOVEL' && media.status !== 'NOT_YET_RELEASED' && (
              <button className="btn glass" onClick={() => setDlOpen(true)} title="Save it for offline: this season, every season, or the whole series">
                <IDownload size={16} /> Download
              </button>
            )}
            <button className="btn glass" onClick={() => setMenu(true)}>
              <IMore size={16} /> More
            </button>
          </div>
        </div>
      </div>
      {menu && (
        <TitleMenu
          t={{ key, kind, mediaId: media.id, title: titleOf(media), cover: media.coverImage.large ?? undefined, status: media.status ?? undefined, nsfw: media.isAdult, total, listed: !!entry }}
          onEntry={setEntry}
          onClose={() => setMenu(false)}
        />
      )}

      {auth && <Tracker media={media} entry={entry} onChange={setEntry} kind={kind} />}

      <SeriesSection id={media.id} manga={manga} story={story} progress={progress} />

      {!unreleased && <StartHere story={story} media={media} progress={progress} />}
      {unreleased && searchFor !== media.id ? (
        <ComingSoon media={media} story={story} onSearch={() => setSearchFor(media.id)} />
      ) : media.format === 'NOVEL' ? (
        <NovelNote media={media} story={story} />
      ) : (
        <SourcesPanel media={media} kind={kind} progress={progress} />
      )}

      {world.length > 0 && (
        <Row
          key={`world:${media.id}`}
          title={`More of ${story?.name ?? titleOf(media)}`}
          action={
            groups.length > 0 ? (
              <div className="es-filter" role="group" aria-label="Show only">
                {(['all', ...groups] as const).map((g) => (
                  <button key={g} className={cx('pill', (g === worldGroup || (g === 'all' && around === world)) && 'on')} onClick={() => setWorldGroup(g)}>
                    {g === 'all' ? 'All' : WORLD_NAMES[g]}
                  </button>
                ))}
              </div>
            ) : undefined
          }
        >
          {around.map((x) => (
            <AnimeCard key={x.media.id} media={x.media} badge={x.label} />
          ))}
        </Row>
      )}

      <CastRow key={media.id} id={media.id} title={titleOf(media)} />
      <Talks key={`talks:${media.id}`} id={media.id} manga={manga} progress={progress} />

      {recs.length > 0 && (
        <Row title="You might also like">
          {recs.map((m) => (
            <AnimeCard key={m.id} media={m} />
          ))}
        </Row>
      )}

      {dlOpen && <SeriesDialog kind={kind} media={media} start="seasons" onClose={() => setDlOpen(false)} />}
      {showTrailer && trailer && (
        <Modal title={trailer.anime ? 'Trailer of the anime' : 'Trailer'} onClose={() => setShowTrailer(false)} wide>
          <div className="trailer-frame">
            <TrailerPlayer
              key={trailer.id}
              id={trailer.id}
              cover={media.bannerImage ?? media.coverImage.extraLarge ?? undefined}
              onFail={() => {
                // This one doesn't play here: on to the next, and it isn't offered again.
                dropTrailer(media.id, trailer.id);
                if (trailerAt < trailers.length - 1) setTrailerAt(trailerAt + 1);
                else {
                  setShowTrailer(false);
                  toast("That trailer can't be played outside YouTube", 'error');
                }
              }}
            />
          </div>
          {trailers.length > 1 && (
            <div className="trailer-picks">
              {trailers.map((t, i) => (
                <button key={t.id} className={cx('pill', t.id === trailer.id && 'on')} title={t.name} onClick={() => setTrailerAt(i)}>
                  {t.name}
                </button>
              ))}
            </div>
          )}
        </Modal>
      )}
      {libOpen && (
        <LibraryPicker
          media={media}
          kind={kind}
          entry={entry}
          saved={inLib}
          onEntry={setEntry}
          onClose={() => setLibOpen(false)}
          save={() => addToLibrary({ key, kind, title: titleOf(media), cover: media.coverImage.large ?? undefined, mediaId: media.id, status: media.status ?? undefined, nsfw: media.isAdult })}
          unsave={() => removeFromLibrary(key)}
        />
      )}
      {catOpen && auth && <AniListCategories media={media} kind={kind} entry={entry} onEntry={setEntry} onClose={() => setCatOpen(false)} />}
      {catOpen && !auth && (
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

/** Saved once a whole date is there: while a year is typed the box already says 0002, 0020 and 0202. */
function DateInput({ value, disabled, onSave }: { value: string; disabled: boolean; onSave: (v: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [value]);
  return (
    <input
      type="date"
      value={typed ?? value}
      disabled={disabled}
      onChange={(e) => {
        const v = e.target.value;
        setTyped(v);
        if (v && Number(v.slice(0, 4)) >= 1900 && v !== value) onSave(v);
      }}
      onBlur={(e) => {
        if (!e.target.value && !e.target.validity.badInput && value) onSave('');
        setTyped(null);
      }}
    />
  );
}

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
  // What is being typed or slid, until it's saved. Only a change is sent: looking at a field must not add the title to a list.
  const [progress, setTyped] = useState<string | null>(null);
  const [repeat, setRepeat] = useState<string | null>(null);
  const [score, setScore] = useState<number | null>(null);
  const saveScore = () => {
    if (score === null || busy) return;
    if (score !== (entry?.score ?? 0)) void save({ score }).then(() => setScore(null));
    else setScore(null);
  };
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
              value={progress ?? entry?.progress ?? 0}
              disabled={busy}
              onChange={(e) => setTyped(e.target.value)}
              onBlur={() => {
                if (progress !== null && Number(progress) !== (entry?.progress ?? 0)) setProgress(Math.floor(Number(progress) || 0));
                setTyped(null);
              }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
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
              value={score ?? entry?.score ?? 0}
              disabled={busy}
              onChange={(e) => setScore(Number(e.target.value))}
              onPointerUp={saveScore}
              onKeyUp={saveScore}
              onBlur={saveScore}
            />
            <b>{(score ?? entry?.score) ? (score ?? entry?.score)!.toFixed(1) : '–'}</b>
            <span className="muted">/ 10</span>
          </div>
        </label>
        <label>
          Started
          <DateInput value={toInput(entry?.startedAt)} disabled={busy} onSave={(v) => void save({ startedAt: fromInput(v) })} />
        </label>
        <label>
          Finished
          <DateInput value={toInput(entry?.completedAt)} disabled={busy} onSave={(v) => void save({ completedAt: fromInput(v) })} />
        </label>
        <label>
          {kind === 'manga' ? 'Rereads' : 'Rewatches'}
          <input
            type="number"
            min={0}
            value={repeat ?? entry?.repeat ?? 0}
            disabled={busy}
            onChange={(e) => setRepeat(e.target.value)}
            onBlur={() => {
              if (repeat !== null && Number(repeat) !== (entry?.repeat ?? 0)) void save({ repeat: Math.max(0, Math.floor(Number(repeat) || 0)) });
              setRepeat(null);
            }}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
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
          <div key={c.id} className="cat-row glass">
            <label>
              <input type="checkbox" checked={current.includes(c.id)} onChange={() => toggle(c.id)} />
              <span>{c.name}</span>
              {c.hidden && <span className="chip inline">Hidden</span>}
            </label>
            <div className="spacer" />
            <button
              className="icon-btn"
              title={`Delete “${c.name}”`}
              onClick={() => confirm(`Delete the category “${c.name}”? Titles in it stay in your library.`) && deleteCategory(c.id)}
            >
              <ITrash size={15} />
            </button>
          </div>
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

// ───────────── Library picker / AniList categories ─────────────
const LIST_ORDER: ListStatus[] = ['CURRENT', 'PLANNING', 'REPEATING', 'PAUSED', 'COMPLETED', 'DROPPED'];
const errText = (e: any) => String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** "Add to library": pick which list it goes in (synced with AniList), or keep it on this device only. */
function LibraryPicker({
  media,
  kind,
  entry,
  saved,
  onEntry,
  onClose,
  save,
  unsave,
}: {
  media: MediaDetail;
  kind: MediaKind;
  entry: ListEntry | null;
  saved: boolean;
  onEntry: (e: ListEntry | null) => void;
  onClose: () => void;
  save: () => void;
  unsave: () => void;
}) {
  const auth = useAppState((s) => s.auth);
  const localList = useAppState((s) => s.localLibrary[alKey(media.id)]?.list);
  const [busy, setBusy] = useState('');
  const pick = async (status: ListStatus) => {
    setBusy(status);
    try {
      const e = await saveEntry(media.id, { status }, entry);
      onEntry(e);
      toast(`${e.pending ? 'Will sync: ' : ''}Added to ${statusLabel(status, kind)}`, 'success');
      onClose();
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy('');
    }
  };
  const remove = async () => {
    setBusy('remove');
    try {
      if (entry?.id) await deleteEntry(entry.id);
      onEntry(null);
      unsave();
      toast('Removed from library');
      onClose();
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy('');
    }
  };
  return (
    <Modal title={entry || saved ? 'In your library' : 'Add to library'} onClose={onClose}>
      {auth ? (
        <>
          <p className="muted small">Pick a list. It's saved to your AniList account, so it shows up on every device.</p>
          <div className="list-pick">
            {LIST_ORDER.map((st) => (
              <button key={st} className={cx('btn glass list-opt', entry?.status === st && 'on')} disabled={!!busy} onClick={() => pick(st)}>
                {busy === st ? <Spinner size={14} /> : entry?.status === st ? <ICheck size={15} /> : <span className="list-dot" />}
                {statusLabel(st, kind)}
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="muted small">Pick a list. It's saved on this device (log in with AniList to sync it everywhere).</p>
          <div className="list-pick">
            {LIST_ORDER.map((st) => (
              <button
                key={st}
                className={cx('btn glass list-opt', localList === st && 'on')}
                onClick={() => {
                  if (!saved) save();
                  setLocalList(alKey(media.id), st);
                  toast(`Added to ${statusLabel(st, kind)}`, 'success');
                  onClose();
                }}
              >
                {localList === st ? <ICheck size={15} /> : <span className="list-dot" />}
                {statusLabel(st, kind)}
              </button>
            ))}
          </div>
        </>
      )}
      <div className="list-pick-foot">
        {!auth && !saved && (
          <button className="btn glass" onClick={() => (save(), toast('Saved to your library', 'success'), onClose())}>
            <ILibrary size={15} /> Just save it
          </button>
        )}
        {(entry || saved) && (
          <button className="btn danger" disabled={!!busy} onClick={remove}>
            {busy === 'remove' ? <Spinner size={14} /> : <ITrash size={15} />} Remove from library
          </button>
        )}
      </div>
    </Modal>
  );
}

/** Categories when logged in: your AniList custom lists. Create, delete, and tick which ones this title is in. */
function AniListCategories({
  media,
  kind,
  entry,
  onEntry,
  onClose,
}: {
  media: MediaDetail;
  kind: MediaKind;
  entry: ListEntry | null;
  onEntry: (e: ListEntry | null) => void;
  onClose: () => void;
}) {
  const [lists, setLists] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState<string[]>(entryLists(entry));
  useEffect(() => {
    fetchCustomLists(kind, true).then(setLists, (e) => setError(errText(e)));
  }, [kind]);

  const setEntryLists = async (next: string[]) => {
    setBusy(true);
    try {
      // A title has to be on one of your lists to be in a category: new ones go to Planning.
      const e = await saveEntry(media.id, { customLists: next, ...(entry ? {} : { status: 'PLANNING' as ListStatus }) }, entry);
      onEntry(e);
      setMine(next);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    const n = name.trim();
    if (!n || !lists) return;
    if (lists.some((l) => l.toLowerCase() === n.toLowerCase())) return toast('You already have a category with that name', 'error');
    setBusy(true);
    try {
      setLists(await saveCustomLists(kind, [...lists, n]));
      setName('');
      setBusy(false);
      await setEntryLists([...mine, n]);
    } catch (e) {
      toast(errText(e), 'error');
      setBusy(false);
    }
  };
  const remove = async (n: string) => {
    if (!lists || !confirm(`Delete the category “${n}”? Titles in it stay in your library.`)) return;
    setBusy(true);
    try {
      setLists(await saveCustomLists(kind, lists.filter((l) => l !== n)));
      setMine((m) => m.filter((x) => x !== n));
      toast(`Deleted “${n}”`);
    } catch (e) {
      toast(errText(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Categories" onClose={onClose}>
      <p className="muted small">Categories are your AniList custom lists, so they sync everywhere. Tick the ones this title belongs in.</p>
      {error && <ErrorBox error={error} />}
      {!lists && !error && <div className="center-pad"><Spinner /></div>}
      <div className="cat-pick">
        {lists?.map((l) => (
          <div key={l} className="cat-row glass">
            <label>
              <input type="checkbox" disabled={busy} checked={mine.includes(l)} onChange={() => setEntryLists(mine.includes(l) ? mine.filter((x) => x !== l) : [...mine, l])} />
              <span>{l}</span>
            </label>
            <div className="spacer" />
            <button className="icon-btn" title={`Delete “${l}”`} disabled={busy} onClick={() => remove(l)}>
              <ITrash size={15} />
            </button>
          </div>
        ))}
        {lists && !lists.length && <div className="muted small">No categories yet. Create one below.</div>}
      </div>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <input className="input glass" placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn primary" disabled={busy || !name.trim()}>
          Create
        </button>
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
  useAppState((s) => s.offHere);
  const mangaLang = useAppState((s) => s.settings.mangaLang);
  const contentLang = useAppState((s) => s.settings.contentLang);
  const sources = useMemo(() => {
    const list = usableExtensions(installed, showAdult, kind).filter((e) => kind === 'manga' || !callIsMetadataOnly(e.id)); // a catalog has nothing to play
    // Anime: those in your language first, else as they are.
    if (kind !== 'manga') return list.map((e, i) => ({ e, i, r: fitsLang(e.lang) })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.e);
    // Manga: sources in the chosen language (English or the original) come first, those for adults only last.
    return list
      .map((e, i) => ({ e, i, r: langRank(e, mangaLang, media.countryOfOrigin) + (!media.isAdult && adultOnly(e) ? 10 : 0) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.e);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installed, showAdult, kind, mangaLang, contentLang, media.countryOfOrigin, media.isAdult]);

  const pickSource = () => {
    const pref = getState().preferredSource[media.id];
    const best = sources.find((s) => healthOf(s.id) !== 'down') ?? sources[0];
    const p = wrongKind(media, pref) ? undefined : sources.find((s) => s.id === pref);
    // Your choice for this title (for manga: only while it fits the language switch), else the first source that isn't failing.
    if (p && (kind !== 'manga' || !best || langRank(p, mangaLang, media.countryOfOrigin) <= langRank(best, mangaLang, media.countryOfOrigin))) return p.id;
    return best?.id ?? '';
  };
  const [extId, setExtId] = useState(pickSource);
  useEffect(() => {
    if (!sources.find((s) => s.id === extId)) setExtId(sources[0]?.id ?? '');
  }, [sources, extId]);
  // Flipping Original / English switches to a source in that language.
  const firstLang = useRef(true);
  useEffect(() => {
    if (firstLang.current) {
      firstLang.current = false;
      return;
    }
    if (kind === 'manga') setExtId(pickSource());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mangaLang, contentLang]);

  // Sub and Dub can be different titles on a source: each audio has its own link (see findMapping).
  const audio = useAppState((s) => s.settings.audio);
  // A saved link is only used once it's clear that it isn't another season's (savedLinks.ts): at once when the series is
  // known, else after a short wait; a wrong one found later is still let go.
  const [cleared, setCleared] = useState(0);
  const [uncutOpen, setUncutOpen] = useState(false);
  const [autoRound, setAutoRound] = useState(0);
  useEffect(() => {
    let alive = true;
    let late = false;
    checkNow(media.id, media);
    const go = () => alive && setCleared(media.id);
    const giveUp = () => ((late = true), go());
    let timer = setTimeout(() => (doubtful(media) ? (timer = setTimeout(giveUp, 10_000)) : giveUp()), 2500);
    void checkLinks(media.id, media).then((dropped) => {
      if (alive && late && dropped) setAutoRound((n) => n + 1);
      go();
    }, go);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [media]);
  const mapping = extId && cleared === media.id ? findMapping(mappings, media.id, extId, audio, kind === 'manga' ? 'manga' : 'anime') : undefined;
  const [matcher, setMatcher] = useState(false);
  // Auto: every source is asked for the episode you're at, its video is checked, and the best one is used.
  const manual = useAppState((s) => !!s.manualSource[media.id]);
  const [auto, setAuto] = useState<{ state: 'checking' | 'done' | 'none'; extId?: string; quality?: number } | null>(null);
  const progressRef = useRef(progress);
  progressRef.current = progress;
  useEffect(() => {
    if (cleared !== media.id) return;
    if (kind !== 'anime' || manual || media.status === 'NOT_YET_RELEASED') return setAuto(null);
    const last = lastPick(media.id, audio);
    if (last) {
      setExtId(last.extId);
      setAuto({ state: 'done', extId: last.extId, quality: last.quality });
      return;
    }
    let alive = true;
    setAuto({ state: 'checking' });
    const aired = media.nextAiringEpisode ? media.nextAiringEpisode.episode - 1 : (media.episodes ?? Infinity);
    const ep = progressRef.current + 1 <= aired ? progressRef.current + 1 : 1;
    void findBestSource(media, ep, audio, { alive: () => alive })
      .then(({ best }) => {
        if (!alive) return;
        if (!best) return setAuto({ state: 'none' });
        linkSource(media.id, best, audio);
        rememberPick(media.id, audio, best);
        setExtId(best.extId);
        setAuto({ state: 'done', extId: best.extId, quality: best.quality });
      })
      .catch(() => alive && setAuto({ state: 'none' }));
    return () => {
      alive = false;
    };
  }, [kind, manual, media.id, audio, autoRound, cleared, contentLang]);
  // Found here only after Auto gave up (a slow source took longer than Auto waits): Auto asks once more, now that the
  // link is known and quick to use.
  const lateTry = useRef('');
  useEffect(() => {
    if (auto?.state !== 'none' || !mapping || manual) return;
    const key = `${media.id}:${audio}:${mapping.itemId}`;
    if (lateTry.current === key) return;
    lateTry.current = key;
    setAutoRound((n) => n + 1);
  }, [auto?.state, mapping, manual, media.id, audio]);
  // A link whose entry turns out empty (the source dropped it) or of another length (it was a bad match) is let go and looked
  // for again, once per visit, so the page doesn't stay on an empty list. Not for titles that haven't started.
  const recheck = useRef(new Set<string>());
  useEffect(() => {
    if (!mapping || !extId || media.status === 'NOT_YET_RELEASED') return;
    const k = kind === 'manga' ? 'manga' : 'anime';
    const tag = `${extId}|${mapping.itemId}`;
    if (recheck.current.has(tag)) return;
    recheck.current.add(tag);
    let alive = true;
    let looked = false;
    const linked = mapping;
    void (k === 'manga' ? sourceChapters(extId, linked.itemId) : sourceEpisodes(extId, linked.itemId, audio)).then(
      async (list) => {
        if (!alive) return;
        looked = !!list?.length || looked;
        if (list?.length) {
          if (k === 'manga' || linked.by === 'you' || (await rightEntry(media, linked, list as ExtEpisode[], extId, audio)) || !alive) return;
          if (dropLink(media.id, linked)) setAutoRound((n) => n + 1);
          return;
        }
        const all = { ...getState().mappings };
        let changed = false;
        for (const key of [mappingKey(media.id, extId, 'sub', k), mappingKey(media.id, extId, 'dub', k)]) {
          if (all[key]?.itemId === linked.itemId) {
            delete all[key];
            changed = true;
          }
        }
        if (!changed) return;
        tried.current.delete(media.id); // look on the other sources again too
        setState('mappings', all);
      },
      () => void (looked = true), // an error isn't "empty": the list shows it, and Retry is there
    );
    return () => {
      alive = false;
      if (!looked) recheck.current.delete(tag); // left before it answered
    };
  }, [kind, mapping, extId, media, audio]);
  // A link that doesn't line up with AniList is fixed up, for episodes and chapters alike: a split season
  // (AniList "Season 3" + "Season 3 Part 2") linked to one source entry shows only this part; one AniList entry
  // that the source splits ("… Part 2", "Season 2") is joined into one list. Runs on every open, so links saved
  // by older versions are brought up to date too.
  useEffect(() => {
    if (!mapping || !extId) return;
    let alive = true;
    const linked = mapping;
    const k = kind === 'manga' ? 'manga' : 'anime';
    void fitLink(media, extId, linked.itemId, audio, k).then((itemId) => {
      if (!alive || !itemId || itemId === linked.itemId) return;
      const all = getState().mappings;
      const dubKey = mappingKey(media.id, extId, 'dub', k);
      const key = k === 'anime' && all[dubKey] === linked ? dubKey : mappingKey(media.id, extId, 'sub', k);
      if (all[key]?.itemId !== linked.itemId) return; // changed meanwhile
      setState('mappings', { ...all, [key]: { ...linked, itemId } });
    });
    return () => {
      alive = false;
    };
  }, [kind, mapping, extId, media, audio]);
  const [autoState, setAutoState] = useState<'idle' | 'searching' | 'elsewhere' | 'repos' | 'offer' | 'failed'>('idle');
  /** An extension you don't have that has this title (trial-installed until you decide). */
  const [offer, setOffer] = useState<RepoFind | null>(null);
  const offerRef = useRef<RepoFind | null>(null);
  offerRef.current = offer;
  // Leaving the page without deciding: the trial install goes.
  useEffect(() => () => void (offerRef.current && dropTrial(offerRef.current.meta.id)), []);
  const takeOffer = () => {
    if (!offer) return;
    const kindKey = kind === 'manga' ? 'manga' : 'anime';
    const s = getState();
    keepTrial(offer.meta.id);
    setState('installed', { ...s.installed, [offer.meta.id]: offer.installed });
    setState('mappings', { ...s.mappings, [mappingKey(media.id, offer.meta.id, s.settings.audio, kindKey)]: { extId: offer.meta.id, itemId: offer.hit.id, title: offer.hit.title } });
    setState('preferredSource', { ...s.preferredSource, [media.id]: offer.meta.id });
    setOffer(null);
    setAutoState('idle');
    setExtId(offer.meta.id);
    toast(`${offer.meta.name} installed`, 'success');
  };
  const declineOffer = () => {
    if (offer) void dropTrial(offer.meta.id);
    setOffer(null);
    setAutoState('failed');
  };
  /** Titles already looked for on the other sources (once each, so a source you pick yourself stays picked). */
  const tried = useRef(new Set<number>());
  const cutShort = useRef('');
  /** Manga no installed source had when they raced: looked for the thorough way. */
  const raced = useRef(new Set<number>());
  const [autoError, setAutoError] = useState('');
  const [autoRetry, setAutoRetry] = useState(0);
  const [suggest, setSuggest] = useState<ExtSearchItem[]>([]);

  const saveMapping = useCallback(
    (item: ExtSearchItem, by?: 'you') => {
      const s = getState();
      setState('mappings', { ...s.mappings, [mappingKey(media.id, extId, s.settings.audio, kind === 'manga' ? 'manga' : 'anime')]: { extId, itemId: item.id, title: item.title, ...(by && { by }) } });
      setState('preferredSource', { ...s.preferredSource, [media.id]: extId });
      setMatcher(false);
    },
    [extId, media.id, kind],
  );

  // Find this title on the chosen source automatically.
  useEffect(() => {
    if (!extId || mapping || cleared !== media.id) return;
    let alive = true;
    const tag = `${media.id}|${extId}`;
    // Cut short because more became known about the title (not because you chose another source): asked again in full.
    if (cutShort.current === tag) tried.current.delete(media.id);
    cutShort.current = '';
    setAutoState('searching');
    setAutoError('');
    setSuggest([]);
    // Reading, and you haven't picked a source for this title: they all race, and the first with its chapters is it.
    const s0 = getState();
    const race =
      kind === 'manga' && !tried.current.has(media.id) && !raced.current.has(media.id) && !s0.preferredSource[media.id] && !sources.some((o) => findMapping(s0.mappings, media.id, o.id, s0.settings.audio, 'manga'))
        ? findOnInstalled(media, sourcesFor(media, 'manga'), '').catch(() => null)
        : null;
    if (race) {
      void race.then((f) => {
        if (!alive) return;
        raced.current.add(media.id);
        if (!f) return setAutoRetry((n) => n + 1); // the thorough way, below
        tried.current.add(media.id);
        const s = getState();
        setState('mappings', { ...s.mappings, [mappingKey(media.id, f.ext.id, s.settings.audio, 'manga')]: { extId: f.ext.id, itemId: f.hit.id, title: f.hit.title } });
        setState('preferredSource', { ...s.preferredSource, [media.id]: f.ext.id });
        setAutoState('idle');
        setExtId(f.ext.id);
      });
      return () => {
        alive = false;
      };
    }
    // The other installed sources are searched alongside, so falling back to one costs no extra wait.
    const elsewhere = tried.current.has(media.id) ? Promise.resolve(null) : findOnInstalled(media, sources, extId);
    // A season or part this source keeps inside an earlier entry: looked for at the same time, not after.
    const here = sources.filter((o) => o.id === extId);
    const sliceHere = kind !== 'manga' && here.length ? findSeasonSlice(media, here).catch(() => null) : Promise.resolve(null);
    (async () => {
      // All its names are searched at once, and a sure match is taken as soon as one of them brings it.
      let lastError = '';
      const pool = new Map<string, ExtSearchItem>();
      const st1 = getState();
      const audioNow = st1.settings.audio;
      const own = searchFor(extId, media, { audio: audioNow });
      // A source you didn't pick yourself that takes long gives way to another one that already has it (for
      // reading: one in a language that fits as well).
      const slow = Symbol('slow');
      const quicker =
        st1.preferredSource[media.id] === extId
          ? new Promise<never>(() => {})
          : Promise.all([elsewhere, new Promise((r) => setTimeout(r, 3500))]).then(([f]) => {
              const cur = sources.find((o) => o.id === extId);
              const fits = f && (kind !== 'manga' || !cur || langRank(f.ext, st1.settings.mangaLang, media.countryOfOrigin) <= langRank(cur, st1.settings.mangaLang, media.countryOfOrigin));
              return fits ? slow : new Promise<never>(() => {});
            });
      // Cut out of another entry here already: its own name gets a little longer, not until every name was tried.
      const cutOut = Symbol('cut');
      const enough = sliceHere.then((s) => new Promise<typeof cutOut>((ok) => s && setTimeout(() => ok(cutOut), 2500)));
      const got = await Promise.race([own, quicker, enough]);
      if (!alive) return;
      if (typeof got !== 'symbol') {
        lastError = got.error;
        for (const x of got.pool) pool.set(x.id, x);
        const hit = await bestEntry(extId, got.pool, media, audioNow);
        if (!alive) return;
        if (hit) {
          saveMapping(hit);
          setAutoState('idle');
          return;
        }
      }
      // Not under its own name on this source: a season or part that this source lists inside an earlier entry
      // (one "Season 3" holding Part 1 and Part 2, or every season numbered on) is cut out of it. Your chosen
      // source first, also when you switch to it yourself, before anything else is tried.
      if (got !== slow) {
        const slice = await sliceHere;
        if (!alive) return;
        if (slice) {
          const st0 = getState();
          setState('mappings', { ...st0.mappings, [mappingKey(media.id, extId, st0.settings.audio, 'anime')]: { extId, itemId: slice.itemId, title: slice.hit.title } });
          setState('preferredSource', { ...st0.preferredSource, [media.id]: extId });
          setAutoState('idle');
          return;
        }
      }
      // Not on this source: the other installed sources (already searching), then the extensions in your repositories.
      if (!tried.current.has(media.id)) {
        tried.current.add(media.id);
        cutShort.current = tag;
        setAutoState('elsewhere');
        const s = getState();
        const kindKey = kind === 'manga' ? 'manga' : 'anime';
        // Already matched on another source: just use that.
        const known = sources.find((o) => o.id !== extId && findMapping(s.mappings, media.id, o.id, s.settings.audio, kindKey));
        if (known) {
          cutShort.current = '';
          if (alive) setExtId(known.id);
          return;
        }
        // Cut-out seasons on the other sources: looked for while the name search on them finishes.
        const sliceAll = kindKey === 'anime' ? findSeasonSlice(media, sources.filter((o) => o.id !== extId)).catch(() => null) : Promise.resolve(null);
        const first = await elsewhere;
        if (!alive) return;
        if (first) {
          const st2 = getState();
          setState('mappings', { ...st2.mappings, [mappingKey(media.id, first.ext.id, st2.settings.audio, kindKey)]: { extId: first.ext.id, itemId: first.hit.id, title: first.hit.title } });
          setState('preferredSource', { ...st2.preferredSource, [media.id]: first.ext.id });
          setAutoState('idle');
          setExtId(first.ext.id);
          return;
        }
        // A later season that your sources list under the first season's title, numbered on.
        if (kindKey === 'anime') {
          const slice = await sliceAll;
          if (!alive) return;
          if (slice) {
            const st3 = getState();
            setState('mappings', { ...st3.mappings, [mappingKey(media.id, slice.ext.id, st3.settings.audio, kindKey)]: { extId: slice.ext.id, itemId: slice.itemId, title: slice.hit.title } });
            setState('preferredSource', { ...st3.preferredSource, [media.id]: slice.ext.id });
            setAutoState('idle');
            setExtId(slice.ext.id);
            return;
          }
        }
        // None of your sources has it: try the extensions in your repositories you haven't installed.
        setAutoState('repos');
        const found = await findInRepos(media, kindKey, () => alive);
        if (!alive) {
          if (found) void dropTrial(found.meta.id);
          return;
        }
        if (found) {
          cutShort.current = '';
          setOffer(found);
          setAutoState('offer');
          return;
        }
      }
      cutShort.current = '';
      // No sure match: offer the closest results to pick with one click.
      setSuggest(rankMatches([...pool.values()], media, getState().settings.audio).slice(0, 4).map((x) => x.item));
      setAutoState('failed');
      setAutoError(pool.size ? '' : lastError);
    })();
    return () => {
      alive = false;
    };
  }, [extId, mapping, media, saveMapping, autoRetry, cleared]);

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
        {kind === 'anime' && <FreeHere id={media.id} />}
      </section>
    );
  }

  return (
    <section className="episodes glass">
      <div className="episodes-head">
        <h2>{kind === 'manga' ? 'Chapters' : 'Episodes'}</h2>
        <div className="spacer" />
        {(
          <Segmented<'auto' | 'manual'>
            size="sm"
            value={manual ? 'manual' : 'auto'}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'manual', label: 'Manual' },
            ]}
            onChange={(v) => {
              if (v === 'auto') forgetPick(media.id, audio);
              setManualSource(media.id, v === 'manual');
            }}
          />
        )}
        <SourcePicker
          sources={sources}
          value={extId}
          mediaId={media.id}
          kind={kind}
          onChange={(id) => {
            setExtId(id);
            setManualSource(media.id, true);
            setState('preferredSource', { ...getState().preferredSource, [media.id]: id });
          }}
        />
        {kind === 'anime' ? <AudioToggle size="sm" /> : <LangToggle size="sm" origin={media.countryOfOrigin} />}
      </div>

      {sources.length > 0 && langRank(sources[0], kind === 'manga' ? mangaLang : 'english', media.countryOfOrigin) > 1 && (
        <div className="match-line lang-hint">
          <span className="muted">
            No {kind === 'anime' || mangaLang === 'english' ? langName(contentLang || 'en') : ({ KR: 'Korean', CN: 'Chinese', TW: 'Chinese' } as Record<string, string>)[media.countryOfOrigin ?? ''] ?? 'Japanese'} source installed, so
            {' '}{sources[0].name} is used.
          </span>
          <button className="btn sm glass" onClick={() => navigate({ name: 'extensions' })}>
            Find one
          </button>
        </div>
      )}
      {auto && (
        <div className="match-line auto-line">
          {auto.state === 'checking' ? (
            <span className="muted">Checking every source for the best {audio.toUpperCase()} video…</span>
          ) : auto.state === 'done' ? (
            <span className="muted">
              Best source: <b>{installed[auto.extId ?? '']?.name}</b>
              {auto.quality ? ` · ${auto.quality}p` : ''} · {audio.toUpperCase()} · checked
            </span>
          ) : (
            <span className="muted">No source plays the {audio.toUpperCase()} of this right now.</span>
          )}
          {auto.state !== 'checking' && (
            <button className="btn sm glass" onClick={() => (forgetPick(media.id, audio), setAutoRound((n) => n + 1))}>
              <IRefresh size={14} /> Check again
            </button>
          )}
        </div>
      )}
      <div className="match-line">
        {mapping ? (
          <>
            <span className="muted">Matched:</span> <b>{mapping.title}</b>
          </>
        ) : autoState === 'searching' || autoState === 'idle' ? (
          <span className="muted">Searching {installed[extId]?.name}…</span>
        ) : autoState === 'elsewhere' ? (
          <span className="muted">Not on {installed[extId]?.name}: looking on your other sources…</span>
        ) : autoState === 'repos' ? (
          <span className="muted">Not on any of your sources: checking the extensions in your repositories…</span>
        ) : autoState === 'offer' && offer ? (
          <span className="muted">Not on any of your sources.</span>
        ) : (
          <span className="muted">
            {suggest.length ? 'Not sure which one this is. Is it one of these?' : `Couldn't match this title automatically.${autoError ? ` (${autoError})` : ''}`}
          </span>
        )}
        {!mapping && autoState === 'failed' && autoError && (
          <button className="btn sm glass" onClick={() => (clearSourceDown(extId, autoError), setAutoRetry((x) => x + 1))}>
            <IRefresh size={14} /> {NEEDS_CHECK.test(autoError) ? 'Do the check' : 'Retry'}
          </button>
        )}
        {!mapping && autoState === 'failed' && SITE_MAY_HELP.test(autoError) && installed[extId] && (
          <button className="btn sm glass" onClick={() => void openSourceSite(installed[extId], () => setAutoRetry((x) => x + 1))} title="Open its site inside Lumina to do its check or log in">
            <IGlobe size={14} /> Open site
          </button>
        )}
        {mapping && ['uncut', 'disc'].includes(cutOf(mapping.title)) && <span className="cut-tag" style={{ margin: 0 }}>{CUT_NAMES[cutOf(mapping.title) as 'uncut']}</span>}
        <button className="btn sm glass" onClick={() => setUncutOpen(true)} title="Asks all your sources for an uncensored or Blu-ray version">
          Uncensored?
        </button>
        <button className="btn sm glass" onClick={() => setMatcher(true)}>
          <ISearch size={14} /> {mapping ? 'Wrong match?' : 'Search manually'}
        </button>
      </div>
      {kind === 'anime' && <FreeHere id={media.id} />}
      {!mapping && autoState === 'offer' && offer && (
        <div className="source-offer glass">
          <div>
            <b>{offer.meta.name}</b> has it{offer.meta.repoName ? <span className="muted"> · from {offer.meta.repoName}</span> : null}
            <div className="muted small">
              Found as “{offer.hit.title}”. Install this extension to {kind === 'manga' ? 'read' : 'watch'} it?
            </div>
          </div>
          <button className="btn primary sm" onClick={takeOffer}>
            Install
          </button>
          <button className="btn glass sm" onClick={declineOffer}>
            No thanks
          </button>
        </div>
      )}
      {!mapping && autoState === 'failed' && suggest.length > 0 && (
        <div className="match-suggest">
          {suggest.map((r) => (
            <button key={r.id} className="match-item glass" onClick={() => saveMapping(r, 'you')} title="Use this one">
              <SourceImg src={r.cover} wide={44} none={<div className="match-ph" />} />
              <span>
                {r.title}
                {r.year ? <span className="muted"> · {r.year}</span> : null}
              </span>
            </button>
          ))}
        </div>
      )}

      {mapping && auto?.state !== 'checking' && (
        <Coverage
          media={media}
          kind={kind === 'manga' ? 'manga' : 'anime'}
          extId={extId}
          itemId={mapping.itemId}
          onUse={(h) => {
            const s = getState();
            const key = mappingKey(media.id, h.ext.id, audio, kind === 'manga' ? 'manga' : 'anime');
            const itemId = (kind === 'anime' && audio === 'dub' && h.held.dubItem) || h.held.itemId;
            if (itemId && !s.mappings[key]) setState('mappings', { ...s.mappings, [key]: { extId: h.ext.id, itemId, title: h.held.title ?? '' } });
            setManualSource(media.id, true);
            setState('preferredSource', { ...getState().preferredSource, [media.id]: h.ext.id });
            setExtId(h.ext.id);
          }}
        />
      )}
      {mapping && (
        <>
          {kind === 'manga' ? (
            <ChapterList
              t={{ extId, itemId: mapping.itemId, mediaId: media.id, title: titleOf(media), cover: media.coverImage.large ?? undefined, total: media.chapters, progress }}
              media={media}
            />
          ) : (
            <EpisodeList
              media={media}
              t={{
                extId,
                itemId: mapping.itemId,
                mediaId: media.id,
                malId: media.idMal,
                title: titleOf(media),
                cover: media.coverImage.large ?? undefined,
                total: media.episodes,
                art: media.bannerImage ?? media.coverImage.extraLarge ?? media.coverImage.large ?? undefined,
                progress,
              }}
            />
          )}
        </>
      )}

      {uncutOpen && (
        <UncutDialog
          media={media}
          onClose={() => {
            setUncutOpen(false);
            const now = getState().preferredSource[media.id];
            if (now && isManualSource(media.id)) setExtId(now);
          }}
        />
      )}
      {matcher && (
        <Matcher
          extId={extId}
          extName={installed[extId]?.name ?? extId}
          initial={media.title.english || media.title.romaji || ''}
          alts={searchQueries(media)}
          onPick={(r) => saveMapping(r, 'you')}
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
  alts = [],
  onPick,
  onClose,
}: {
  extId: string;
  extName: string;
  initial: string;
  /** Other names for the title, offered as one-tap searches. */
  alts?: string[];
  onPick: (i: ExtSearchItem) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(initial);
  const [results, setResults] = useState<ExtSearchItem[] | null>(null);
  const [error, setError] = useState('');
  const run = (query: string) => {
    setResults(null);
    setError('');
    searchSourceLoose(extId, query).then((r) => setResults(rankByTitle(query, r ?? [])), (e) => setError(e.message));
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
      {alts.length > 1 && (
        <div className="alt-titles">
          {alts.map((a) => (
            <button key={a} type="button" className={cx('btn sm', a === q ? 'primary' : 'ghost')} onClick={() => (setQ(a), run(a))}>
              {a}
            </button>
          ))}
        </div>
      )}
      {error && <ErrorBox error={error} />}
      {!results && !error && <div className="center-pad"><Spinner /></div>}
      {results && !results.length && <div className="center-pad muted">No results on this source.</div>}
      <div className="match-results">
        {results?.map((r) => (
          <button key={r.id} className="match-item glass" onClick={() => onPick(r)}>
            <SourceImg src={r.cover} wide={44} none={<div className="match-ph" />} />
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
