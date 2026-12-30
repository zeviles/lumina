import { useEffect, useMemo, useRef, useState } from 'react';
import { formatLabel, isManga, searchMedia, titleOf, visible, type Media } from '../lib/anilist';
import { closeShares, forgetShare, openShares, saveShared, searchPicture, sharePicture, shareText, unsaveShared, useShare, type ShareView } from '../lib/share';
import { toast } from '../lib/toast';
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
  const own = v.picture instanceof Blob;
  const looked = v.found.some((f) => f.alike);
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
        {pic && <img src={pic} alt="" referrerPolicy="no-referrer" />}
        <div>
          <p className="share-caption">{v.caption || (v.link ? `${siteOf(v.link)} video` : own ? 'Your picture' : '')}</p>
          {v.link && <button className="btn sm glass" onClick={() => void window.lumina.openExternal(v.link)}><IExternal size={14} /> {siteOf(v.link)}</button>}
        </div>
      </div>
      {v.state !== 'done' && <p className="share-wait"><Spinner /> {v.state === 'picture' ? 'Comparing the picture with anime scenes…' : 'Looking for the title…'}</p>}
      {v.found.length > 0 && (
        <>
          <h4>{v.found.length === 1 ? 'Is it this one?' : 'Which ones do you want?'}</h4>
          {v.found.map((f) => <Line key={f.media.id} v={v} f={f} />)}
        </>
      )}
      {v.state === 'done' && v.note && <p className="muted">{v.note}</p>}
      {v.state === 'done' && v.picture && !looked && (
        <>
          <button className="btn glass" onClick={() => void searchPicture(v)}><IFilm size={16} /> Search by picture</button>
          <p className="muted small">{own ? 'This sends the picture to trace.moe, which finds the anime a scene is from. ' : 'This asks trace.moe which anime the cover is from. '}Pictures without text or borders work best.</p>
        </>
      )}
      <form className="share-search" onSubmit={(e) => (e.preventDefault(), void look())}>
        <input className="input glass" placeholder="Not there? Type the name" value={text} onChange={(e) => setText(e.target.value)} aria-label="Name of the anime or manga" />
        <button className="btn glass" disabled={busy || !text.trim()} aria-label="Search">{busy ? <Spinner /> : <ISearch size={16} />}</button>
      </form>
      {typed && (typed.length ? typed.map((m) => <Line key={m.id} v={v} f={{ media: m, sure: false }} plain />) : <p className="muted">Nothing found with that name.</p>)}
      <div className="form-actions">
        <button className="btn glass" onClick={openShares}>All videos</button>
        <button className="btn primary" onClick={closeShares}>Done</button>
      </div>
    </Modal>
  );
}

function Line({ v, f, plain }: { v: ShareView; f: FoundTitle; plain?: boolean }) {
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
  const why = f.alike ? `Looks like it: ${Math.round(f.alike * 100)}%${f.episode ? `, episode ${f.episode}` : ''}` : plain ? '' : f.sure ? 'Named in the video' : 'Maybe';
  return (
    <div className="share-line">
      <button className="share-title" onClick={() => go(m.id)} title="Open its page">
        {m.coverImage?.large ? <img src={m.coverImage.large} alt="" loading="lazy" /> : <i />}
        <span>
          <b>{titleOf(m)}</b>
          <small>{[kind === 'manga' ? 'Manga' : 'Anime', formatLabel(m.format) !== 'Manga' && formatLabel(m.format), m.seasonYear ?? m.startDate?.year].filter(Boolean).join(' · ')}</small>
          {why && <small className="muted">{why}</small>}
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
  const paste = (e: React.ClipboardEvent) => {
    const pic = [...e.clipboardData.files].find((f) => f.type.startsWith('image/'));
    if (!pic) return;
    e.preventDefault();
    sharePicture(pic);
  };
  return (
    <Modal title="From your videos" onClose={closeShares}>
      <p className="muted small">
        {phone ? 'In YouTube, TikTok or Instagram, tap Share on a video and choose Lumina. It finds the anime or manga and saves it to Plan to watch or Plan to read. Screenshots work too.' : 'Paste the link of a YouTube, TikTok or Instagram video, or a screenshot. Lumina finds the anime or manga and saves the ones you pick.'}
      </p>
      <form className="share-search" onSubmit={(e) => (e.preventDefault(), add())}>
        <input className="input glass" placeholder="Link of a video" value={text} onChange={(e) => setText(e.target.value)} onPaste={paste} aria-label="Link of a video" />
        <button className="btn primary" disabled={!text.trim()}>Find</button>
      </form>
      <button className="btn glass" onClick={() => file.current?.click()}><IFilm size={16} /> Find by picture</button>
      <input ref={file} type="file" accept="image/*" hidden onChange={(e) => (e.target.files?.[0] && sharePicture(e.target.files[0]), (e.target.value = ''))} />
      {list.length > 0 && <h4>Shared before</h4>}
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
