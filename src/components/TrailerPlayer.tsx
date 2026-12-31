import { SourceImg } from './Cover';
// Trailer player with Lumina's own controls. YouTube's player runs underneath with its interface switched off and
// cropped away; it's driven over postMessage (the IFrame API protocol), and the artwork covers it whenever it's
// paused or finished so YouTube's pause screen ("More videos") never shows.
import { useEffect, useRef, useState } from 'react';

const fmt = (s: number) => {
  if (!Number.isFinite(s) || s < 0) s = 0;
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** `onFail`: the video is gone or may not be shown outside YouTube. */
export function TrailerPlayer({ id, cover, onFail }: { id: string; cover?: string; onFail?: () => void }) {
  const failRef = useRef(onFail);
  failRef.current = onFail;
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [state, setState] = useState(-1); // -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering
  const [time, setTime] = useState(0);
  const [dur, setDur] = useState(0);
  const [muted, setMuted] = useState(false);
  const [vol, setVol] = useState(100);
  const [idle, setIdle] = useState(false);
  const [seeking, setSeeking] = useState<number | null>(null);
  const idleT = useRef<number | undefined>(undefined);

  const origin = /^https?:/.test(location.origin) ? location.origin : '';
  const src =
    `https://www.youtube-nocookie.com/embed/${id}?enablejsapi=1&autoplay=1&controls=0&disablekb=1&fs=0&modestbranding=1` +
    `&playsinline=1&rel=0&iv_load_policy=3&cc_load_policy=0${origin ? `&origin=${encodeURIComponent(origin)}` : ''}`;

  const cmd = (func: string, args: unknown[] = []) =>
    frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'command', func, args, id: 1, channel: 'widget' }), '*');

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      let d: any;
      try {
        d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (d?.event === 'onReady') setReady(true);
      if (d?.event === 'onError') failRef.current?.();
      if (d?.event === 'onStateChange') setState(Number(d.info));
      if (d?.event === 'infoDelivery' && d.info) {
        const i = d.info;
        if (typeof i.currentTime === 'number') setTime(i.currentTime);
        if (typeof i.duration === 'number' && i.duration > 0) setDur(i.duration);
        if (typeof i.playerState === 'number') setState(i.playerState);
        if (typeof i.muted === 'boolean') setMuted(i.muted);
        if (typeof i.volume === 'number') setVol(i.volume);
        setReady(true);
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, []);

  // Start listening once the frame has loaded (and keep asking until YouTube answers).
  const hello = () => {
    let n = 0;
    const t = window.setInterval(() => {
      frame.current?.contentWindow?.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*');
      if (ready || ++n > 20) clearInterval(t);
    }, 250);
  };

  const playing = state === 1 || state === 3;
  const toggle = () => (playing ? cmd('pauseVideo') : state === 0 ? (cmd('seekTo', [0, true]), cmd('playVideo')) : cmd('playVideo'));
  const poke = () => {
    setIdle(false);
    clearTimeout(idleT.current);
    idleT.current = window.setTimeout(() => setIdle(true), 2200);
  };
  useEffect(() => () => clearTimeout(idleT.current), []);

  const fullscreen = () => {
    const el = box.current;
    if (!el) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen?.().catch(() => {});
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || (e.target as HTMLElement)?.closest('input, textarea, select')) return;
      if (e.key === ' ' || e.key === 'k') (e.preventDefault(), toggle());
      else if (e.key === 'm') muted ? cmd('unMute') : cmd('mute');
      else if (e.key === 'f') fullscreen();
      else if (e.key === 'ArrowRight') cmd('seekTo', [time + 5, true]);
      else if (e.key === 'ArrowLeft') cmd('seekTo', [Math.max(0, time - 5), true]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const shownTime = seeking ?? time;
  const covered = !ready || state === -1 || state === 0 || state === 2 || state === 5;
  return (
    <div ref={box} className={`tplayer${covered ? ' covered' : ''}${idle && playing ? ' idle' : ''}`} onPointerMove={poke} onPointerDown={poke}>
      <div className="tplayer-crop">
        <iframe
          ref={frame}
          title="Trailer"
          src={src}
          allow="autoplay; encrypted-media; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
          tabIndex={-1}
          onLoad={hello}
        />
      </div>
      {cover && <SourceImg className="tplayer-art" src={cover} wide={1600} none={null} />}
      <button className="tplayer-hit" onClick={toggle} onDoubleClick={fullscreen} aria-label={playing ? 'Pause' : 'Play'}>
        {!ready || state === 3 ? (
          <span className="trailer-spin" aria-hidden />
        ) : (
          !playing && (
            <span className="tplayer-big" aria-hidden>
              {state === 0 ? (
                <svg viewBox="0 0 24 24" width="34" height="34"><path d="M4 12a8 8 0 1 0 2.3-5.6M4 4v4h4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" width="34" height="34"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>
              )}
            </span>
          )
        )}
      </button>
      <div className="tplayer-bar" onClick={(e) => e.stopPropagation()}>
        <button className="tplayer-btn" onClick={toggle} aria-label={playing ? 'Pause' : 'Play'}>
          {playing ? (
            <svg viewBox="0 0 24 24" width="20" height="20"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor" /></svg>
          )}
        </button>
        <span className="tplayer-time">{fmt(shownTime)}</span>
        <input
          className="tplayer-seek"
          type="range"
          min={0}
          max={dur || 1}
          step={0.1}
          value={Math.min(shownTime, dur || 1)}
          style={{ ['--tp' as any]: `${dur ? (shownTime / dur) * 100 : 0}%` }}
          onChange={(e) => setSeeking(Number(e.target.value))}
          onPointerUp={() => {
            if (seeking != null) cmd('seekTo', [seeking, true]);
            setSeeking(null);
          }}
          onKeyUp={() => {
            if (seeking != null) cmd('seekTo', [seeking, true]);
            setSeeking(null);
          }}
          aria-label="Seek"
        />
        <span className="tplayer-time">{fmt(dur)}</span>
        <button className="tplayer-btn" onClick={() => (muted ? cmd('unMute') : cmd('mute'))} aria-label={muted ? 'Unmute' : 'Mute'}>
          {muted || vol === 0 ? (
            <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9h4l5-4v14l-5-4H4zM17 9l5 6M22 9l-5 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9h4l5-4v14l-5-4H4zM16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg>
          )}
        </button>
        <input
          className="tplayer-vol"
          type="range"
          min={0}
          max={100}
          value={muted ? 0 : vol}
          style={{ ['--tp' as any]: `${muted ? 0 : vol}%` }}
          onChange={(e) => {
            const v = Number(e.target.value);
            setVol(v);
            cmd('setVolume', [v]);
            if (v > 0 && muted) cmd('unMute');
          }}
          aria-label="Volume"
        />
        <button className="tplayer-btn" onClick={fullscreen} aria-label="Fullscreen">
          <svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
      </div>
    </div>
  );
}
