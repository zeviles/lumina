import { useCallback, useEffect, useRef, useState } from 'react';
import Hls, { FetchLoader } from 'hls.js';
import { closePlayer, openPlayer, type PlayerProps } from '../nav';
import { addHistory, getState, setState, updateSettings, useAppState } from '../state';
import { loadSubtitle, playableUrl, sortStreams, sourceStreams, vttBlobUrl } from '../lib/extensions';
import { syncProgress } from '../lib/anilist';
import { toast } from '../lib/toast';
import { cx, formatTime } from '../lib/util';
import type { ExtStream } from '../types';
import { AudioToggle, Spinner } from '../components/ui';
import { IBack, ICC, IFrame, IFull, IMute, INext, IPause, IPlay, IPrev, ISkip, IVolume } from '../components/icons';

interface SubTrack {
  label: string;
  lang?: string;
  src: string;
}

interface SkipRange {
  type: 'op' | 'ed';
  start: number;
  end: number;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];
type Fit = 'contain' | 'cover' | 'fill';
const FIT_LABEL: Record<Fit, string> = { contain: 'Fit', cover: 'Zoom', fill: 'Stretch' };

/** AniSkip opening / ending timestamps (https://aniskip.com). */
async function fetchSkipTimes(malId: number, episode: number, length: number): Promise<SkipRange[]> {
  const url = `https://api.aniskip.com/v2/skip-times/${malId}/${episode}?types[]=op&types[]=ed&types[]=mixed-op&types[]=mixed-ed&episodeLength=${Math.round(length)}`;
  const res = await fetch(await playableUrl(url));
  if (!res.ok) return [];
  const j = await res.json();
  return (j.results ?? []).map((r: any) => ({
    type: String(r.skipType).includes('ed') ? 'ed' : 'op',
    start: r.interval.startTime,
    end: r.interval.endTime,
  }));
}

export function Player(props: PlayerProps) {
  const audio = useAppState((s) => s.settings.audio);
  const online = props.kind === 'online';

  // What episode are we on?
  const ep = online ? props.episodes[props.index] : null;
  const task = online ? null : props.task;
  const mediaId = online ? props.mediaId : props.task.mediaId;
  const title = online ? props.title : props.task.title;
  const totalEpisodes = online ? props.totalEpisodes : props.task.totalEpisodes;
  const epNumber = online ? ep!.number : props.task.episode;
  const epTitle = online ? ep!.title : props.task.episodeTitle;
  const malId = online ? props.malId : null;
  const cover = online ? props.cover : props.task.cover;
  const queueIdx = online ? -1 : props.queue.findIndex((t) => t.id === props.task.id);
  const hasPrev = online ? props.index > 0 : queueIdx > 0;
  const hasNext = online ? props.index < props.episodes.length - 1 : queueIdx >= 0 && queueIdx < props.queue.length - 1;

  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const syncedRef = useRef(false);
  const pendingSeek = useRef<number | null>(null);
  const lastSave = useRef(0);

  const [streams, setStreams] = useState<ExtStream[] | null>(null);
  const [streamIdx, setStreamIdx] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => Number(localStorage.getItem('lumina.volume') ?? 1));
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const [subs, setSubs] = useState<SubTrack[]>([]);
  const [activeSub, setActiveSub] = useState(-1);
  const [showControls, setShowControls] = useState(true);
  const [menu, setMenu] = useState<'none' | 'subs' | 'quality' | 'speed'>('none');
  const [fit, setFit] = useState<Fit>('contain');
  const [subDelay, setSubDelay] = useState(0);
  const [skips, setSkips] = useState<SkipRange[]>([]);
  const [brightness, setBrightness] = useState(1);
  const [gesture, setGesture] = useState<{ kind: 'vol' | 'bright'; value: number } | null>(null);
  const subScale = useAppState((s) => s.settings.subScale);
  const autoSkip = useAppState((s) => s.settings.autoSkipIntro);
  const scrubOn = useAppState((s) => s.settings.scrubPreview);
  const skippedRef = useRef(new Set<number>());
  const prefetched = useRef(false);
  const subFileRef = useRef<HTMLInputElement>(null);
  const srcInfo = useRef<{ src: string; isHls: boolean } | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  const drag = useRef<{ x: number; y: number; base: number; kind: 'vol' | 'bright' | null; moved: boolean } | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);
  const pointerType = useRef('mouse');
  const lastTap = useRef(0);
  const tapTimer = useRef<number | undefined>(undefined);
  const [seekFlash, setSeekFlash] = useState<{ dir: number; at: number } | null>(null);

  const watchKey = `${mediaId}:${epNumber}`;

  const savePosition = useCallback(() => {
    const v = videoRef.current;
    if (!v || !v.duration || v.currentTime < 5) return;
    const watch = { ...getState().watch, [watchKey]: { t: v.currentTime, d: v.duration, at: Date.now() } };
    setState('watch', watch);
  }, [watchKey]);

  const goTo = useCallback(
    (delta: number) => {
      savePosition();
      if (props.kind === 'online') {
        const index = props.index + delta;
        if (index >= 0 && index < props.episodes.length) openPlayer({ ...props, index });
      } else {
        const next = props.queue[queueIdx + delta];
        if (next) openPlayer({ ...props, task: next });
      }
    },
    [props, queueIdx, savePosition],
  );

  useEffect(() => {
    addHistory({
      mediaId,
      kind: 'anime',
      title,
      cover,
      number: epNumber,
      label: epTitle,
      extId: online ? props.extId : undefined,
      itemId: online ? props.itemId : undefined,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaId, epNumber]);

  // 1) Find streams for the episode (online), again when Sub/Dub changes.
  useEffect(() => {
    syncedRef.current = false;
    prefetched.current = false;
    skippedRef.current = new Set();
    setSkips([]);
    if (props.kind !== 'online') return;
    let alive = true;
    setStreams(null);
    setError('');
    setLoading(true);
    sourceStreams(props.extId, ep!.id, audio)
      .then((list) => {
        if (!alive) return;
        const sorted = sortStreams(list ?? [], audio);
        if (!sorted.length) throw new Error('No playable streams found for this episode.');
        if (sorted[0].audio && sorted[0].audio !== audio) toast(`No ${audio.toUpperCase()} version found, playing ${sorted[0].audio.toUpperCase()}`);
        setStreams(sorted);
        setStreamIdx(0);
      })
      .catch((e) => alive && (setError(e.message), setLoading(false)));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.kind === 'online' ? props.extId : '', ep?.id, task?.id, audio]);

  // 2) Attach the source to the <video>.
  const stream = streams?.[streamIdx];
  const sourceKey = online ? (stream ? stream.url : '') : task!.id;
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !sourceKey) return;
    let hls: Hls | null = null;
    let alive = true;
    const blobUrls: string[] = [];
    setLoading(true);
    setError('');
    (async () => {
      let src: string;
      let isHls: boolean;
      let subList: SubTrack[];
      if (task) {
        src = `${window.lumina.dlBase}${task.id}/${task.entry}`;
        isHls = task.kind === 'hls';
        subList = await Promise.all(
          task.subtitles.map(async (s) => ({ label: s.label ?? s.lang ?? 'Subtitles', lang: s.lang, src: await loadSubtitle(`${window.lumina.dlBase}${task.id}/${s.file}`) })),
        );
      } else {
        src = await playableUrl(stream!.url, stream!.headers);
        isHls = stream!.type === 'hls';
        subList = (
          await Promise.all(
            (stream!.subtitles ?? []).map(async (s): Promise<SubTrack | null> => {
              try {
                return { label: s.label ?? s.lang ?? 'Subtitles', lang: s.lang, src: await loadSubtitle(s.url, stream!.headers) };
              } catch {
                return null;
              }
            }),
          )
        ).filter((s): s is SubTrack => !!s);
      }
      if (!alive) return;
      blobUrls.push(...subList.map((s) => s.src));
      setSubs(subList);
      const english = subList.findIndex((s) => /^en/i.test(s.lang ?? '') || /english/i.test(s.label));
      setActiveSub(subList.length ? (english >= 0 ? english : 0) : -1);

      srcInfo.current = { src, isHls };
      if (isHls && Hls.isSupported()) {
        hls = new Hls({ loader: FetchLoader as any, maxBufferLength: 60 });
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls?.recoverMediaError();
          else {
            setError(`Playback failed: ${data.details}`);
            setLoading(false);
          }
        });
        hls.loadSource(src);
        hls.attachMedia(v);
      } else {
        v.src = src;
      }
      v.play().catch(() => {});
    })().catch((e) => {
      setError(e.message);
      setLoading(false);
    });
    return () => {
      alive = false;
      savePosition();
      hls?.destroy();
      v.removeAttribute('src');
      v.load();
      blobUrls.forEach((u) => URL.revokeObjectURL(u));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  // Subtitles: the browser only parses the track; we draw the text ourselves (cleaner, it can move above
  // the control bar, and it supports a delay offset).
  const [cueText, setCueText] = useState('');
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    setCueText('');
    let raf = 0;
    let last = '';
    const tick = () => {
      raf = requestAnimationFrame(tick);
      const track = activeSub >= 0 ? v.textTracks[activeSub] : null;
      for (let i = 0; i < v.textTracks.length; i++) {
        const want = i === activeSub ? 'hidden' : 'disabled';
        if (v.textTracks[i].mode !== want) v.textTracks[i].mode = want;
      }
      const cues = track?.cues;
      let text = '';
      if (cues) {
        const t = v.currentTime - subDelay;
        const parts: string[] = [];
        for (let i = 0; i < cues.length; i++) {
          const c = cues[i] as VTTCue;
          if (c.startTime <= t && c.endTime > t) parts.push(c.text);
        }
        text = parts.join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '');
      }
      if (text !== last) {
        last = text;
        setCueText(text);
      }
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [activeSub, subs, subDelay]);

  const loadSubFile = async (f: File) => {
    try {
      const src = vttBlobUrl(await f.text());
      setSubs((prev) => [...prev, { label: f.name.replace(/\.[^.]+$/, ''), src }]);
      setActiveSub(subs.length);
      toast(`Loaded subtitles: ${f.name}`, 'success');
    } catch (e: any) {
      toast(`Couldn't read that subtitle file: ${e.message}`, 'error');
    }
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = volume;
    v.muted = muted;
    localStorage.setItem('lumina.volume', String(volume));
  }, [volume, muted]);
  useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = rate;
  }, [rate, sourceKey]);

  // Video events
  const onLoadedMetadata = () => {
    const v = videoRef.current!;
    setDuration(v.duration);
    if (malId && !skips.length) {
      fetchSkipTimes(malId, Math.floor(epNumber), v.duration).then(setSkips, () => setSkips([]));
    }
    if (pendingSeek.current != null) {
      v.currentTime = pendingSeek.current;
      pendingSeek.current = null;
      return;
    }
    const w = getState().watch[watchKey];
    if (w && w.t > 15 && w.t < v.duration - 60) {
      v.currentTime = w.t;
      toast(`Resumed at ${formatTime(w.t)}`);
    }
  };

  const onTimeUpdate = () => {
    const v = videoRef.current!;
    setTime(v.currentTime);
    if (v.buffered.length) setBuffered(v.buffered.end(v.buffered.length - 1));
    if (Date.now() - lastSave.current > 5000) {
      lastSave.current = Date.now();
      savePosition();
    }
    const s = getState();
    // Intro / outro skipping
    const sk = skips.findIndex((r) => v.currentTime >= r.start && v.currentTime < r.end - 1);
    if (sk >= 0 && s.settings.autoSkipIntro && !skippedRef.current.has(sk)) {
      skippedRef.current.add(sk);
      v.currentTime = skips[sk].end;
      toast(skips[sk].type === 'op' ? 'Skipped intro' : 'Skipped outro');
    }
    // Resolve the next episode's streams ahead of time.
    if (!prefetched.current && props.kind === 'online' && hasNext && v.duration > 0 && v.currentTime / v.duration > 0.7) {
      prefetched.current = true;
      void sourceStreams(props.extId, props.episodes[props.index + 1].id, audio).catch(() => {});
    }
    if (!syncedRef.current && v.duration > 0 && v.currentTime / v.duration >= s.settings.syncThreshold) {
      syncedRef.current = true;
      if (s.auth && s.settings.autoSync && mediaId > 0) {
        syncProgress(mediaId, epNumber, totalEpisodes)
          .then((r) => r && toast(`AniList updated: episode ${epNumber}${r.status === 'COMPLETED' ? ' (completed!)' : ''}${r.pending ? ' (will sync when online)' : ''}`, 'success'))
          .catch((e) => toast(`AniList sync failed: ${e.message}`, 'error'));
      }
    }
  };

  const onEnded = () => {
    savePosition();
    if (hasNext && getState().settings.autoNext) goTo(1);
  };

  // Controls
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };
  const seek = (t: number) => {
    const v = videoRef.current;
    if (v) v.currentTime = Math.max(0, Math.min(v.duration || 0, t));
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrapRef.current?.requestFullscreen();
  };
  const close = () => {
    savePosition();
    if (document.fullscreenElement) void document.exitFullscreen();
    closePlayer();
  };

  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
      const v = videoRef.current;
      if (!v) return;
      switch (e.key) {
        case ' ':
        case 'k':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowRight':
          seek(v.currentTime + (e.shiftKey ? 30 : 5));
          break;
        case 'ArrowLeft':
          seek(v.currentTime - (e.shiftKey ? 30 : 5));
          break;
        case 'ArrowUp':
          e.preventDefault();
          setVolume((x) => Math.min(1, x + 0.05));
          break;
        case 'ArrowDown':
          e.preventDefault();
          setVolume((x) => Math.max(0, x - 0.05));
          break;
        case 'f':
          toggleFullscreen();
          break;
        case 'm':
          setMuted((x) => !x);
          break;
        case 's': {
          const r = skips.find((x) => v.currentTime >= x.start && v.currentTime < x.end);
          seek(r ? r.end : v.currentTime + 85);
          break;
        }
        case ',':
          if (v.paused) seek(v.currentTime - 1 / 24);
          break;
        case '.':
          if (v.paused) seek(v.currentTime + 1 / 24);
          break;
        case '[':
          setRate((r) => SPEEDS[Math.max(0, SPEEDS.indexOf(r) - 1)] ?? 1);
          break;
        case ']':
          setRate((r) => SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(r) + 1)] ?? 1);
          break;
        case 'z':
          setSubDelay((d) => Math.round((d - 0.1) * 10) / 10);
          break;
        case 'x':
          setSubDelay((d) => Math.round((d + 0.1) * 10) / 10);
          break;
        case 'a':
          setFit((f) => (f === 'contain' ? 'cover' : f === 'cover' ? 'fill' : 'contain'));
          break;
        case 'n':
          if (hasNext) goTo(1);
          break;
        case 'Escape':
          if (!document.fullscreenElement) close();
          break;
      }
      poke();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => () => savePosition(), [savePosition]);
  useEffect(() => {
    window.lumina.playerMode?.(true);
    return () => window.lumina.playerMode?.(false);
  }, []);

  const poke = () => {
    setShowControls(true);
    clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setShowControls(false);
        setMenu('none');
      }
    }, 2800);
  };

  // Touch: tap shows/hides controls, double-tap left/right seeks 10s,
  // vertical swipe on the left half = brightness, right half = volume.
  const onVideoDown = (e: React.PointerEvent<HTMLVideoElement>) => {
    pointerType.current = e.pointerType;
    if (e.pointerType === 'mouse') return;
    const r = e.currentTarget.getBoundingClientRect();
    const left = e.clientX < r.left + r.width / 2;
    drag.current = { x: e.clientX, y: e.clientY, base: left ? brightness : volume, kind: null, moved: false };
    (drag.current as any).left = left;
  };
  const onVideoMove = (e: React.PointerEvent<HTMLVideoElement>) => {
    const d = drag.current;
    if (!d || e.pointerType === 'mouse') return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.kind) {
      if (Math.abs(dy) < 14 || Math.abs(dy) < Math.abs(dx)) return;
      d.kind = (d as any).left ? 'bright' : 'vol';
    }
    d.moved = true;
    const h = e.currentTarget.getBoundingClientRect().height;
    if (d.kind === 'vol') {
      const v = Math.max(0, Math.min(1, d.base - (dy / h) * 1.3));
      setVolume(v);
      setMuted(false);
      setGesture({ kind: 'vol', value: v });
    } else {
      const v = Math.max(0.25, Math.min(1.5, d.base - (dy / h) * 1.5));
      setBrightness(v);
      setGesture({ kind: 'bright', value: v });
    }
  };
  const onVideoTap = (e: React.PointerEvent<HTMLVideoElement>) => {
    if (e.pointerType === 'mouse') return;
    const d = drag.current;
    drag.current = null;
    if (d?.moved) {
      setTimeout(() => setGesture(null), 500);
      return;
    }
    const now = Date.now();
    if (now - lastTap.current < 300) {
      clearTimeout(tapTimer.current);
      lastTap.current = 0;
      const r = e.currentTarget.getBoundingClientRect();
      const dir = e.clientX < r.left + r.width / 2 ? -10 : 10;
      seek((videoRef.current?.currentTime ?? 0) + dir);
      setSeekFlash({ dir, at: now });
      return;
    }
    lastTap.current = now;
    tapTimer.current = window.setTimeout(() => {
      if (showControls && playing) {
        setShowControls(false);
        setMenu('none');
      } else poke();
    }, 260);
  };
  const onWheel = (e: React.WheelEvent) => {
    if ((e.target as HTMLElement).closest('.player-bottom, .menu')) return;
    setVolume((v) => Math.max(0, Math.min(1, v + (e.deltaY < 0 ? 0.05 : -0.05))));
    setMuted(false);
    setGesture({ kind: 'vol', value: Math.max(0, Math.min(1, volume + (e.deltaY < 0 ? 0.05 : -0.05))) });
    poke();
  };
  useEffect(() => {
    if (!gesture || drag.current) return;
    const t = setTimeout(() => setGesture(null), 700);
    return () => clearTimeout(t);
  }, [gesture]);
  const activeSkip = skips.find((r) => time >= r.start && time < r.end - 1);
  useEffect(() => {
    if (!seekFlash) return;
    const t = setTimeout(() => setSeekFlash(null), 600);
    return () => clearTimeout(t);
  }, [seekFlash]);

  const changeAudio = () => {
    // keep position when switching Sub <-> Dub
    pendingSeek.current = videoRef.current?.currentTime ?? null;
  };

  const pct = duration ? (time / duration) * 100 : 0;
  const bufPct = duration ? (buffered / duration) * 100 : 0;

  return (
    <div
      ref={wrapRef}
      className={cx('player', (!showControls && playing) && 'hide-ui', loading && 'is-loading')}
      onMouseMove={poke}
      onMouseLeave={() => playing && setShowControls(false)}
      onWheel={onWheel}
      style={{ ['--sub-scale' as any]: subScale }}
    >
      <video
        ref={videoRef}
        crossOrigin="anonymous"
        style={{ objectFit: fit, filter: brightness !== 1 ? `brightness(${brightness})` : undefined }}
        onPointerDown={onVideoDown}
        onPointerMove={onVideoMove}
        onPointerUp={onVideoTap}
        onPointerCancel={() => (drag.current = null)}
        onClick={() => pointerType.current === 'mouse' && togglePlay()}
        onDoubleClick={() => pointerType.current === 'mouse' && toggleFullscreen()}
        onPlay={() => (setPlaying(true), poke())}
        onPause={() => (setPlaying(false), setShowControls(true))}
        onWaiting={() => setLoading(true)}
        onPlaying={() => setLoading(false)}
        onCanPlay={() => setLoading(false)}
        onLoadedMetadata={onLoadedMetadata}
        onTimeUpdate={onTimeUpdate}
        onEnded={onEnded}
        onError={() => {
          if (!videoRef.current?.src) return;
          setError('This video format could not be played.');
          setLoading(false);
        }}
      >
        {subs.map((s, i) => (
          <track key={s.src} kind="subtitles" src={s.src} label={s.label} srcLang={s.lang} />
        ))}
      </video>

      {loading && !error && (
        <div className="player-center">
          <Spinner size={46} />
        </div>
      )}
      {error && (
        <div className="player-center">
          <div className="player-error glass strong">
            <b>Can't play this episode</b>
            <span>{error}</span>
            <div className="row-actions">
              {streams && streamIdx < streams.length - 1 && (
                <button className="btn primary" onClick={() => setStreamIdx(streamIdx + 1)}>
                  Try next stream
                </button>
              )}
              <button className="btn glass" onClick={close}>Close</button>
            </div>
          </div>
        </div>
      )}

      {cueText && activeSub >= 0 && <div className={cx('subs-overlay', (showControls || !playing) && 'lift')}>{cueText}</div>}
      {gesture && (
        <div className="gesture-hud glass strong">
          {gesture.kind === 'vol' ? <IVolume size={18} /> : <span>☀</span>}
          <div className="gesture-bar">
            <span style={{ width: `${Math.round((gesture.kind === 'vol' ? gesture.value : (gesture.value - 0.25) / 1.25) * 100)}%` }} />
          </div>
        </div>
      )}
      {activeSkip && !autoSkip && (
        <button className="skip-chip btn primary" onClick={() => seek(activeSkip.end)}>
          <ISkip size={16} /> {activeSkip.type === 'op' ? 'Skip intro' : 'Skip outro'}
        </button>
      )}
      {seekFlash && <div className={cx('seek-flash', seekFlash.dir < 0 ? 'left' : 'right')}>{seekFlash.dir < 0 ? '« 10s' : '10s »'}</div>}
      <div className="touch-center">
        <button className="icon-btn" onClick={() => goTo(-1)} disabled={!hasPrev} aria-label="Previous episode">
          <IPrev size={26} />
        </button>
        <button className="icon-btn big" onClick={togglePlay} aria-label="Play/Pause">
          {playing ? <IPause size={34} /> : <IPlay size={34} />}
        </button>
        <button className="icon-btn" onClick={() => goTo(1)} disabled={!hasNext} aria-label="Next episode">
          <INext size={26} />
        </button>
      </div>
      <div className="player-top">
        <button className="icon-btn glass" onClick={close} aria-label="Close player">
          <IBack size={20} />
        </button>
        <div className="player-title">
          <b>{title}</b>
          <span>
            Episode {epNumber}
            {epTitle ? ` · ${epTitle}` : ''}
            {task ? ' · Offline' : ''}
          </span>
        </div>
        <div className="spacer" />
        {online && <AudioToggle size="sm" onChange={changeAudio} />}
      </div>

      <div className="player-bottom glass strong" onClick={(e) => e.stopPropagation()}>
        <div
          className="seek"
          onPointerMove={(e) => {
            if (!duration) return;
            const r = e.currentTarget.getBoundingClientRect();
            const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
            setHover({ x: e.clientX - r.left, t: f * duration });
          }}
          onPointerLeave={() => setHover(null)}
        >
          <div className="seek-buf" style={{ width: `${bufPct}%` }} />
          <div className="seek-fill" style={{ width: `${pct}%` }} />
          {skips.map((r, i) => (
            <div key={i} className="seek-skip" style={{ left: `${(r.start / (duration || 1)) * 100}%`, width: `${((r.end - r.start) / (duration || 1)) * 100}%` }} />
          ))}
          {hover && <ScrubPreview info={srcInfo.current} t={hover.t} x={hover.x} enabled={scrubOn} />}
          <input
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={time}
            onChange={(e) => seek(Number(e.target.value))}
            aria-label="Seek"
          />
        </div>
        <div className="controls">
          <button className="icon-btn" onClick={() => goTo(-1)} disabled={!hasPrev} title="Previous episode">
            <IPrev size={20} />
          </button>
          <button className="icon-btn big" onClick={togglePlay} title="Play/Pause (Space)">
            {playing ? <IPause size={24} /> : <IPlay size={24} />}
          </button>
          <button className="icon-btn" onClick={() => goTo(1)} disabled={!hasNext} title="Next episode (N)">
            <INext size={20} />
          </button>
          <div className="volume">
            <button className="icon-btn" onClick={() => setMuted(!muted)} title="Mute (M)">
              {muted || volume === 0 ? <IMute size={20} /> : <IVolume size={20} />}
            </button>
            <input type="range" min={0} max={1} step={0.01} value={muted ? 0 : volume} onChange={(e) => (setVolume(Number(e.target.value)), setMuted(false))} aria-label="Volume" />
          </div>
          <span className="time">
            {formatTime(time)} / {formatTime(duration)}
          </span>
          <div className="spacer" />
          {!skips.length && (
            <button className="btn sm glass" onClick={() => seek(time + 85)} title="Skip 85 seconds (S)">
              <ISkip size={16} /> +85s
            </button>
          )}
          <button className="btn sm glass" onClick={() => setFit((f) => (f === 'contain' ? 'cover' : f === 'cover' ? 'fill' : 'contain'))} title="Aspect ratio (A)">
            <IFrame size={16} /> {FIT_LABEL[fit]}
          </button>
          <div className="menu-wrap">
            <button className={cx('icon-btn', activeSub >= 0 && 'active')} onClick={() => setMenu(menu === 'subs' ? 'none' : 'subs')} title="Subtitles">
              <ICC size={20} />
            </button>
            {menu === 'subs' && (
              <div className="menu glass strong">
                <button className={cx(activeSub === -1 && 'on')} onClick={() => (setActiveSub(-1), setMenu('none'))}>Off</button>
                {subs.map((s, i) => (
                  <button key={s.src} className={cx(activeSub === i && 'on')} onClick={() => (setActiveSub(i), setMenu('none'))}>
                    {s.label}
                  </button>
                ))}
                {!subs.length && <span className="muted small">No subtitle tracks</span>}
                <button onClick={() => subFileRef.current?.click()}>Load file… (SRT / VTT / ASS)</button>
                <div className="menu-row">
                  <span>Delay</span>
                  <button onClick={() => setSubDelay((d) => Math.round((d - 0.1) * 10) / 10)} title="Z">−</button>
                  <b>{subDelay.toFixed(1)}s</b>
                  <button onClick={() => setSubDelay((d) => Math.round((d + 0.1) * 10) / 10)} title="X">+</button>
                </div>
                <div className="menu-row">
                  <span>Size</span>
                  <button onClick={() => updateSettings({ subScale: Math.max(0.6, Math.round((subScale - 0.1) * 10) / 10) })}>−</button>
                  <b>{Math.round(subScale * 100)}%</b>
                  <button onClick={() => updateSettings({ subScale: Math.min(2, Math.round((subScale + 0.1) * 10) / 10) })}>+</button>
                </div>
              </div>
            )}
          </div>
          {streams && streams.length > 1 && (
            <div className="menu-wrap">
              <button className="btn sm glass" onClick={() => setMenu(menu === 'quality' ? 'none' : 'quality')}>
                {stream?.quality ?? 'Auto'}
              </button>
              {menu === 'quality' && (
                <div className="menu glass strong">
                  {streams.map((s, i) => (
                    <button
                      key={s.url + i}
                      className={cx(i === streamIdx && 'on')}
                      onClick={() => {
                        pendingSeek.current = videoRef.current?.currentTime ?? null;
                        setStreamIdx(i);
                        setMenu('none');
                      }}
                    >
                      {s.quality ?? `Stream ${i + 1}`} {s.audio ? `· ${s.audio.toUpperCase()}` : ''}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <div className="menu-wrap">
            <button className="btn sm glass" onClick={() => setMenu(menu === 'speed' ? 'none' : 'speed')}>
              {rate}×
            </button>
            {menu === 'speed' && (
              <div className="menu glass strong">
                {SPEEDS.map((r) => (
                  <button key={r} className={cx(rate === r && 'on')} onClick={() => (setRate(r), setMenu('none'))}>
                    {r}×
                  </button>
                ))}
              </div>
            )}
          </div>
          <input
            ref={subFileRef}
            type="file"
            accept=".srt,.vtt,.ass,.ssa,text/vtt"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (f) void loadSubFile(f);
              setMenu('none');
            }}
          />
          <button className="icon-btn" onClick={toggleFullscreen} title="Fullscreen (F)">
            <IFull size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Thumbnail above the seek bar: a second, muted, low-quality copy of the video seeked to the hovered time. */
function ScrubPreview({ info, t, x, enabled }: { info: { src: string; isHls: boolean } | null; t: number; x: number; enabled: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const busy = useRef(false);
  const want = useRef(t);
  want.current = t;
  useEffect(() => {
    const v = ref.current;
    if (!v || !info || !enabled) return;
    let hls: Hls | null = null;
    if (info.isHls && Hls.isSupported()) {
      hls = new Hls({ loader: FetchLoader as any, startLevel: 0, capLevelToPlayerSize: true, maxBufferLength: 4, maxMaxBufferLength: 8 });
      hls.loadSource(info.src);
      hls.attachMedia(v);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (hls) hls.currentLevel = 0;
      });
    } else v.src = info.src;
    const onSeeked = () => {
      busy.current = false;
      if (Math.abs(v.currentTime - want.current) > 2) seekTo();
    };
    const seekTo = () => {
      if (busy.current || v.readyState < 1) return;
      busy.current = true;
      v.currentTime = want.current;
    };
    v.addEventListener('seeked', onSeeked);
    v.addEventListener('loadedmetadata', seekTo);
    (v as any).__seek = seekTo;
    return () => {
      v.removeEventListener('seeked', onSeeked);
      v.removeEventListener('loadedmetadata', seekTo);
      hls?.destroy();
      v.removeAttribute('src');
      v.load();
    };
  }, [info, enabled]);
  useEffect(() => {
    (ref.current as any)?.__seek?.();
  }, [t]);
  return (
    <div className="scrub-preview" style={{ left: x }}>
      {enabled && info && <video ref={ref} muted playsInline preload="metadata" crossOrigin="anonymous" />}
      <span>{formatTime(t)}</span>
    </div>
  );
}
