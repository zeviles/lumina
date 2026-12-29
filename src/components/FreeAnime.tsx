import { useEffect, useRef, useState, type FormEvent } from 'react';
import { titleOf } from '../lib/anilist';
import { FREE_SITES, findFree, freeFor, type FreeShow } from '../lib/freeSites';
import type { Place } from '../lib/official';
import { openBrowser } from '../nav';
import { Cover } from './Cover';
import { IPlay, ISearch } from './icons';
import { Spinner } from './ui';

/** On a title's page: the official sites to pick instead of a source. */
export function FreeHere({ id }: { id: number }) {
  const [places, setPlaces] = useState<Place[]>([]);
  useEffect(() => {
    setPlaces([]);
    let alive = true;
    freeFor(id).then((p) => alive && setPlaces(p), () => {});
    return () => {
      alive = false;
    };
  }, [id]);
  if (!places.length) return null;
  return (
    <div className="match-line">
      <span className="muted">Official sites:</span>
      {places.map((p) => (
        <button key={p.url} className="btn sm glass" title={`The official ${p.site} page, inside Lumina`} onClick={() => openBrowser({ url: p.url, title: p.site })}>
          <IPlay size={13} /> {p.site}
        </button>
      ))}
    </div>
  );
}

/** The last search: on Android the page opens over this one, which starts anew afterwards. */
let last: { q: string; shows: FreeShow[] | null } = { q: '', shows: null };

/** The browser's start page: search the free, official anime sites and watch there. */
export function FreeAnime({ onOpen }: { onOpen: (url: string) => void }) {
  const [text, setText] = useState(last.q);
  const [q, setQ] = useState(last.q);
  const [shows, setShows] = useState<FreeShow[] | null>(last.shows);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useRef(0);
  useEffect(() => () => void run.current++, []);

  const search = (e: FormEvent) => {
    e.preventDefault();
    const now = text.trim();
    const mine = ++run.current;
    last = { q: now, shows: null };
    setQ(now);
    setShows(null);
    setError('');
    setBusy(!!now);
    if (!now) return;
    findFree(now).then(
      (found) => {
        if (mine !== run.current) return;
        last = { q: now, shows: found };
        setShows(found);
        setBusy(false);
      },
      () => {
        if (mine !== run.current) return;
        setError("Couldn't ask AniList which sites have it. You can still search each site below.");
        setBusy(false);
      },
    );
  };

  return (
    <section className="free-anime">
      <h2>Free anime sites</h2>
      <p className="muted">Official sites, played right here. Most are free, some episodes need a subscription, and what they show depends on your country.</p>
      <form className="search-bar glass strong" onSubmit={search}>
        <ISearch size={20} />
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Find an anime on free sites" aria-label="Find an anime on free sites" enterKeyHint="search" />
        {busy && <Spinner size={18} />}
      </form>
      {error && <p className="muted">{error}</p>}
      {shows && !shows.length && <p className="muted">No official page that plays here is known for “{q}”. Try the sites' own search below.</p>}
      {!!shows?.length && (
        <div className="free-shows">
          {shows.map(({ media, places }) => (
            <div key={media.id} className="free-show glass">
              <Cover media={media} wide={60} />
              <div>
                <b>{titleOf(media)}</b>
                <div className="free-places">
                  {places.map((p) => (
                    <button key={p.url} className="btn sm glass" onClick={() => onOpen(p.url)}>
                      <IPlay size={13} /> {p.site}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      <div className="site-tiles">
        {FREE_SITES.map((s) => (
          <button key={s.name} className="site-tile glass" onClick={() => onOpen(q ? s.find(q) : s.home)}>
            <span>
              {q ? `Search ${s.name}` : s.name}
              <small className="muted">{s.about}</small>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
