import { useEffect, useState } from 'react';
import { titleOf } from '../lib/anilist';
import { airingOn, dayRange, pickAiring, type Airing } from '../lib/schedule';
import { cx } from '../lib/util';
import { navigate, useKept } from '../nav';
import { useAppState } from '../state';
import { Cover } from './Cover';
import { Empty, ErrorBox, Spinner, Toggle } from './ui';
import { ICalendar } from './icons';

const dayName = (n: number) => (n === 0 ? 'Today' : n === -1 ? 'Yesterday' : n === 1 ? 'Tomorrow' : dayRange(n)[0].toLocaleDateString(undefined, { weekday: 'long' }));

/** Yesterday to six days ahead: every episode that comes out, at your own time. */
export function AiringWeek() {
  const [day, setDay] = useKept('day', 0);
  const [mine, setMine] = useKept('mine', false);
  const [got, setGot] = useState<{ day: number; list: Airing[] } | null>(null);
  const [error, setError] = useState('');
  const [again, setAgain] = useState(0);
  const blur = useAppState((s) => s.settings.blurAdult);
  useAppState((s) => s.settings);
  useAppState((s) => s.localLibrary);
  useAppState((s) => s.history);
  useEffect(() => {
    let alive = true;
    setError('');
    airingOn(day).then((list) => alive && setGot({ day, list }), (e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [day, again]);
  const list = got?.day === day ? pickAiring(got.list, mine) : null;
  return (
    <>
      <div className="airing-bar">
        <div className="airing-days">
          {[-1, 0, 1, 2, 3, 4, 5, 6].map((n) => (
            <button key={n} className={cx('btn sm', n === day ? 'primary' : 'glass')} aria-pressed={n === day} onClick={() => setDay(n)}>
              {dayName(n)}
            </button>
          ))}
        </div>
        <span className="airing-mine">
          Only mine <Toggle checked={mine} onChange={setMine} />
        </span>
      </div>
      {error ? (
        <ErrorBox error={`Couldn't load the schedule: ${error}`} onRetry={() => setAgain((x) => x + 1)} />
      ) : !list ? (
        <div className="center-pad"><Spinner /></div>
      ) : !list.length ? (
        <Empty title={mine ? 'Nothing of yours comes out this day' : 'Nothing comes out this day'} icon={<ICalendar size={34} />}>
          {mine ? 'Titles in your library, your history and on your AniList are shown here.' : 'Try another day.'}
        </Empty>
      ) : (
        <div className="activity-list">
          {list.map((a) => (
            <button key={a.id} className={cx('activity glass', a.at < Date.now() && 'aired')} onClick={() => navigate({ name: 'anime', id: a.media.id })}>
              <b className="airing-at">{new Date(a.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</b>
              <span className={cx('airing-art', blur && a.media.isAdult && 'blur-adult')}><Cover media={a.media} wide={46} /></span>
              <div>
                <b>{titleOf(a.media)}</b>
                <div className="small muted">
                  Episode {a.episode}
                  {a.media.episodes ? ` of ${a.media.episodes}` : ''}
                  {a.at < Date.now() ? ' · out in Japan' : ''}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
