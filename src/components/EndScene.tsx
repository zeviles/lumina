// What comes up when a show or a comic is over: a small celebration, what is next in the story, everything else that
// belongs to it, and things like it. Looking around happens right here (a cover shows its picture, its text and what you
// can do with it); only "Start", "Open" and the filters leave it. It never starts anything by itself.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cleanDescription, fetchMedia, fullMedia, isManga, peekHome, peekMedia, saveEntry, statusLabel, titleOf, unitCount, visible, type Media, type MediaDetail } from '../lib/anilist';
import { showDone } from '../lib/friendly';
import { addToLibrary, alKey, setLocalList } from '../lib/library';
import { peekRecommendations } from '../lib/recommend';
import { nextInStory } from '../lib/seasons';
import { toast } from '../lib/toast';
import { cx } from '../lib/util';
import { formName, WORLD_NAMES, worldGroups, worldOf, type WorldGroup, type WorldItem } from '../lib/world';
import { carryOn, navigate, setSceneBack, type Route } from '../nav';
import { getState, isIncognito, useAppState, watchedUpTo, type MediaKind } from '../state';
import { Banner, Cover, SourceImg } from './Cover';
import { Confetti } from './Friendly';
import { calm } from './RecapParts';
import { IBack, ICheck, IX, ILibrary, INext, IPlay, IStar } from './icons';
import { inWords } from '../lib/reminders';
import { RemindButton } from './Remind';
import { RowScroller } from './Row';
import { useStory, useWholeStory } from './SeriesSection';

export interface EndSceneProps {
  kind: MediaKind;
  mediaId: number;
  title: string;
  cover?: string;
  /** The last episode or chapter you got to, and how many there are. */
  at: number;
  total?: number | null;
  /** Said by the player, which knows a season's own end. Comics work it out here. */
  done?: boolean;
  /** Buttons only the player or reader can offer ("Watch again"). */
  actions?: ReactNode;
  /** Back to the last page or picture. */
  onBack: () => void;
  /** Closes the player or reader, before a page opens. */
  onLeave: () => void;
}

const seen = (m: Media, manga: boolean) => {
  const s = getState();
  const st = m.mediaListEntry?.status;
  if (st === 'COMPLETED' || st === 'REPEATING') return true;
  const n = Math.max(m.mediaListEntry?.progress ?? 0, manga ? (s.readLocal[m.id] ?? 0) : watchedUpTo(s, m.id));
  const all = unitCount(m);
  return !!all && n >= all;
};
/** Anything you have touched already isn't a suggestion. */
const known = (m: Media) => {
  const s = getState();
  return !!m.mediaListEntry || !!s.localLibrary[alKey(m.id)] || !!s.settings.notInterested?.[m.id] || s.history.some((h) => h.mediaId === m.id);
};

export function EndScene({ kind, mediaId, title, cover, at, total, done: told, actions, onBack, onLeave }: EndSceneProps) {
  const manga = kind === 'manga';
  const adult = useAppState((s) => s.settings.showAdult);
  const auth = useAppState((s) => !!s.auth);
  const friendly = useAppState((s) => s.settings.friendly !== false);
  useAppState((s) => s.settings.titleLang);
  const own = useStory(mediaId);
  const story = useWholeStory(mediaId);
  const [media, setMedia] = useState<MediaDetail | null>(() => (peekMedia(mediaId) as MediaDetail | null) ?? null);
  /** The cover being looked at; null: the end itself. */
  const [spot, setSpot] = useState<Media | null>(null);
  /** You're looking around: the confetti fell once, coming back doesn't bring it again. */
  const [looked, setLooked] = useState(false);
  const [filter, setFilter] = useState<WorldGroup | 'all'>('all');
  const [rated, setRated] = useState(() => Math.round(media?.mediaListEntry?.score ?? 0));
  const [saved, setSaved] = useState<Record<number, true>>({});
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mediaId <= 0) return;
    let alive = true;
    const set = (m: MediaDetail) => alive && (setMedia(m), m.mediaListEntry?.score && setRated((r) => r || Math.round(m.mediaListEntry!.score!)));
    fetchMedia(mediaId, false, set).then(set, () => {});
    return () => {
      alive = false;
    };
  }, [mediaId]);

  // Back and Esc first leave the cover you're looking at, then the scene. The player's or reader's own keys
  // (space, arrows) must not reach the finished video or page behind it.
  const back = useRef(() => {});
  back.current = () => (spot ? setSpot(null) : onBack());
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    root.current?.focus({ preventScroll: true });
    setSceneBack(() => back.current());
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key)) return;
      if (e.key === 'Escape') (e.preventDefault(), back.current());
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      setSceneBack(null);
      before?.focus?.({ preventScroll: true });
    };
  }, []);

  const count = total ?? (media ? unitCount(media) : null);
  const over = media?.status === 'FINISHED' || media?.status === 'CANCELLED';
  // AniList counts extra chapters that have no number of their own (Tokyo Ghoul: 144, its last is 143), and often has no
  // count at all: nothing after this one in a finished comic is the end as well, when it's as good as all of it.
  const nearly = manga && over && !!count && count - at <= Math.max(2, count * 0.02);
  const done = told ?? (count ? at >= count || nearly : over);
  const allowed = (e: { isAdult?: boolean }) => adult || !e.isAdult;
  const next = own ? nextInStory(own, mediaId, allowed) : null;
  const nextSeason = own?.seasons.find((x) => x.id === next?.id);
  const here = own?.seasons.find((x) => x.id === mediaId);
  /** Announced, but not out yet. */
  const coming = useMemo(() => {
    const i = own?.entries.findIndex((e) => e.id === mediaId) ?? -1;
    return !next && i >= 0 ? own!.entries.slice(i + 1).find((e) => e.main && e.status === 'NOT_YET_RELEASED' && allowed(e)) : undefined;
  }, [own, next, mediaId, adult]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Finished a side story: the main one, if you haven't been through it. */
  const mainStory = story?.parent === undefined && own?.parent ? story?.entries.find((e) => e.id === own.parent) : undefined;

  const unit = manga ? 'chapter' : 'episode';
  const part = here && (own?.seasons.length ?? 0) > 1 ? (here.part ? `${here.group} · Part ${here.part}` : here.label) : '';
  /** Still airing, and this is the newest episode there is. */
  const newest = !done && media?.status === 'RELEASING' && (!media.nextAiringEpisode || at >= media.nextAiringEpisode.episode - 1);
  const badge = !done ? (count && at < count && !newest ? 'End of this source' : "You're all caught up") : next || coming ? `${part || (manga ? 'Manga' : 'Season')} finished` : 'The end';
  const line = done
    ? `${count && count > 1 && at >= count ? `You've ${manga ? 'read' : 'watched'} all ${count} ${unit}s.` : manga && count !== 1 ? `You've read it to the end, chapter ${at}.` : `You've finished it.`}`
    : count && at < count && !newest
      ? `This source stops at ${unit} ${at} of ${count}. Another source on its page may have the rest.`
      : `${unit[0].toUpperCase()}${unit.slice(1)} ${at} is the newest one out. New ones show up in your library.`;
  const together = done && friendly && !isIncognito() ? showDone(getState(), mediaId) : null;

  const world = useMemo(() => worldOf(story, mediaId, { related: media?.relations?.edges }), [story, media, mediaId, adult]); // eslint-disable-line react-hooks/exhaustive-deps
  const comingMedia = coming ? world.find((x) => x.media.id === coming.id)?.media : undefined;
  const groups = worldGroups(world);
  const shown = filter === 'all' || !groups.includes(filter) ? world : world.filter((x) => x.group === filter);
  const alike = useMemo(() => {
    const inWorld = new Set([mediaId, ...world.map((x) => x.media.id)]);
    const list = (media?.recommendations?.nodes ?? []).flatMap((n) => (n.mediaRecommendation ? [n.mediaRecommendation] : [])).filter((m) => visible(m) && !inWorld.has(m.id));
    // What you don't know yet first.
    return [...list.filter((m) => !known(m)), ...list.filter(known)];
  }, [media, world, mediaId]);
  const yours = useMemo(() => {
    const have = new Set([mediaId, ...world.map((x) => x.media.id), ...alike.map((m) => m.id)]);
    const good = (l: Media[]) => l.filter((m) => visible(m) && !have.has(m.id) && !known(m)).slice(0, 18);
    const mine = good(peekRecommendations(kind)?.media ?? []);
    // Nothing worked out for you yet: what everyone is on.
    return mine.length ? { name: 'Picked for you', list: mine } : { name: 'Popular right now', list: good(peekHome(kind)?.trending?.media ?? []) };
  }, [kind, alike, world, mediaId]);

  // The picture and text of the cover you look at, when the list it came from didn't have them.
  useEffect(() => {
    if (!spot || spot.description !== undefined) return;
    let alive = true;
    const id = spot.id;
    fullMedia(spot).then((m) => alive && setSpot((cur) => (cur?.id === id ? m : cur)), () => {});
    return () => {
      alive = false;
    };
  }, [spot]);
  const look = (m: Media) => {
    setSpot(m);
    setLooked(true);
    root.current?.scrollTo({ top: 0, behavior: calm() ? 'auto' : 'smooth' });
  };

  const go = (r: Route) => (onLeave(), navigate(r));
  const start = (id: number) => (onLeave(), carryOn(id));
  const save = async (m: Media) => {
    const k: MediaKind = isManga(m) ? 'manga' : 'anime';
    try {
      if (auth) {
        const e = await saveEntry(m.id, { status: 'PLANNING' });
        window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId: m.id, entry: e } }));
      } else {
        if (!getState().localLibrary[alKey(m.id)]) addToLibrary({ key: alKey(m.id), kind: k, title: titleOf(m), cover: m.coverImage.large ?? undefined, mediaId: m.id, status: m.status ?? undefined, nsfw: m.isAdult });
        setLocalList(alKey(m.id), 'PLANNING');
      }
      setSaved((s) => ({ ...s, [m.id]: true }));
      toast(`Added to ${statusLabel('PLANNING', k)}`, 'success');
    } catch (e: any) {
      toast(e?.message ?? String(e), 'error');
    }
  };
  const rate = async (n: number) => {
    const was = rated;
    setRated(n);
    try {
      const e = await saveEntry(mediaId, { score: n }, media?.mediaListEntry ?? null);
      window.dispatchEvent(new CustomEvent('lumina:entry', { detail: { mediaId, entry: e } }));
    } catch (e: any) {
      setRated(was);
      toast(e?.message ?? String(e), 'error');
    }
  };
  const surprise = () => {
    const from = [...alike.filter((m) => !known(m)), ...yours.list].filter((m) => m.id !== spot?.id);
    if (from.length) look(from[Math.floor(Math.random() * from.length)]);
  };

  const nextName = next ? (next.kind === 'season' && !manga ? [...new Set([nextSeason?.label ?? next.label, nextSeason?.arc])].filter(Boolean).join(' · ') : next.title) : '';
  const art = spot ?? media;
  const card = (m: Media, label?: string) => {
    const fin = seen(m, isManga(m));
    return (
      <button key={m.id} className={cx('es-card', spot?.id === m.id && 'on')} title={titleOf(m)} onClick={() => look(m)}>
        <span className="es-pic">
          <Cover media={m} wide={150} />
          {fin && <em className="season-done" title="Finished"><ICheck size={13} /></em>}
          {label && <i className="es-tag">{label}</i>}
        </span>
        <b>{titleOf(m)}</b>
        <small>{[m.seasonYear ?? m.startDate?.year, m.status === 'NOT_YET_RELEASED' ? 'Upcoming' : m.averageScore ? `${m.averageScore}%` : null].filter(Boolean).join(' · ')}</small>
      </button>
    );
  };
  const spotOut = spot && spot.status !== 'NOT_YET_RELEASED' && spot.format !== 'NOVEL';
  const spotLabel = spot ? world.find((x) => x.media.id === spot.id)?.label : undefined;

  return (
    <div className="endscene" ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label={badge} onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div className="es-art" key={art?.id ?? 0} aria-hidden>
        <Banner src={art?.bannerImage} cover={art?.coverImage.large ?? cover} />
      </div>
      <div className="es-shade" aria-hidden />
      {done && !looked && <Confetti />}
      <button className="icon-btn es-close" onClick={() => back.current()} aria-label={spot ? 'Back to the end' : manga ? 'Back to the last page' : 'Back to the video'}>
        {spot ? <IBack size={18} /> : <IX size={18} />}
      </button>

      {spot ? (
        <header className="es-head" key={`s${spot.id}`}>
          <Cover className="es-cover" media={spot} wide={200} />
          <div className="es-text">
            {spotLabel && <span className="season-end-badge">{spotLabel}</span>}
            <h1>{titleOf(spot)}</h1>
            <div className="es-meta">
              {spot.averageScore ? <span className="score-text"><IStar size={13} /> {spot.averageScore}%</span> : null}
              <span>{[formName({ type: spot.type, format: spot.format, country: spot.countryOfOrigin }), spot.seasonYear ?? spot.startDate?.year, unitCount(spot) ? `${unitCount(spot)} ${isManga(spot) ? 'chapters' : unitCount(spot) === 1 ? 'episode' : 'episodes'}` : null].filter(Boolean).join(' · ')}</span>
              {spot.genres.slice(0, 3).map((g) => <span key={g} className="es-genre">{g}</span>)}
            </div>
            <p className="es-desc">{spot.description === undefined ? 'Loading…' : cleanDescription(spot.description) || 'No description available.'}</p>
            <div className="es-actions">
              {spotOut && <button className="btn primary" onClick={() => start(spot.id)}><IPlay size={16} /> {isManga(spot) ? 'Read now' : 'Watch now'}</button>}
              {spot.status === 'NOT_YET_RELEASED' && <RemindButton media={spot} primary />}
              {!known(spot) && !saved[spot.id] && <button className="btn glass" onClick={() => void save(spot)}><ILibrary size={16} /> Save for later</button>}
              {(saved[spot.id] || known(spot)) && <span className="es-in"><ICheck size={15} /> In your library</span>}
              <button className="btn glass" onClick={() => go({ name: 'anime', id: spot.id })}>Open its page</button>
            </div>
          </div>
        </header>
      ) : (
        <header className="es-head" key="end">
          {media ? <Cover className={cx('es-cover', done && 'won')} media={media} wide={200} /> : <SourceImg className={cx('es-cover', done && 'won')} src={cover} wide={200} />}
          <div className="es-text">
            <span className="season-end-badge">{badge}</span>
            <h1>{media ? titleOf(media) : title}</h1>
            <p className="es-line">{line}{together && <b> {together}</b>}</p>
            {done && auth && mediaId > 0 && !isIncognito() && (
              <div className="es-rate" role="group" aria-label="Your rating">
                <span className="muted small">{rated ? `You gave it ${rated} of 10` : 'How was it?'}</span>
                <span className="es-stars">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button key={n} className={cx(rated >= n * 2 && 'on', rated === n * 2 - 1 && 'half')} onClick={() => void rate(n * 2)} aria-label={`${n * 2} of 10`} aria-pressed={rated === n * 2}><IStar size={24} /></button>
                  ))}
                </span>
              </div>
            )}
            <div className="es-actions">
              {done && next && <button className="btn primary" onClick={() => start(next.id)}><INext size={16} /> {here && nextSeason?.part && nextSeason.group === here.group ? 'Continue' : 'Next'}: {nextName}</button>}
              {done && !next && mainStory && <button className="btn primary" onClick={() => start(mainStory.id)}><INext size={16} /> The main story: {mainStory.title}</button>}
              {done && !next && !mainStory && world.length === 0 && alike.length + yours.list.length > 1 && <button className="btn primary" onClick={surprise}>Surprise me</button>}
              {actions}
            </div>
            {coming && comingMedia && <RemindButton media={comingMedia} />}
            {!done && media?.nextAiringEpisode && (!count || at < count) && (
              <div className="airing-row">
                <span className="es-in-soon">Episode {media.nextAiringEpisode.episode} airs {inWords(media.nextAiringEpisode.airingAt * 1000)}.</span>
                <RemindButton media={media} />
              </div>
            )}
            {coming && (
              <button className="es-coming" onClick={() => { const x = world.find((w) => w.media.id === coming.id); if (x) look(x.media); }}>
                <b>Coming{coming.year ? ` ${coming.year}` : ' soon'}:</b> {coming.kind === 'season' ? `${coming.label}${coming.title === titleOf(media ?? { title: {} }) ? '' : ` · ${coming.title}`}` : coming.title}
              </button>
            )}
          </div>
        </header>
      )}

      {world.length > 0 && (
        <section className="es-row">
          <div className="es-row-head">
            <h2>More of {story?.name ?? title}</h2>
            {groups.length > 0 && (
              <div className="es-filter" role="group" aria-label="Show only">
                {(['all', ...groups] as const).map((g) => <button key={g} className={cx('pill', filter === g && 'on')} aria-pressed={filter === g} onClick={() => setFilter(g)}>{g === 'all' ? 'All' : WORLD_NAMES[g]}</button>)}
              </div>
            )}
          </div>
          <RowScroller key={filter}>{shown.map((x: WorldItem) => card(x.media, x.label))}</RowScroller>
        </section>
      )}
      {alike.length > 0 && (
        <section className="es-row">
          <div className="es-row-head">
            <h2>{done ? 'Because you finished' : 'More like'} {media ? titleOf(media) : title}</h2>
            {alike.length + yours.list.length > 3 && <button className="btn sm glass" onClick={surprise}>Surprise me</button>}
          </div>
          <RowScroller>{alike.map((m) => card(m))}</RowScroller>
        </section>
      )}
      {yours.list.length > 0 && (
        <section className="es-row">
          <div className="es-row-head"><h2>{yours.name}</h2></div>
          <RowScroller>{yours.list.map((m) => card(m))}</RowScroller>
        </section>
      )}
      {!!media?.genres?.length && (
        <section className="es-row">
          <div className="es-row-head"><h2>Keep exploring</h2></div>
          <div className="es-filter es-genres">{media.genres.map((g) => <button key={g} className="pill" onClick={() => go({ name: 'search', genre: g })}>{g}</button>)}</div>
        </section>
      )}
    </div>
  );
}
