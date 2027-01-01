// "Who is this?": the viewer gives a voice its character. Kept for every episode of the show.
import { useEffect, useMemo, useRef, useState } from 'react';
import { SourceImg } from '../components/Cover';
import { faceOf, type Speaker } from '../lib/speakers';
import type { Person } from '../lib/people';

export default function WhoPicker({ voice, cast, pick, close }: { voice: Speaker; cast: Person[]; pick: (name: string | null) => void; close: () => void }) {
  const [find, setFind] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const list = useMemo(() => {
    const q = find.trim().toLowerCase();
    return cast.filter((p) => !q || p.name.full.toLowerCase().includes(q));
  }, [cast, find]);
  return (
    <div className="who-pick" role="dialog" aria-label="Who is this?" tabIndex={-1} ref={box} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onKeyDown={(e) => (e.stopPropagation(), e.key === 'Escape' && close())}>
      <header>
        <b>Who is <span style={{ color: voice.color }}>{voice.full ?? voice.name}</span>?</b>
        <button className="icon-btn" aria-label="Close" onClick={close}>✕</button>
      </header>
      <p>Your choice counts for this voice in every episode.</p>
      {cast.length > 12 && <input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a character" aria-label="Find a character" />}
      <div className="who-list">
        {list.map((p) => (
          <button key={p.id} className={p.name.full === voice.full ? 'on' : ''} onClick={() => pick(p.name.full)}>
            {faceOf(p) ? <SourceImg src={faceOf(p)!} wide={72} none={null} /> : <i>{p.name.full.slice(0, 1)}</i>}
            <span>{p.name.full}</span>
          </button>
        ))}
        {!list.length && <span className="muted">{cast.length ? 'Nobody by that name.' : 'AniList has no characters for this one.'}</span>}
      </div>
    </div>
  );
}
