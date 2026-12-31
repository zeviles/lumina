// Discussions on a title page: one thread per episode, most of the time. Read here, answered on AniList.
import { Avatar } from './Cover';
import { useEffect, useRef, useState } from 'react';
import { fetchTalk, fetchTalks, talkAbout, talkText, talkTitle, type Talk, type TalkReply } from '../lib/talks';
import { lifeStory } from '../lib/people';
import { whenNear } from '../lib/images';
import { ErrorBox, Modal, Spinner } from './ui';
import { IExternal } from './icons';

const day = (sec: number) => new Date(sec * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

function Said({ text }: { text: string }) {
  const [told, setTold] = useState<number[]>([]);
  return (
    <p className="talk-text">
      {lifeStory(talkText(text)).map((p, i) =>
        p.spoiler && !told.includes(i) ? (
          <button key={i} className="spoiler-pill" onClick={() => setTold([...told, i])}>
            Spoiler: tap to show
          </button>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

function Thread({ talk, warn, onClose }: { talk: Talk; warn: string; onClose: () => void }) {
  const [ok, setOk] = useState(!warn);
  const [page, setPage] = useState(1);
  const [tries, setTries] = useState(0);
  const [first, setFirst] = useState('');
  const [replies, setReplies] = useState<TalkReply[]>([]);
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!ok) return;
    let alive = true;
    setBusy(true);
    setError('');
    fetchTalk(talk.id, page).then(
      (r) => {
        if (!alive) return;
        setFirst(r.first);
        setReplies((old) => [...old, ...r.replies.filter((x) => !old.some((o) => o.id === x.id))]);
        setMore(r.more);
        setBusy(false);
      },
      (e) => alive && (setError(e.message), setBusy(false)),
    );
    return () => {
      alive = false;
    };
  }, [ok, talk.id, page, tries]);
  return (
    <Modal title={talkTitle(talk.title)} onClose={onClose} wide>
      {!ok ? (
        <div className="talk-warn">
          <p>{warn}</p>
          <button className="btn glass" onClick={() => setOk(true)}>
            Show it anyway
          </button>
        </div>
      ) : (
        <div className="talk">
          {first && <Said text={first} />}
          {replies.map((r) => (
            <div key={r.id} className="talk-reply glass">
              <div className="talk-by">
                <Avatar src={r.user?.avatar?.large ?? r.user?.avatar?.medium} none={<span className="talk-face" />} />
                <b>{r.user?.name ?? 'Someone'}</b>
                <span className="muted small">
                  {day(r.createdAt)}
                  {r.likeCount ? ` · ${r.likeCount} like${r.likeCount === 1 ? '' : 's'}` : ''}
                </span>
              </div>
              <Said text={r.comment ?? ''} />
            </div>
          ))}
          {error && <ErrorBox error={error} onRetry={() => setTries(tries + 1)} />}
          {busy && (
            <div className="center-pad">
              <Spinner />
            </div>
          )}
          {!busy && !error && !replies.length && <p className="muted">Nobody has answered yet.</p>}
          <div className="talk-end">
            {!busy && !error && more && (
              <button className="btn glass" onClick={() => setPage(page + 1)}>
                Show more
              </button>
            )}
            {talk.siteUrl?.startsWith('https://anilist.co/') && (
              <a className="btn ghost" href={talk.siteUrl} target="_blank" rel="noreferrer">
                <IExternal size={14} /> Answer on AniList
              </a>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}

export function Talks({ id, manga, progress }: { id: number; manga: boolean; progress: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [talks, setTalks] = useState<Talk[]>([]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<Talk | null>(null);
  const unit = manga ? 'chapter' : 'episode';
  useEffect(() => {
    if (!ref.current) return;
    let alive = true;
    const stop = whenNear(ref.current, () => void fetchTalks(id).then((t) => alive && setTalks(t), () => {}));
    return () => {
      alive = false;
      stop();
    };
  }, [id]);
  const ahead = (t: Talk) => ((n) => (n != null && n > progress ? n : null))(talkAbout(t.title));
  const warning = (t: Talk) =>
    ahead(t) != null
      ? `This is about ${unit} ${ahead(t)}, and you haven't got there yet. It will give things away.`
      : talkAbout(t.title) == null && /spoiler/i.test(t.title)
        ? 'Whoever started this marked it as having spoilers.'
        : '';
  // The episode you just watched first, the nearest one after it, the ones before, what is about the whole show, the rest.
  const near = Math.min(...talks.map((t) => ahead(t) ?? Infinity));
  const place = (t: Talk) => ((n) => (n == null ? 3 : n === progress ? 0 : n === near ? 1 : n < progress ? 2 + (progress - n) / 1e4 : 4 + n / 1e4))(talkAbout(t.title));
  const list = [...talks].sort((a, b) => place(a) - place(b));
  return (
    <div ref={ref}>
      {list.length > 0 && (
        <section className="talks glass">
          <h2>Discussions</h2>
          <div className="talk-list">
            {(all ? list : list.slice(0, 6)).map((t) => (
              <button key={t.id} className="talk-row" onClick={() => setOpen(t)}>
                <span className="talk-name">{talkTitle(t.title)}</span>
                <span className="muted small">
                  {t.replyCount ?? 0} repl{t.replyCount === 1 ? 'y' : 'ies'} · {day(t.createdAt)}
                  {ahead(t) != null ? ' · ahead of you' : ''}
                </span>
              </button>
            ))}
          </div>
          {list.length > 6 && (
            <button className="btn sm glass" onClick={() => setAll(!all)}>
              {all ? 'Show less' : `Show all ${list.length}`}
            </button>
          )}
        </section>
      )}
      {open && <Thread key={open.id} talk={open} warn={warning(open)} onClose={() => setOpen(null)} />}
    </div>
  );
}
