import { SourceImg } from './Cover';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatLabel, isManga, searchMedia, titleOf, visible, type Media } from '../lib/anilist';
import { closeShares, forgetShare, openShares, saveShared, searchPicture, sharePicture, shareText, shareVideoFile, unsaveShared, useShare, type ShareView } from '../lib/share';
import { toast } from '../lib/toast';
import { aboutShow, type About } from '../lib/videoCast';
import { siteOf, videoLink, type FoundTitle } from '../lib/videoTitles';
import { closePlayer, closeReader, navigate } from '../nav';
import { useAppState } from '../state';
import { ICheck, IExternal, IFilm, IPlus, ISearch, ITrash } from './icons';
import { Modal, Spinner } from './ui';

/** A video shared to Lumina: what it is about, and the list of the ones before. */
export function ShareSheet() {
  const { view, open } = useShare();
  if (open === 'video' && view) return <OneVideo key={view.id} v={view} />;
  return open ? <Videos /> : null;
}

const go = (id: number) => {
  closeShares();
  closePlayer();
  closeReader();
  navigate({ name: 'anime', id });
};

function OneVideo({ v }: { v: ShareView }) {
  const [text, setText] = useState('');
  const [typed, setTyped] = useState<Media[] | null>(null);
  const [busy, setBusy] = useState(false);
  const pic = useMemo(() => (v.picture instanceof Blob ? URL.createObjectURL(v.picture) : v.picture), [v.picture]);
  useEffect(() => () => void (pic?.startsWith('blob:') && URL.revokeObjectURL(pic)), [pic]);
  const own = !!v.own;
  const sure = v.found.filter((f) => f.sure);
  const maybe = v.found.filter((f) => !f.sure && !f.guess);
  const guess = v.found.filter((f) => f.guess);
  // A mix of shows: each with the moment it is seen at.
  const several = v.found.filter((f) => f.at !== undefined).length > 1;
  const open = sure.filter((f) => !v.saved[f.media.id]);
  const [all, setAll] = useState(false);
  const saveAll = async () => {
    setAll(true);
    try {
      for (const f of open) await saveShared(v, f.media);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'error');
    }
    setAll(false);
  };
  const look = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const [a, m] = await Promise.all([searchMedia(text.trim(), 'anime'), searchMedia(text.trim(), 'manga')]);
      setTyped([...a.filter(visible).slice(0, 5), ...m.filter(visible).slice(0, 4)]);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'error');
    }
    setBusy(false);
  };
  return (
    <Modal title={own ? 'Which anime is this?' : 'From your video'} onClose={closeShares}>
      <div className="share-head">
        {pic && <SourceImg src={pic} none={null} />}
        <div>
          <p className="share-caption">{v.caption || (v.link ? `${siteOf(v.link)} video` : own ? ((v.frames?.length ?? 0) > 1 ? 'Your video' : 'Your picture') : '')}</p>
          {v.link && <button className="btn sm glass" onClick={() => void window.lumina.openExternal(v.link)}><IExternal size={14} /> {siteOf(v.link)}</button>}
        </div>
      </div>
      {v.state !== 'done' && <p className="share-wait"><Spinner /> {v.step ?? 'Looking for the title…'}</p>}
      {sure.length > 0 && (
        <>
          <h4>{sure.length > 1 ? (v.list ? `${sure.length} recommended in this video` : 'Named in this video') : v.list ? 'Recommended in this video' : v.found?.some((f) => !f.sure && f.why.some((w) => / is from it$/.test(w))) ? 'In this video' : 'This is it'}</h4>
          {sure.map((f) => <Line key={f.media.id} v={v} f={f} />)}
          {sure.length === 1 && v.state === 'done' && <Cast m={sure[0].media} />}
          {sure.length > 1 && open.length > 1 && <button className="btn glass" disabled={all} onClick={() => void saveAll()}>{all ? <Spinner /> : <IPlus size={16} />} Save all {open.length}</button>}
        </>
      )}
      {maybe.length > 0 && (
        <>
          <h4>{several ? (sure.length ? 'Also seen in this video' : 'Several anime are in this video, most likely these') : sure.length ? 'Also mentioned' : 'Not certain, but it could be'}</h4>
          {maybe.map((f) => <Line key={f.media.id} v={v} f={f} />)}
          {!sure.length && !several && v.state === 'done' && <Cast m={maybe[0].media} />}
        </>
      )}
      {v.state === 'done' && guess.length > 0 && (
        <>
          <h4>Closest guesses</h4>
          <p className="muted small">Nothing says for certain that it is one of these.</p>
          {guess.map((f) => <Line key={f.media.id} v={v} f={f} />)}
        </>
      )}
      {v.state === 'done' && v.found.length > 0 && !v.list && !several && <Alike v={v} m={v.found[0].media} had={v.found} />}
      {v.state === 'done' && v.note && <p className="muted">{v.note}</p>}
      {v.state === 'done' && own && !v.looked && !!v.frames?.length && (
        <>
          <button className="btn glass" onClick={() => void searchPicture(v)}><IFilm size={16} /> {v.frames.length > 1 ? 'Compare its scenes with anime' : 'Search by picture'}</button>
          <p className="muted small">{v.frames.length > 1 ? 'This sends up to 5 pictures from the video to trace.moe and AnimeTrace, which find the anime a scene or a character is from.' : 'This sends the picture to trace.moe and AnimeTrace, which find the anime a scene or a character is from. Pictures without text or borders work best.'}</p>
        </>
      )}
      <form className="share-search" onSubmit={(e) => (e.preventDefault(), void look())}>
        <input className="input glass" placeholder="Not there? Type the name" value={text} onChange={(e) => setText(e.target.value)} aria-label="Name of the anime or manga" />
        <button className="btn glass" disabled={busy || !text.trim()} aria-label="Search">{busy ? <Spinner /> : <ISearch size={16} />}</button>
      </form>
      {typed && (typed.length ? typed.map((m) => <Line key={m.id} v={v} f={{ media: m, sure: false, why: [] }} />) : <p className="muted">Nothing found with that name.</p>)}
      <div className="form-actions">
        <button className="btn glass" onClick={openShares}>All videos</button>
        <button className="btn primary" onClick={closeShares}>Done</button>
      </div>
    </Modal>
  );
}

/** Who is in it and who drew it: to see at a glance that it is what the video shows. */
function Cast({ m }: { m: Media }) {
  const [a, setA] = useState<About | null>(null);
  useEffect(() => {
    let on = true;
    aboutShow(m).then((x) => on && setA(x), () => {});
    return () => void (on = false);
  }, [m]);
  if (!a || (!a.people.length && !a.studio.length)) return null;
  return (
    <div className="share-cast">
      <p className="muted small">
        Is this who you saw?{a.studio.length > 0 && ` ${isManga(m) ? 'Drawn by' : 'Animated by'} ${a.studio.join(' and ')}.`}{a.look.length > 0 && ` ${a.look.join(', ')}.`}
      </p>
      <div>
        {a.people.map((c) => <figure key={c.id}>{c.image ? <SourceImg src={c.image} wide={90} none={<i />} /> : <i />}<figcaption>{c.name}</figcaption></figure>)}
      </div>
    </div>
  );
}

/** More to watch: what people who liked it recommend. */
function Alike({ v, m, had }: { v: ShareView; m: Media; had: FoundTitle[] }) {
  const [all, setAll] = useState<Media[]>([]);
  useEffect(() => {
    let on = true;
    aboutShow(m).then((x) => on && setAll(x.alike), () => {});
    return () => void (on = false);
  }, [m]);
  const list = all.filter((x) => visible(x) && !had.some((f) => f.media.id === x.id)).slice(0, 5);
  if (!list.length) return null;
  return (
    <>
      <h4>More like {titleOf(m)}</h4>
      {list.map((x) => <Line key={x.id} v={v} f={{ media: x, sure: false, why: [] }} />)}
    </>
  );
}

function Line({ v, f }: { v: ShareView; f: FoundTitle }) {
  const [busy, setBusy] = useState(false);
  const m = f.media;
  const kind = isManga(m) ? 'manga' : 'anime';
  const how = v.saved[m.id];
  const act = async () => {
    setBusy(true);
    try {
      if (how) await unsaveShared(v, m);
      else await saveShared(v, m);
    } catch (e: any) {
      toast(e?.message ?? String(e), 'error');
    }
    setBusy(false);
  };
  return (
    <div className="share-line">
      <button className="share-title" onClick={() => go(m.id)} title="Open its page">
        {m.coverImage?.large ? <SourceImg src={m.coverImage.large} wide={90} none={<i />} /> : <i />}
        <span>
          <b>{titleOf(m)}</b>
          <small>{[kind === 'manga' ? 'Manga' : 'Anime', formatLabel(m.format) !== 'Manga' && formatLabel(m.format), m.seasonYear ?? m.startDate?.year].filter(Boolean).join(' · ')}</small>
          {f.why.length > 0 && <small className="muted">{[...(f.at !== undefined && !v.own ? [`At ${Math.floor(f.at / 60)}:${String(Math.floor(f.at % 60)).padStart(2, '0')}`] : []), ...f.why].join(' · ')}</small>}
        </span>
      </button>
      <button className={how ? 'btn sm glass' : 'btn sm primary'} disabled={busy || how === 'already'} onClick={() => void act()} title={how === 'new' ? 'Take it off your list again' : undefined}>
        {busy ? <Spinner /> : how ? <ICheck size={14} /> : <IPlus size={14} />} {how === 'already' ? 'On your list' : how ? 'Saved' : 'Save'}
      </button>
    </div>
  );
}

function Videos() {
  const list = useAppState((s) => s.videoShares);
  const [text, setText] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const phone = !!window.lumina.takeShare;
  const add = () => {
    if (!videoLink(text)) return toast('Paste the link of a YouTube, TikTok or Instagram video.', 'error');
    void shareText(text, undefined, true);
  };
  const pick = (f: File) => void (f.type.startsWith('video/') ? shareVideoFile(f) : sharePicture(f));
  const paste = (e: React.ClipboardEvent) => {
    const f = [...e.clipboardData.files].find((x) => /^(image|video)\//.test(x.type));
    if (!f) return;
    e.preventDefault();
    pick(f);
  };
  return (
    <Modal title="From your videos" onClose={closeShares}>
      <p className="muted small">
        {phone ? 'In YouTube, TikTok or Instagram, tap Share on a video and choose Lumina. It finds the anime or manga and saves it to Plan to watch or Plan to read. Screenshots, saved videos and screen recordings work too.' : 'Paste the link of a YouTube, TikTok or Instagram video, or choose a screenshot or a saved video. Lumina finds the anime or manga and saves the ones you pick.'}
      </p>
      <form className="share-search" onSubmit={(e) => (e.preventDefault(), add())}>
        <input className="input glass" placeholder="Link of a video" value={text} onChange={(e) => setText(e.target.value)} onPaste={paste} aria-label="Link of a video" />
        <button className="btn primary" disabled={!text.trim()}>Find</button>
      </form>
      <button className="btn glass" onClick={() => file.current?.click()}><IFilm size={16} /> Choose a picture or video</button>
      <input ref={file} type="file" accept="image/*,video/*" hidden onChange={(e) => (e.target.files?.[0] && pick(e.target.files[0]), (e.target.value = ''))} />
      {list.length > 0 && <h4 className="share-before">Shared before</h4>}
      {list.map((x) => (
        <div key={x.id} className="share-old">
          <button className="share-old-text" onClick={() => void shareText('', x)} title="Look at it again">
            <span className="share-caption">{x.caption || (x.link ? `${siteOf(x.link)} video` : 'Your picture')}</span>
            <small className="muted">{[x.link && siteOf(x.link), new Date(x.at).toLocaleDateString()].filter(Boolean).join(' · ')}</small>
          </button>
          <div className="share-old-row">
            {x.titles.map((t) => <button key={t.id} className="pill on" onClick={() => go(t.id)}>{t.title}</button>)}
            {!x.titles.length && <span className="pill">Nothing saved yet</span>}
            {x.link && <button className="icon-btn" onClick={() => void window.lumina.openExternal(x.link)} title="Open the video" aria-label="Open the video"><IExternal size={15} /></button>}
            <button className="icon-btn" onClick={() => forgetShare(x.id)} title="Remove from this list" aria-label="Remove from this list"><ITrash size={15} /></button>
          </div>
        </div>
      ))}
    </Modal>
  );
}
