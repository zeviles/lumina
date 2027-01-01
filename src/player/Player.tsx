import { useCallback, useEffect, useRef, useState, useMemo } from 'react';
import { slowLine, videoOn } from '../lib/images';
import { warnIncognito } from '../lib/incognito';
import { shelveDone, shelveSpot } from '../lib/shelf';
import { IncognitoPill } from '../components/Incognito';
import { EndScene } from '../components/EndScene';
import { noteDone, noteTime, saveDiary } from '../lib/diary';
import { clearSpot, noteSpot } from '../lib/spot';
import Hls, { FetchLoader } from 'hls.js';
import { followPieces, PieceLoader } from '../lib/pieceLoader';
import { closePlayer, openPlayer, type PlayerProps } from '../nav';
import { addHistory, getState, isIncognito, markWatchedLocal, persistNow, setState, subscribeState, updateSettings, useAppState, type WatchPos } from '../state';
import { pickWatch } from '../lib/progressMerge';
import { forgetStreams, loadSubtitleTrack, markMirrorDead, playableUrl, preferMirror, rankStreams, stopMeasuring, type Ranked, rememberMirror, sortStreams, sourceStreams, streamUrl, notePlayback, findMapping } from '../lib/extensions';
import { addOwnSub, delayKey, ownSubs, removeOwnSub, savedDelay, savedShift, saveDelay, saveShift } from '../lib/ownSubs';
import { savedMedia, syncProgress } from '../lib/anilist';
import { dropTrial, findInRepos, keepTrial, type RepoFind } from '../lib/sourceFinder';
import { checkedStreams, dropChecked, findBestSource, forgetPick, isManualSource, linkSource, prepareEpisode, rememberPick, setManualSource, tryOn, videoSources, type FoundSource } from '../lib/autoSource';
import { splitAudio } from '../lib/audio';
import { knownSpeed, startLevel } from '../lib/warmVideo';
import { useActiveArt } from '../lib/backdrop';
import { storyOf } from '../lib/seasons';
import { dismissToast, toast } from '../lib/toast';
import { askDevices } from '../lib/devices';
import { cx, formatTime } from '../lib/util';
import { CUT_NAMES, streamCut } from '../lib/uncut';
import { SubLines, type SubRow } from './SubLines';
import { Voices, type Line as VoiceLine, type Teller } from '../voice/voices';
import { callsOf, COLORS, faceOf, wholeCast } from '../lib/speakers';
import type { Person } from '../lib/people';
import WhoPicker from './WhoPicker';
import { decodeText } from '../lib/textFile';
import { forgetLost } from '../lib/lost';
import { lendNames, meetSpeakers, namesHold, plainSpeakers, speakerKey, type Speaker } from '../lib/speakers';
import { SourceImg } from '../components/Cover';
import { nightSound, type NightSound } from './nightSound';
import { canSharpen, SHARP_MAX, sharpen } from './sharp';
import ScreenText from './ScreenText';
import Signs from './Signs';
import { checkClock, listenAhead, listenToHls, listenToVideo } from '../lib/subSound';
import { Ears, namesIn, saidShare } from '../voice/listen';
import { scout } from '../voice/scout';
import { SubSync, type Line, type Shift } from '../lib/subSync';
import { langCode, nameTracks } from '../lib/subtitles';
import { baseLang, inEnglish, myLang } from '../lib/lang';
import { mixId } from '../lib/mix';
import { fromStream, readSubs, type SubCue, subsAt } from '../lib/subCues';
import { logNote } from '../lib/diagnostics';
import { downloadAhead, onUnmeteredNetwork } from '../lib/downloads';
import type { ExtStream } from '../types';
import { AudioToggle, Spinner } from '../components/ui';
import { IBack, ICC, IFrame, IFull, IMute, INext, IPause, IPlay, IPrev, ISkip, IUsers, IVolume } from '../components/icons';
import { attachPartyPlayer, backToScreening, getParty, partyLocalAction, partySeeking, partyResync, usePartyState } from '../lib/party';
import { PartyPanel } from '../components/PartyPanel';

interface SubTrack {
  label: string;
  lang?: string;
  /** A name of its own for a subtitle file; '' for a track inside the video stream (hlsId). */
  src: string;
  cues?: SubCue[];
  /** Its signs, to be drawn in the picture (Signs.tsx). */
  ass?: string;
  /** hls.js subtitle track id, for subtitles that come inside the stream. */
  hlsId?: number;
  /** A file you added to this download yourself (ownSubs.ts): it can be removed again. */
  ownId?: string;
  /** Written down from the voices (src/voice): there is no file. */
  voice?: boolean;
}
const SPOKEN: SubTrack = { label: 'English · Spoken words', lang: 'en', src: '', voice: true };
/** Captions made for the dub itself, as far as their name says. */
const isCaptions = (s: SubTrack) => /\b(SDH|Dub)\b/.test(s.label);
/** Where your choice is kept: a dub and a sub need different subtitles. */
const pickKey = (dub: boolean) => (dub ? 'lumina.subPick.dub' : 'lumina.subPick');

/**
 * The track to show: the one you picked last time (same name, else same language), else English (the full
 * track before Signs & Songs / Forced), else the first. `want` is what was saved: JSON {lang, label}, or an older
 * plain language word.
 */
/** Seconds of video ready from here on. */
function bufferAhead(v: HTMLVideoElement): number {
  for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) return v.buffered.end(i) - v.currentTime;
  return 0;
}

function pickSub(all: SubTrack[], want: string | null, dub: boolean, voices: boolean): number {
  if (!all.length) return -1;
  const list = all.filter((s) => !s.voice);
  const spoken = all.findIndex((s) => s.voice);
  const base = (x?: string) => (x ?? '').toLowerCase().split('-')[0];
  const partial = (s: SubTrack) => /Signs|Songs|Forced/.test(s.label);
  const firstOf = (lang: string) => {
    const same = list.map((s, i) => [s, i] as const).filter(([s]) => base(s.lang) === lang);
    const full = same.filter(([s]) => !partial(s));
    // A dub's captions with a dub, and never with a sub: they don't say what the other one says.
    return (full.find(([s]) => isCaptions(s) === dub) ?? full[0] ?? same[0])?.[1] ?? -1;
  };
  if (want) {
    let w: { lang?: string; label?: string } = {};
    try {
      w = want.startsWith('{') ? JSON.parse(want) : { lang: langCode(want) ?? want };
    } catch {
      /* old value */
    }
    const exact = all.findIndex((s) => s.label === w.label && (!s.voice || voices));
    if (exact >= 0) return exact;
    const lang = base(w.lang);
    const same = lang ? firstOf(lang) : -1;
    if (same >= 0 && !(voices && lang === 'en')) return same;
  }
  const mine = myLang() === 'en' ? -1 : firstOf(baseLang(myLang()));
  if (mine >= 0) return mine;
  const en = firstOf('en');
  if (dub && voices && spoken >= 0 && !(en >= 0 && isCaptions(list[en]))) return spoken;
  return en >= 0 ? en : list.length ? 0 : -1;
}

interface SkipRange {
  type: 'op' | 'ed' | 'recap';
  start: number;
  end: number;
}

const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5];
type Fit = 'contain' | 'cover' | 'fill';
const FIT_LABEL: Record<Fit, string> = { contain: 'Fit', cover: 'Zoom', fill: 'Stretch' };

/** AniSkip opening / ending timestamps (https://aniskip.com). The API answers with one submission per type, and
 *  not always the same one, so it is asked a few times; the answer without a length filter is AniSkip's top-voted pick. */
async function fetchSkipTimes(malId: number, episode: number, length: number): Promise<SkipRange[]> {
  const url = (len: number) =>
    `https://api.aniskip.com/v2/skip-times/${malId}/${episode}?types[]=op&types[]=ed&types[]=mixed-op&types[]=mixed-ed&episodeLength=${len}`;
  const ask = async (u: string) => {
    try {
      const res = await fetch(await playableUrl(u));
      return res.ok ? (((await res.json()).results ?? []) as any[]) : [];
    } catch {
      return [];
    }
  };
  const [a, b, top] = await Promise.all([ask(url(Math.round(length))), ask(url(Math.round(length))), ask(url(0))]);
  const seen = new Map<string, any>();
  for (const r of [...top.map((x) => ({ ...x, top: true })), ...a, ...b]) {
    const id = String(r.skipId ?? JSON.stringify(r.interval));
    if (!seen.has(id)) seen.set(id, r);
  }
  return pickSkips([...seen.values()], length);
}

/** AniSkip times are crowd-submitted on one particular cut of the episode. Cuts differ a little in length
 *  (usually extra seconds after the credits), and checked against real streams the times line up as they
 *  are: they are not moved. Submissions on a cut within 40 s of this video's length count; the timing most
 *  of them agree on wins (AniSkip's top-voted pick counts extra, then the closest length). Mislabelled ones
 *  are dropped: an opening must start in the first half, an ending in the last 4 minutes. */
export function pickSkips(results: any[], length: number): SkipRange[] {
  const out: SkipRange[] = [];
  for (const type of ['op', 'ed'] as const) {
    const fits = results
      .filter((r) => (String(r.skipType).includes('ed') ? 'ed' : 'op') === type)
      .map((r) => ({
        start: Number(r.interval?.startTime),
        end: Number(r.interval?.endTime),
        d: length > 0 && Number(r.episodeLength) > 0 ? Math.abs(length - Number(r.episodeLength)) : 0,
        weight: r.top ? 3 : 1,
      }))
      .filter((r) => {
        if (!(r.end > r.start) || r.start < 0 || r.end - r.start < 10 || r.end - r.start > 200) return false;
        if (!(length > 0)) return true;
        // Another version of the episode altogether. An opening sits near the start, so extra minutes at the
        // end of a longer cut don't move it: it is allowed a wider gap than an ending.
        if (r.d > (type === 'op' ? 120 : 40) || r.start >= length - 5) return false;
        return type === 'op' ? r.start < length * 0.5 : r.start > length * 0.5 && r.end >= length - 240;
      });
    if (!fits.length) continue;
    // Submissions that agree (starts within 4 s) vote together.
    const scored = fits.map((r) => ({ r, votes: fits.filter((o) => Math.abs(o.start - r.start) <= 4).reduce((n, o) => n + o.weight, 0) }));
    scored.sort((x, y) => y.votes - x.votes || x.r.d - y.r.d);
    const best = scored[0].r;
    out.push({ type, start: best.start, end: length > 0 ? Math.min(best.end, length) : best.end });
  }
  return out;
}

/** Shows you chose to play from a source that doesn't say its audio (until Lumina closes). */
const allowUnlabelled = new Set<string>();
/** Episodes in a row that started by themselves, when the last one did, and when somebody last touched the player. */
const byItself = { count: 0, last: 0, touched: 0 };

export function Player(props: PlayerProps) {
  const audio = useAppState((s) => s.settings.audio);
  const online = props.kind === 'online';

  // What episode are we on?
  const ep = online ? props.episodes[props.index] : null;
  /** Where this episode really comes from: a list can be put together from several sources. */
  const srcId = ep?.via ?? (online ? props.extId : '');
  const task = online ? null : props.task;
  const mediaId = online ? props.mediaId : props.task.mediaId;
  const title = online ? props.title : props.task.title;
  const totalEpisodes = online ? props.totalEpisodes : props.task.totalEpisodes;
  const epNumber = online ? ep!.number : props.task.episode;
  const epTitle = online ? ep!.title : props.task.episodeTitle;
  const malId = online ? props.malId : null;
  const cover = online ? props.cover : props.task.cover;
  useActiveArt(cover);
  const queueIdx = online ? -1 : props.queue.findIndex((t) => t.id === props.task.id);
  const hasPrev = online ? props.index > 0 : queueIdx > 0;
  // The next episode is the next *number*: sources that list an episode twice (two cuts, a re-upload) used to
  // send "next" back into the same episode, so the last one seemed to loop.
  const nextIndex = online ? props.episodes.findIndex((e, i) => i > props.index && e.number > epNumber) : -1;
  const hasNext = online ? nextIndex >= 0 : queueIdx >= 0 && queueIdx < props.queue.length - 1;
  /** The last episode of the season (AniList's count), even if the source lists more after it. */
  const seasonEnd = !!totalEpisodes && Math.floor(epNumber) >= totalEpisodes;

  const wrapRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const syncedRef = useRef(false);
  const pendingSeek = useRef<number | null>(null);
  const lastSave = useRef(0);
  /**
   * Set while the stream is swapped under a playing episode (Sub ⇄ Dub, quality, failover): where it was and
   * whether it was playing. The party sees this instead of the half-loaded video, and the events the swap
   * fires (pause, seek) aren't the user's.
   */
  const swapRef = useRef<{ pos: number; paused: boolean; at: number } | null>(null);
  const beginSwap = () => {
    const v = videoRef.current;
    if (!v || !v.duration || v.currentTime < 1) return;
    if (!swapRef.current) swapRef.current = { pos: v.currentTime, paused: v.paused, at: Date.now() };
    pendingSeek.current = v.currentTime;
  };
  /** Where the swap should resume: in a party, playing time keeps running while the new stream loads. */
  const swapTarget = (rate = 1) => {
    const s = swapRef.current!;
    return s.paused || getParty().status !== 'live' ? s.pos : s.pos + ((Date.now() - s.at) / 1000) * rate;
  };

  const [streams, setStreams] = useState<ExtStream[] | null>(null);
  const [streamIdx, setStreamIdx] = useState(0);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [buffered, setBuffered] = useState(0);
  const [volume, setVolume] = useState(() => {
    const v = Number(localStorage.getItem('lumina.volume') ?? 1);
    return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 1;
  });
  const [muted, setMuted] = useState(() => localStorage.getItem('lumina.muted') === '1');
  const [rate, setRate] = useState(() => {
    const r = Number(localStorage.getItem('lumina.rate') ?? 1);
    return SPEEDS.includes(r) ? r : 1;
  });
  const [subs, setSubs] = useState<SubTrack[]>([]);
  const [activeSub, setActiveSub] = useState(-1);
  /** Subtitles that come inside the video stream (HLS), after the subtitle files. */
  const [streamSubs, setStreamSubs] = useState<SubTrack[]>([]);
  /** An English dub is playing: subtitles translated from the Japanese don't say what these voices say. */
  const dubbed = task ? task.audio === 'dub' : getState().settings.audio === 'dub' && streams?.[streamIdx]?.audio !== 'sub' && inEnglish(getState().installed[srcId]?.lang);
  const dubSubs = useAppState((s) => s.settings.dubSubs);
  /** The listening gave up on this video (its sound can't be read, or this device is too slow). */
  const [deaf, setDeaf] = useState('');
  const voices = dubbed && dubSubs === 'voices' && !deaf;
  const allSubs = [...subs, ...streamSubs, ...(dubbed ? [SPOKEN] : [])];
  /** You picked a track (or Off) for this episode: no automatic choice replaces it. */
  const subChosen = useRef(false);
  // The track you picked last time (or Off), else English, as tracks arrive.
  useEffect(() => {
    if (subChosen.current) return;
    const want = localStorage.getItem(pickKey(dubbed)) ?? (localStorage.getItem('lumina.subPick') === 'off' ? 'off' : null);
    setActiveSub(want === 'off' ? -1 : pickSub([...subs, ...streamSubs, ...(dubbed ? [SPOKEN] : [])], want, dubbed, voices));
  }, [subs, streamSubs, dubbed, voices]);
  // In-stream subtitles load only while chosen.
  useEffect(() => {
    const h = hlsRef.current;
    if (!h) return;
    const id = allSubs[activeSub]?.hlsId;
    h.subtitleTrack = id ?? -1;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeSub, streamSubs]);
  const [showControls, setShowControls] = useState(true);
  const [menu, setMenu] = useState<'none' | 'subs' | 'quality' | 'speed' | 'sleep' | 'source'>('none');
  const [fit, setFit] = useState<Fit>(() => {
    const f = localStorage.getItem('lumina.fit') as Fit | null;
    return f && f in FIT_LABEL ? f : 'contain';
  });
  // Subtitles that are early or late on a source usually are for every episode: the delay is kept per show and source.
  const delayK = delayKey(mediaId, online ? srcId : 'download');
  const [subDelay, setSubDelay] = useState(() => savedDelay(delayK));
  useEffect(() => setSubDelay(savedDelay(delayK)), [delayK]);
  const nudgeDelay = (by: number) => {
    if (voiceOn) {
      const v = Math.round((voiceLag + by) * 10) / 10;
      setVoiceLag(v);
      saveDelay(`${delayK}:voice`, v);
      return toast(`Spoken words ${v ? `${Math.abs(v).toFixed(1)} s ${v > 0 ? 'later' : 'earlier'}` : 'on time'}`, 'info', undefined, 'brief');
    }
    if (shift && !trustOwn) {
      // Lined up by itself: yours comes on top of that, for this show.
      const f = Math.round((fine + by) * 10) / 10;
      setFine(f);
      saveDelay(`${delayK}:fine`, f);
      toast(`Subtitles ${f ? `${Math.abs(f).toFixed(1)} s ${f > 0 ? 'later' : 'earlier'} than automatic` : 'as lined up automatically'}`, 'info', undefined, 'brief');
      return;
    }
    const v = Math.round((subDelay + by) * 10) / 10;
    setSubDelay(v);
    saveDelay(delayK, v);
    toast(`Subtitle delay ${v > 0 ? '+' : ''}${v.toFixed(1)} s${v ? ' (kept for this show)' : ''}`, 'info', undefined, 'brief');
  };
  // Automatic sync (subSync.ts): the shift it found for the subtitles on screen, null while it isn't sure.
  const autoSubs = useAppState((s) => s.settings.subAutoSync);
  const [found, setFound] = useState<Shift | null>(null);
  /** Seconds the player's clock runs behind the video's own (checkClock): playlists with wrong lengths. */
  const [clock, setClock] = useState(0);
  const clockRef = useRef(0);
  const [fine, setFine] = useState(() => savedDelay(`${delayK}:fine`));
  useEffect(() => setFine(savedDelay(`${delayK}:fine`)), [delayK]);
  const shift = autoSubs ? found : null;
  // A delay you set that agrees with what was found is kept as it is: you may like your lines a little late.
  const trustOwn = !!shift && shift.scale === 1 && subDelay !== 0 && Math.abs(subDelay - shift.lag) < 0.7;
  /** Where the lines go: a line of the file shows at time * scale + lag. */
  const voiceOn = !!allSubs[activeSub]?.voice;
  /** With spoken words, the signs still come from the source's English file, and its lines until the sound is heard. */
  const signSub = (() => {
    if (!voiceOn) return -1;
    const en = subs.map((s, i) => [s, i] as const).filter(([s]) => s.lang?.startsWith('en'));
    return (en.find(([s]) => s.ass && /Signs/.test(s.label)) ?? en.find(([s]) => s.ass) ?? en.find(([s]) => s.cues?.some((c) => c.sign)) ?? en[0])?.[1] ?? -1;
  })();
  /** The subtitle file in use: what gets lined up with the voices. */
  const fileSub = activeSub >= 0 && activeSub < subs.length ? activeSub : signSub;
  const [voiceLag, setVoiceLag] = useState(() => savedDelay(`${delayK}:voice`));
  useEffect(() => setVoiceLag(savedDelay(`${delayK}:voice`)), [delayK]);
  const cueAt = { scale: shift && !trustOwn ? shift.scale : 1, lag: shift ? (trustOwn ? subDelay : shift.lag + fine) : subDelay - (subs[fileSub] ? clock : 0) };
  const syncer = useRef<SubSync | null>(null);
  /** Are there subtitles to line up? Null while they're still loading. */
  const syncWanted = useRef<boolean | null>(null);
  const [skips, setSkips] = useState<SkipRange[]>([]);
  const skipLen = useRef(0); // the video length the skip times were fetched for
  const [brightness, setBrightness] = useState(1);
  const [gesture, setGesture] = useState<{ kind: 'vol' | 'bright'; value: number } | null>(null);
  const subScale = useAppState((s) => s.settings.subScale);
  const scrubOn = useAppState((s) => s.settings.scrubPreview);
  const prefetched = useRef(false);
  const linked = useRef(false);
  /** Asked the source again after every stream failed (a kept list whose links expired): once per episode. */
  const [freshTry, setFreshTry] = useState(0);
  const refetched = useRef<{ key: string; at: number }>({ key: '', at: 0 });
  /** Fresh links may be asked for once at the start, and again later in a long session (links expire). */
  const mayRefetch = (key: string) => refetched.current.key !== key || Date.now() - refetched.current.at > 4 * 60_000;
  /** Another source that has this episode and was seen playing well, kept ready for when this one fails. */
  const standby = useRef<{ key: string; at: number; found: FoundSource } | null>(null);
  /** The episode on screen now, for callbacks made once (they'd otherwise see the first episode's values). */
  const nowRef = useRef<{ extId: string; epId: string; src: string } | null>(null);
  nowRef.current = props.kind === 'online' && ep ? { extId: props.extId, epId: ep.id, src: srcId } : null;
  const nameRef = useRef('');
  nameRef.current = `${title} ep ${epNumber}`;
  const subFileRef = useRef<HTMLInputElement>(null);
  const srcInfo = useRef<{ src: string; isHls: boolean } | null>(null);
  const [hover, setHover] = useState<{ x: number; t: number } | null>(null);
  /** The main video's hls.js, for fetching the segment at a spot you're about to jump to. */
  const hlsRef = useRef<Hls | null>(null);
  const hoverWarm = useRef<number | undefined>(undefined);
  const warm85 = useRef(0);
  const warmed = useRef(new Set<string>());
  /**
   * Starts loading the video at `t` before you jump there (the proxy keeps it ready), so a skip or a click on the
   * seek bar starts at once instead of buffering. Only what isn't buffered already.
   */
  const warmAt = useCallback((t: number) => {
    const v = videoRef.current;
    const h = hlsRef.current;
    if (!v || !h) return;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= t && v.buffered.end(i) >= t + 4) return;
    const frags = h.levels[h.currentLevel >= 0 ? h.currentLevel : h.nextLoadLevel]?.details?.fragments ?? [];
    const f = frags.find((x) => x.start <= t && t < x.start + x.duration);
    if (!f?.url || !f.url.startsWith(window.lumina.proxyBase) || warmed.current.has(f.url)) return;
    warmed.current.add(f.url);
    if (warmed.current.size > 40) warmed.current.delete(warmed.current.values().next().value!);
    // The ones after it follow by themselves once the player asks for this one.
    void fetch(f.url + '&warm=1').catch(() => {});
  }, []);
  const drag = useRef<{ x: number; y: number; base: number; kind: 'vol' | 'bright' | null; moved: boolean } | null>(null);
  const [fullscreen, setFullscreen] = useState(() => window.lumina.platform === 'android');
  const hideTimer = useRef<number | undefined>(undefined);
  const pointerType = useRef('mouse');
  /** Double speed while the picture is held down. */
  const [fast, setFast] = useState(0);
  /** The press now (or just) ending was a hold: it isn't a tap or a click. */
  const held = useRef(false);
  const endHold = useRef<(() => void) | null>(null);
  useEffect(() => () => endHold.current?.(), []);
  const lastTap = useRef(0);
  const tapTimer = useRef<number | undefined>(undefined);
  const [seekFlash, setSeekFlash] = useState<{ dir: number; at: number } | null>(null);
  /** Big play/pause icon that pops in the middle when toggled. */
  const [flash, setFlash] = useState<{ play: boolean; at: number } | null>(null);
  /** Buffering for a long time: offer another stream. */
  const [stalled, setStalled] = useState(false);
  /** Seconds left before the next episode starts (after the end), or null. */
  const [upNext, setUpNext] = useState<number | null>(null);
  /** The season (or everything the source has) is watched: the end screen is up. */
  const [finished, setFinished] = useState(false);
  /** "Still watching?" is up. */
  const [still, setStill] = useState(false);
  useEffect(() => {
    const touched = () => ((byItself.count = 0), (byItself.touched = Date.now()));
    // Opened by you, not by the episode before it.
    if (Math.abs(Date.now() - byItself.last) > 60_000) touched();
    window.addEventListener('pointerdown', touched, true);
    window.addEventListener('keydown', touched, true);
    return () => {
      window.removeEventListener('pointerdown', touched, true);
      window.removeEventListener('keydown', touched, true);
    };
  }, []);
  // The pages behind it leave the line to the video.
  useEffect(() => {
    if (!online) return;
    videoOn(true);
    return () => videoOn(false);
  }, [online]);
  const mirrorSaved = useRef('');
  // The series this belongs to, so the end scene has it at once.
  useEffect(() => {
    if (mediaId > 0) void storyOf(mediaId).catch(() => {});
  }, [mediaId]);
  useEffect(() => (setFinished(false), setStill(false)), [epNumber, mediaId]);
  const [pip, setPip] = useState(false);
  /** What the player is waiting for, shown under the spinner. */
  const [phase, setPhase] = useState<'streams' | 'mirror' | 'connecting' | 'switch' | 'audio' | 'repos'>('streams');
  /** Set while moving to another source after this one failed: carry the exact moment over. */
  const carryRef = useRef(false);
  const switchingRef = useRef(false);
  /** Goes up with every new episode, source or Sub/Dub choice: a search started before that is ignored. */
  const searchId = useRef(0);
  /** Nothing plays in your audio: what can be offered instead (never started by itself). */
  const [missing, setMissing] = useState<{ unlabelled: FoundSource | null; repo: RepoFind | null; noAudio: boolean } | null>(null);
  const missingRef = useRef(missing);
  missingRef.current = missing;
  const clearMissing = () => {
    if (missingRef.current?.repo) void dropTrial(missingRef.current.repo.meta.id);
    setMissing(null);
  };
  useEffect(() => () => void (missingRef.current?.repo && dropTrial(missingRef.current.repo.meta.id)), []);
  /** Sleep timer: pause at the end of this episode ('end'), at a time (ms), or never (null). */
  const [sleep, setSleep] = useState<'end' | number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [showKeys, setShowKeys] = useState(false);
  const streamsRef = useRef<{ list: ExtStream[] | null; idx: number }>({ list: null, idx: 0 });
  streamsRef.current = { list: streams, idx: streamIdx };

  const watchKey = `${mediaId}:${epNumber}`;

  /** The saved copy this viewing started from, and this player's own last save (see progressMerge). */
  const sessionBase = useRef(0);
  const myLast = useRef<{ at: number; t: number } | null>(null);
  const sessionKey = useRef('');
  if (sessionKey.current !== watchKey) {
    sessionKey.current = watchKey;
    sessionBase.current = getState().watch[watchKey]?.at ?? 0;
    myLast.current = null;
  }

  /**
   * Saves where you are (every few seconds while playing, and on pause, seek, leaving, hiding or closing the app).
   * `final`: also write it to disk right away.
   */
  const savePosition = useCallback(
    (final = false) => {
      const v = videoRef.current;
      if (!v || !(v.duration > 0) || !Number.isFinite(v.duration)) return;
      // A swapped stream is still loading at 0:00: its real spot is the one being carried over.
      const t = swapRef.current ? swapRef.current.pos : v.currentTime;
      const prev = getState().watch[watchKey];
      // Kept in memory only, for when you turn Incognito off and want it saved after all.
      if (isIncognito()) return void (t >= 5 && shelveSpot('watch', watchKey, { t, d: v.duration, at: Date.now(), ...(syncedRef.current ? { c: 1 as const } : {}) }, prev));
      // The first seconds are no place yet, unless you went back there.
      if (t < 5 && !syncedRef.current && !(prev && myLast.current)) return;
      // This save follows on from what this device knew: its own last save, or the copy it started from.
      // A newer spot that arrived from another device meanwhile is not overruled (see progressMerge).
      const mine = !!prev && !!myLast.current && prev.at === myLast.current.at;
      const base = prev ? (mine || prev.at <= sessionBase.current ? prev.at : sessionBase.current) : 0;
      const done = prev?.c || syncedRef.current;
      if (mine && Math.abs(prev!.t - t) < 0.5 && !!prev!.c === !!done && !final) return; // paused: nothing new
      const here: WatchPos = { t, d: v.duration, at: Date.now(), ...(base ? { b: base } : {}), ...(done ? { c: 1 as const } : {}) };
      // In a watch party the host decides where everyone is: watching an episode again with friends mustn't
      // move your own saved spot backwards. (On your own, the spot is simply where you stopped.)
      const spot = getParty().status === 'live' ? pickWatch(prev, { ...here, b: undefined })! : here;
      myLast.current = { at: spot.at, t: spot.t };
      setState('watch', { ...getState().watch, [watchKey]: spot });
      if (final) (saveDiary(true), persistNow('watch', 'watchLocal', 'history'), clearSpot());
    },
    [watchKey],
  );
  const saveRef = useRef(savePosition);
  saveRef.current = savePosition;

  // Leaving the app, hiding it (phones) or closing the window: save the exact spot now, to disk.
  useEffect(() => {
    const now = () => saveRef.current(true);
    const onVis = () => document.visibilityState === 'hidden' && now();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', now);
    window.addEventListener('beforeunload', now);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', now);
      window.removeEventListener('beforeunload', now);
      now();
    };
  }, []);

  // Ask your other devices for their latest spot in this show, and offer to carry on from a newer one that
  // arrives while you're near the start of this viewing (e.g. you just switched from your PC to your phone).
  useEffect(() => {
    if (mediaId) askDevices(mediaId);
    warnIncognito();
    const opened = Date.now();
    let offered = 0;
    let toastId = 0;
    const unsub = subscribeState(() => {
      const w = getState().watch[watchKey];
      const v = videoRef.current;
      if (!w || !v || !(v.duration > 0) || w.at <= sessionBase.current) return;
      if (myLast.current && w.at === myLast.current.at) return;
      if (w.at === offered || Math.abs(w.t - v.currentTime) < 20 || w.t >= v.duration - 30) return;
      const pt = getParty();
      if (pt.status === 'live') return;
      if (Date.now() - opened > 10 * 60_000) return;
      offered = w.at;
      const jump = () => {
        const el = videoRef.current;
        if (!el) return;
        sessionBase.current = w.at;
        el.currentTime = w.t;
        toast(`Carrying on at ${formatTime(w.t)}`);
      };
      if (toastId) dismissToast(toastId);
      // Nothing watched here yet: just go there.
      if (v.currentTime < 8 || (!myLast.current && v.currentTime < w.t)) jump();
      else toastId = toast(`Watched up to ${formatTime(w.t)} on another device`, 'info', { label: `Jump to ${formatTime(w.t)}`, run: jump });
    });
    return () => void unsub();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchKey]);

  const goTo = useCallback(
    (delta: number) => {
      savePosition();
      if (props.kind === 'online') {
        let index = props.index + delta;
        // Skip entries with the same episode number (duplicates on the source).
        const cur = props.episodes[props.index].number;
        while (index > 0 && index < props.episodes.length - 1 && props.episodes[index].number === cur) index += delta;
        if (index >= 0 && index < props.episodes.length && index !== props.index) openPlayer({ ...props, index });
      } else {
        const next = props.queue[queueIdx + delta];
        if (next) openPlayer({ ...props, task: next });
      }
    },
    [props, queueIdx, savePosition],
  );
  /** To the next episode number (skipping duplicate entries). */
  const goNext = useCallback(() => {
    if (props.kind === 'online') {
      if (nextIndex >= 0) (savePosition(), openPlayer({ ...props, index: nextIndex }));
    } else goTo(1);
  }, [props, nextIndex, goTo, savePosition]);

  const incognito = useAppState((x) => x.settings.incognito);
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
  }, [mediaId, epNumber, incognito]);

  // 1) Find streams for the episode (online), again when Sub/Dub changes.
  const streamFor = useRef('');
  useEffect(() => {
    // Same episode, other audio (Sub ⇄ Dub, from anywhere in the app): carry on from the exact same moment.
    const key = `${props.kind === 'online' ? props.extId : ''}|${ep?.id ?? task?.id}`;
    const v = videoRef.current;
    const carry = carryRef.current;
    carryRef.current = false;
    if ((streamFor.current === key || carry) && v && v.currentTime > 1) {
      beginSwap();
      savePosition();
    } else {
      // Another episode: nothing to carry over, also not from a swap that hadn't finished.
      if (swapRef.current) pendingSeek.current = null;
      swapRef.current = null;
    }
    streamFor.current = key;
    syncedRef.current = false;
    prefetched.current = false;
    linked.current = false;
    if (!swapRef.current) {
      // A new episode. (A Sub/Dub swap keeps them, and fetches again if the new stream is another length.)
      setSkips([]);
      skipLen.current = 0;
    }
    const id = ++searchId.current;
    hopping.current = false;
    switchingRef.current = false;
    if (props.kind !== 'online') return;
    let alive = true;
    clearMissing();
    setStreams(null);
    setError('');
    setLoading(true);
    setPhase('streams');
    // Just checked: it starts on that one at once. The other servers join behind it when the whole list is there.
    const ready = checkedStreams(props.extId, ep!.id, audio);
    if (ready?.length) {
      setStreams(ready);
      setStreamIdx(0);
    }
    const spares = (list: ExtStream[]) => {
      if (!alive) return;
      // Not in the middle of looking for another server: that goes by the list it started with.
      if (hopping.current) return void setTimeout(() => spares(list), 300);
      setStreams((cur) => {
        const more = cur ? list.filter((s) => !cur.some((c) => c.url === s.url)) : [];
        return cur && more.length ? [...cur, ...more] : cur;
      });
    };
    sourceStreams(props.extId, ep!.id, audio)
      .then(async (list) => {
        if (!alive) return;
        if (!list?.length) throw new Error('No playable streams found for this episode.');
        const link = findMapping(getState().mappings, mediaId, props.extId, audio);
        const { ok, unknown } = splitAudio(list, audio, [link?.itemId === props.itemId ? link?.title : '', ep!.title], ep!.audio);
        const usable = ok.length ? ok : allowUnlabelled.has(`${mediaId}:${props.extId}`) || mediaId <= 0 ? unknown : [];
        if (ready?.length) return spares(sortStreams(usable, audio));
        if (!usable.length) {
          // Sub and Dub are never swapped for each other: your other sources are asked for your choice instead.
          void switchRef.current('', true);
          return;
        }
        const sorted = mediaId > 0 ? preferMirror(mediaId, srcId, sortStreams(usable, audio)) : sortStreams(usable, audio);
        // Start on a mirror that is fast enough to watch (the best ones are measured at once). With only one there is
        // nothing to choose: it starts right away, and the watchdog below sees to it if it doesn't play.
        const only = sorted.length === 1;
        if (!only) setPhase('mirror');
        const rank = only ? null : await rankStreams(sorted).catch(() => null);
        if (!alive) return;
        const ranked = rank?.streams ?? sorted;
        const me = `${props.extId}|${ep!.id}`;
        if (rank && !rank.smooth && Math.max(0, ...rank.speeds.values()) < 0.9 && mayRefetch(me) && navigator.onLine) {
          // Nothing here plays well. The list may be old, or missing servers that answered late: ask once more.
          refetched.current = { key: me, at: Date.now() };
          forgetStreams(props.extId, ep!.id);
          setFreshTry((n) => n + 1);
          return;
        }
        if (rank && !rank.played && navigator.onLine) throw new Error("This source's video servers aren't answering.");
        setStreams(ranked);
        setStreamIdx(0);
      })
      .catch((e) => {
        if (!alive || ready?.length) return;
        // This source has nothing for the episode (or is down): look on the others before giving up.
        void switchRef.current(e.message).then((ok) => !ok && !switchingRef.current && id === searchId.current && (setError((x) => x || e.message), setLoading(false)));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.kind === 'online' ? props.extId : '', ep?.id, task?.id, audio, freshTry]);

  /** Carries on from the same moment on another source (or another entry of this one). */
  /** One that was filled in from another source: only this episode changes, the rest of the list stays as it is. */
  const swapThis = (win: FoundSource) => {
    if (props.kind !== 'online') return;
    const hit = win.episodes[win.index];
    const now = { ...hit, number: ep!.number, id: hit.via ? hit.id : mixId(win.extId, hit.id), via: hit.via ?? win.extId };
    beginSwap();
    savePosition();
    carryRef.current = true;
    openPlayer({ ...props, episodes: props.episodes.map((e, i) => (i === props.index ? now : e)) });
  };
  const playFound = (win: FoundSource, prefer: boolean) => {
    if (props.kind !== 'online') return;
    linkSource(mediaId, win, audio, prefer);
    const sameVideo = win.extId === props.extId && win.episodes[win.index].id === ep!.id;
    beginSwap();
    savePosition();
    carryRef.current = true;
    openPlayer({ ...props, extId: win.extId, itemId: win.itemId, episodes: win.episodes, index: win.index });
    if (sameVideo) setFreshTry((n) => n + 1);
  };

  /**
   * This source can't play the episode (`noAudio`: it has it, but not in your Sub/Dub): every other source is
   * asked at once, each one's video is checked, and the best that has your audio takes over from the same moment.
   * After that the extensions in your repositories are tried. Never settles for the other audio.
   */
  const switchSource = async (reason: string, noAudio = false): Promise<boolean> => {
    if (props.kind !== 'online' || mediaId <= 0 || switchingRef.current) return false;
    switchingRef.current = true;
    const id = searchId.current;
    const current = () => id === searchId.current;
    beginSwap();
    savePosition();
    setError('');
    setLoading(true);
    setPhase(noAudio ? 'audio' : 'switch');
    const AUDIO = audio.toUpperCase();
    try {
      const media = await savedMedia(mediaId, title);
      const { best, unlabelled } = await findBestSource(media, epNumber, audio, { skip: noAudio ? [] : [srcId], alive: current });
      if (!current()) return true;
      if (best) {
        const name = getState().installed[best.extId]?.name ?? 'another source';
        toast(noAudio ? `${AUDIO} found on ${name}` : `That source stopped working. Switched to ${name}, same spot.`, 'success');
        if (ep?.via) {
          swapThis(best);
          return true;
        }
        const manual = isManualSource(mediaId);
        if (!manual) rememberPick(mediaId, audio, best);
        playFound(best, !manual);
        return true;
      }
      // None of your sources: the extensions in your repositories that you haven't installed.
      setPhase('repos');
      // At most half a minute: after that it's better to say so than to keep you waiting.
      let timeUp = false;
      const search = findInRepos(media, 'anime', () => current() && !timeUp, 12, async (ext) => !!(await tryOn(media, ext, epNumber, audio))).catch(() => null);
      const repo = await Promise.race([search, new Promise<null>((r) => setTimeout(() => ((timeUp = true), r(null)), 30_000))]);
      if (timeUp) void search.then((late) => late && dropTrial(late.meta.id));
      if (!current()) {
        if (repo) void dropTrial(repo.meta.id);
        return true;
      }
      setMissing({ unlabelled, repo, noAudio });
      logNote('error', `No source could play ${title} ep ${epNumber} (${audio}):`, reason);
      setError(
        repo
          ? `None of your sources has the ${AUDIO} of this episode right now, but ${repo.meta.name}${repo.meta.repoName ? ` (from ${repo.meta.repoName})` : ''} does.`
          : noAudio
            ? `${reason ? reason + ' ' : ''}No ${AUDIO} of this episode on any of your sources or repositories right now.`
            : `${reason ? reason + ' ' : ''}No other source can play the ${AUDIO} of this episode right now. Try again in a moment.`,
      );
      setLoading(false);
      return false;
    } catch (e: any) {
      if (!current()) return true;
      setError(reason || e?.message || 'This episode could not be played.');
      setLoading(false);
      return false;
    } finally {
      if (current()) switchingRef.current = false;
    }
  };
  /** You picked a source in the player: play this episode there, from the same moment. */
  const pickSource = async (extId: string | 'auto') => {
    setMenu('none');
    if (props.kind !== 'online' || mediaId <= 0) return;
    const id = searchId.current;
    const current = () => id === searchId.current;
    const name = extId === 'auto' ? '' : (getState().installed[extId]?.name ?? 'that source');
    const note = toast(extId === 'auto' ? 'Checking every source for the best video…' : `Looking on ${name}…`, 'info', undefined, 'busy');
    try {
      const media = await savedMedia(mediaId, title);
      let found: FoundSource | null = null;
      if (extId === 'auto') {
        setManualSource(mediaId, false);
        forgetPick(mediaId, audio);
        found = (await findBestSource(media, epNumber, audio, { alive: current })).best;
      } else {
        const ext = getState().installed[extId];
        found = ext ? await tryOn(media, ext, epNumber, audio) : null;
      }
      if (!current()) return;
      if (!found) return void toast(extId === 'auto' ? `No other source has the ${audio.toUpperCase()} right now` : `${name} has no working ${audio.toUpperCase()} of this episode`, 'error');
      if (extId === 'auto') rememberPick(mediaId, audio, found);
      else setManualSource(mediaId, true);
      if (found.extId === props.extId && found.episodes[found.index].id === ep!.id) return void toast('Already on the best one', 'success');
      playFound(found, true);
    } catch (e: any) {
      if (current()) toast(e?.message ?? 'Could not switch', 'error');
    } finally {
      dismissToast(note);
    }
  };
  const installFound = () => {
    const repo = missing?.repo;
    if (!repo || props.kind !== 'online') return;
    keepTrial(repo.meta.id);
    const st = getState();
    setState('installed', { ...st.installed, [repo.meta.id]: repo.installed });
    setMissing(null);
    missingRef.current = null;
    setError('');
    setLoading(true);
    setPhase('switch');
    toast(`${repo.meta.name} installed`, 'success');
    void savedMedia(mediaId, title)
      .then((media) => tryOn(media, repo.installed, epNumber, audio))
      .then((found) => {
        if (!found) throw new Error(`${repo.meta.name} stopped answering. Try again in a moment.`);
        playFound(found, true);
      })
      .catch((e) => (setError(e.message), setLoading(false)));
  };
  const playUnlabelled = () => {
    const found = missing?.unlabelled;
    if (!found) return;
    allowUnlabelled.add(`${mediaId}:${found.extId}`);
    playFound(found, false);
  };
  const switchRef = useRef(switchSource);
  switchRef.current = switchSource;

  const hopping = useRef(false);
  const mayRefetchRef = useRef(mayRefetch);
  mayRefetchRef.current = mayRefetch;
  const failoverRef = useRef<(reason: string) => void>(() => {});
  /** A stream failed: move on to the next one (keeping the position); after the last, try another source. */
  const standbyNow = () => {
    const b = standby.current;
    return b && b.key === `${mediaId}:${epNumber}:${audio}` && Date.now() - b.at < 25 * 60_000 && (props.kind !== 'online' || b.found.extId !== srcId) ? b.found : null;
  };
  /** Moves to a source that is already known to play, at the same moment. */
  const takeStandby = () => {
    const found = standbyNow();
    if (!found) return false;
    standby.current = null;
    toast(`Switched to ${getState().installed[found.extId]?.name ?? 'another source'}, same spot.`);
    if (ep?.via) swapThis(found);
    else playFound(found, false);
    return true;
  };
  const standbyRef = useRef(takeStandby);
  standbyRef.current = takeStandby;
  const failover = useCallback((reason: string) => {
    const { list, idx } = streamsRef.current;
    const on = nowRef.current?.src;
    if (on && reason && navigator.onLine && !slowLine() && list && idx >= list.length - 1) notePlayback(on, false);
    logNote('warn', `Stream ${idx + 1}/${list?.length ?? 0} failed${on ? ` on ${on}` : ''} (${nameRef.current}):`, reason, list?.[idx]?.url ?? '');
    // Whatever it measured a moment ago, this mirror just failed: no other ranking puts it first again soon.
    if (list?.[idx] && reason) markMirrorDead(list[idx]);
    if (list && idx < list.length - 1) {
      if (hopping.current) return;
      hopping.current = true;
      beginSwap();
      setLoading(true);
      setPhase('mirror');
      const id = searchId.current;
      // The others are measured again, all at once: the next one tried is one that works right now.
      void rankStreams(list.slice(idx + 1), 5000)
        .catch(() => null)
        .then((r) => {
          hopping.current = false;
          if (id !== searchId.current || streamsRef.current.list !== list || streamsRef.current.idx !== idx) return;
          if (r && !r.played && navigator.onLine) {
            streamsRef.current = { list, idx: list.length - 1 };
            return failoverRef.current(reason);
          }
          toast('That server is too slow or down. Switched to another one, same spot.');
          setStreams([...list.slice(0, idx + 1), ...(r?.streams ?? list.slice(idx + 1))]);
          setStreamIdx(idx + 1);
        });
    } else if (nowRef.current && standbyRef.current()) {
      // Already there.
    } else if (nowRef.current && mayRefetchRef.current(`${nowRef.current.extId}|${nowRef.current.epId}`)) {
      // Every link failed: they may just have expired (lists are kept for a few hours). Ask the source once
      // more for fresh ones before looking on other sources.
      const { extId: x, epId } = nowRef.current;
      refetched.current = { key: `${x}|${epId}`, at: Date.now() };
      forgetStreams(x, epId);
      dropChecked(x, epId);
      beginSwap();
      setFreshTry((n) => n + 1);
    } else {
      const id = searchId.current;
      void switchRef.current(reason).then((ok) => {
        if (!ok && !switchingRef.current && id === searchId.current) {
          setError((e) => e || reason || 'This episode could not be played.');
          setLoading(false);
        }
      });
    }
  }, []);

  failoverRef.current = failover;

  // 2) Attach the source to the <video>.
  const stream = streams?.[streamIdx];
  // Times the source gives for this very video line up exactly: they replace AniSkip's crowd-sourced ones.
  const sourceSkips = useRef(false);
  useEffect(() => {
    const list = (stream?.skips ?? [])
      .map((r) => ({ type: r.type, start: Number(r.start), end: Number(r.end) }))
      .filter((r) => (r.type === 'op' || r.type === 'ed' || r.type === 'recap') && r.end - r.start >= 5 && r.start >= 0);
    if (list.length) {
      sourceSkips.current = true;
        setSkips(list.sort((a, b) => a.start - b.start));
    } else if (sourceSkips.current) {
      // Swapped to a stream without its own times: ask AniSkip for this one.
      sourceSkips.current = false;
      skipLen.current = 0;
      setSkips([]);
    }
  }, [stream]);
  const sourceKey = online ? (stream ? stream.url : '') : task!.id;
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !sourceKey) return;
    let hls: Hls | null = null;
    let stopStallWatch = () => {};
    let stopListening = () => {};
    let closeVoices = () => {};
    let alive = true;
    setLoading(true);
    setPhase('connecting');
    setError('');
    (async () => {
      let src: string;
      let isHls: boolean;
      let subsReady: Promise<SubTrack[]>;
      if (task) {
        src = `${window.lumina.dlBase}${task.id}/${task.entry}`;
        isHls = task.kind === 'hls';
        subsReady = Promise.all(
          task.subtitles.map(async (s) => {
            try {
              return { s, got: await loadSubtitleTrack(`${window.lumina.dlBase}${task.id}/${s.file}`) };
            } catch {
              return null;
            }
          }),
        ).then(async (l) => {
          const ok = l.filter((x): x is NonNullable<typeof x> => !!x);
          const named: SubTrack[] = nameTracks(
            ok.map(({ s, got }) => ({ label: s.label, lang: s.lang, url: s.file, src: s.file, cues: got.cues, ass: got.ass })),
            ok.map(({ got }) => got.detected),
          );
          // Files you added to this download yourself.
          const own = await Promise.all((await ownSubs(task.id).catch(() => [])).map(async (o) => ({ label: `${o.label} · Yours`, src: `own:${o.id}`, ownId: o.id, ...(await readSubs(o.vtt)) })));
          return lendNames([...named, ...own]);
        });
      } else {
        src = await streamUrl(stream!);
        isHls = stream!.type === 'hls';
        subsReady = Promise.all(
          (stream!.subtitles ?? []).map(async (s) => {
            try {
              return { s, got: await loadSubtitleTrack(s.url, stream!.headers) };
            } catch {
              return null;
            }
          }),
        ).then((l) => {
          // A source listing the same file twice shows it once.
          const ok = l.filter((x): x is NonNullable<typeof x> => !!x).filter((x, i, all) => all.findIndex((y) => y.s.url === x.s.url) === i);
          return lendNames(
            nameTracks(
              ok.map(({ s, got }) => ({ label: s.label, lang: s.lang, url: s.url, src: s.url, cues: got.cues, ass: got.ass }) as SubTrack),
              ok.map(({ got }) => got.detected),
            ),
          );
        });
      }
      if (!alive) return;
      setSubs([]);
      setStreamSubs([]);
      setActiveSub(-1);
      subChosen.current = false;
      setFound(null);
      setClock((clockRef.current = 0));
      syncWanted.current = null;
      const sync = (syncer.current = new SubSync());
      setDeaf('');
      checked.current = false;
      const ears = (earsRef.current = dubbed || (getState().settings.subWho ?? 'name') !== 'off'
        ? new Ears({
            now: () => v.currentTime,
            length: () => (v.duration > 0 && v.duration < 1e6 ? v.duration : 0),
            on: () => hearing.current(),
            song: (t) => skipsRef.current.find((s) => s.type !== 'recap' && t >= s.start && t < s.end)?.end ?? 0,
            changed: () => alive && compare.current(),
            failed: (why) => {
              if (!alive) return;
              setDeaf(why);
              toast(why === 'slow' ? 'This device is too slow to write down the spoken words. Showing the source’s subtitles.' : why === 'sound' ? 'The sound of this video can’t be read. Showing the source’s subtitles.' : `Spoken words didn’t start: ${why}`, 'error');
            },
          })
        : null);
      const voicesNow = (voicesRef.current = ears
        ? new Voices({
            ears,
            lines: () => linesNow.current(),
            whole: () => !hearing.current() || !!ears?.covers(v.duration - 2),
            now: () => v.currentTime,
            on: () => alive && telling.current(),
            song: (t) => skipsRef.current.find((s) => s.type !== 'recap' && t >= s.start && t < s.end)?.end ?? 0,
            changed: () => alive && setHeard((n) => n + 1),
          })
        : null);
      closeVoices = () => voicesNow?.close();
      const listen = () => (getState().settings.subAutoSync ? syncWanted.current : false);
      // Subtitles arrive while the video is already starting (a slow subtitle host no longer delays playback).
      subsReady.then(
        (subList) => {
          if (!alive) return;
          syncWanted.current = subList.length > 0;
          setSubs(subList);
        },
        () => void (syncWanted.current = false),
      );

      srcInfo.current = { src, isHls };
      stopMeasuring();
      if (isHls && Hls.isSupported()) {
        // A link that has expired or is gone won't come back by asking again: leave it at once.
        const shouldRetry = (cfg: any, n: number, _timeout: boolean, res: any, again: boolean) => !!cfg && n < cfg.maxNumRetry && ([401, 403, 404, 410].includes(res?.code) ? n < 1 : again);
        const phone = window.lumina.platform === 'android';
        const retry = (maxNumRetry: number, maxLoadTimeMs: number) => ({
          default: {
            maxTimeToFirstByteMs: 15_000,
            maxLoadTimeMs,
            timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 },
            errorRetry: { maxNumRetry, retryDelayMs: 600, maxRetryDelayMs: 6_000, backoff: 'exponential' as const, shouldRetry },
          },
        });
        // Start at a quality this connection can carry: the speed measured last time (or what the system
        // reports), so a slow connection doesn't open on 1080p and stall straight away.
        const conn = (navigator as any).connection;
        const remembered = knownSpeed();
        const reported = conn?.downlink > 0 ? conn.downlink * 1_000_000 * 0.8 : 0;
        const estimate = Math.max(300_000, Math.min(remembered || reported || 1_500_000, 50_000_000));
        const slowNet = estimate < 2_500_000 || conn?.saveData || /(^|-)2g|3g/.test(conn?.effectiveType ?? '');
        // Where this video will start: loading its beginning first only to jump away from it took as long again.
        const spot = getState().watch[watchKey];
        const guest = getParty().status === 'live' && getParty().role === 'guest';
        const from = swapRef.current ? swapTarget(v.playbackRate) : (pendingSeek.current ?? (!guest && spot && spot.t > 5 && spot.t < spot.d - 60 ? spot.t : 0));
        hls = hlsRef.current = new Hls({
          loader: PieceLoader as any,
          startPosition: from > 0 ? from : -1,
          enableWorker: true,
          startLevel: -1,
          // Buffer well ahead so slow hosts don't stall mid-episode; drop what's far behind.
          maxBufferLength: slowNet ? 200 : 90,
          maxMaxBufferLength: phone ? 180 : 300,
          maxBufferSize: (phone ? 100 : 250) * 1000 * 1000,
          // What was watched is dropped, so hours of episodes don't fill the memory.
          // Enough of it stays for changing your mind after skipping the intro (85 s).
          backBufferLength: phone ? 30 : 100,
          maxBufferHole: 0.5,
          // Jump small gaps instead of stalling on them.
          nudgeMaxRetry: 8,
          highBufferWatchdogPeriod: 2,
          // Start on a quick first fragment, then let ABR climb; fetch the next fragment during parse.
          startFragPrefetch: true,
          abrEwmaDefaultEstimate: estimate,
          // Leave headroom on slow links: a quality that only just fits stalls at the first dip.
          abrBandWidthFactor: slowNet ? 0.8 : 0.92,
          abrBandWidthUpFactor: slowNet ? 0.6 : 0.75,
          // On a slow link, give a stalled fragment less time before switching down a quality.
          maxStarvationDelay: slowNet ? 2 : 4,
          maxLoadingDelay: slowNet ? 2 : 4,
          // Only when the speed isn't known yet: the test loads a piece it then throws away.
          testBandwidth: !remembered,
          capLevelToPlayerSize: false,
          // Retry flaky segment hosts instead of failing the episode.
          fragLoadPolicy: retry(5, 90_000),
          keyLoadPolicy: retry(4, 15_000),
          manifestLoadPolicy: retry(3, 15_000),
          playlistLoadPolicy: retry(4, 15_000),
        });
        arriving.current = followPieces(hls);
        const offs = [listenToHls(hls, sync, listen, ears), ears && voicesNow ? scout(hls, v, ears, () => alive && voicesNow.curious()) : () => {}];
        stopListening = () => offs.forEach((off) => off());
        checkClock(hls, (by) => alive && setClock((clockRef.current = by)));
        // The first piece in a quality that's here in a moment; it climbs from the second on.
        if (remembered)
          hls.once(Hls.Events.MANIFEST_PARSED, (_e, d) => {
            if (!hls || d.levels.length < 2) return;
            hls.startLevel = startLevel(d.levels.map((l) => l.bitrate), estimate);
          });
        let netRetries = 0;
        let mediaRetries = 0;
        let frags = 0;
        /** When the quality was last capped for stalling (0: never), and when the cap was last eased. */
        cappedAt.current = 0;
        pieceAt.current = 0;
        // On a line known to be slow, a server that answers gets the time one piece takes (see the watchdog).
        hls.once(Hls.Events.LEVEL_LOADED, () => {
          if (!pieceAt.current && (slowLine() || (remembered && remembered < 1_500_000))) pieceAt.current = Date.now();
        });
        hls.on(Hls.Events.FRAG_BUFFERED, () => {
          pieceAt.current = Date.now();
          netRetries = 0;
          // A cap from stalling isn't for the whole episode: after a few calm minutes, allow one step higher
          // again (ABR still only climbs if the connection really carries it).
          if (hls && cappedAt.current && hls.autoLevelCapping !== -1 && Date.now() - cappedAt.current > 180_000) {
            const top = hls.levels.length - 1;
            hls.autoLevelCapping = hls.autoLevelCapping + 1 >= top ? -1 : hls.autoLevelCapping + 1;
            cappedAt.current = hls.autoLevelCapping === -1 ? 0 : Date.now();
          }
          // Remember this connection's speed for the next episode's starting quality.
          if (++frags % 4 === 0 && hls && hls.bandwidthEstimate > 0) localStorage.setItem('lumina.bw', String(Math.round(hls.bandwidthEstimate)));
        });
        // Stalls that keep coming back: cap the automatic quality one step lower for this episode, so playback
        // stays smooth instead of switching up again and stalling again.
        const stalls: number[] = [];
        // Buffering right after a jump (yours, or a watch party lining you up) is the jump, not a slow link.
        let seekAt = 0;
        const onSeeking = () => void (seekAt = Date.now());
        const onStall = () => {
          if (!hls || !alive || v.seeking || v.paused || swapRef.current || Date.now() - seekAt < 6000) return;
          const now = Date.now();
          stalls.push(now);
          while (stalls.length && now - stalls[0] > 90_000) stalls.shift();
          const cur = hls.currentLevel;
          if (stalls.length >= 2 && hls.autoLevelEnabled && cur > 0 && (hls.autoLevelCapping === -1 || hls.autoLevelCapping >= cur)) {
            hls.autoLevelCapping = cur - 1;
            hls.nextLoadLevel = cur - 1;
            stalls.length = 0;
            cappedAt.current = now;
          }
        };
        v.addEventListener('seeking', onSeeking);
        v.addEventListener('waiting', onStall);
        stopStallWatch = () => {
          v.removeEventListener('seeking', onSeeking);
          v.removeEventListener('waiting', onStall);
        };
        // Pieces the server refused one after the other: it won't give the rest either, so don't wait for hls.js to
        // have tried them all.
        let refused = 0;
        hls.on(Hls.Events.FRAG_LOADED, () => void (refused = 0));
        hls.on(Hls.Events.ERROR, (_e, data) => {
          if (alive && !data.fatal && data.details === Hls.ErrorDetails.FRAG_LOAD_ERROR && [401, 403, 404, 410].includes(data.response?.code ?? 0) && ++refused >= 2 && bufferAhead(v) < 3) return failover('The video server refused this episode.');
          if (!data.fatal || !alive) return;
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 2) {
            // First try a plain recovery, then with the audio codec swapped (a common cause of decode errors).
            if (mediaRetries++ === 1) hls?.swapAudioCodec();
            hls?.recoverMediaError();
          } else if (data.type === Hls.ErrorTypes.NETWORK_ERROR && ![401, 403, 404, 410].includes(data.response?.code ?? 0) && netRetries < 4) {
            // A dropped connection: pick up again from where the video is, a little later each time.
            netRetries++;
            setTimeout(() => alive && hls?.startLoad(videoRef.current?.currentTime ?? -1), 1200 * netRetries);
          } else {
            failover(`Playback failed: ${data.details}`);
          }
        });
        // Subtitles inside the stream: listed with the others; Lumina draws them itself, like the rest.
        hls.subtitleDisplay = false;
        const h = hls;
        h.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
          if (!alive) return;
          const named = nameTracks(h.subtitleTracks.map((t) => ({ label: t.name, lang: t.lang, hlsId: t.id, src: '' })));
          setStreamSubs(named.map((t) => ({ ...t, label: `${t.label} · Built-in` })));
        });
        // Both audios in one stream: play the one you chose.
        h.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
          if (!alive || h.audioTracks.length < 2) return;
          const want = getState().settings.audio === 'dub' ? /^en|english|dub/i : /^ja|^jp|japanese|original/i;
          const at = h.audioTracks.findIndex((t) => want.test(t.lang ?? '') || want.test(t.name ?? ''));
          if (at >= 0 && at !== h.audioTrack) h.audioTrack = at;
        });
        hls.loadSource(src);
        hls.attachMedia(v);
      } else {
        v.src = src;
        const offs = [listenToVideo(v, sync, listen), ears ? listenAhead(v, ears, () => hearing.current() || telling.current(), () => window.lumina.platform !== 'android' && onUnmeteredNetwork() && !!voicesNow?.curious()) : () => {}];
        stopListening = () => offs.forEach((off) => off());
      }
      v.play().catch(() => {});
    })().catch((e) => {
      if (!alive) return; // another one is playing already
      if (online) return failover(e.message);
      setError(e.message);
      setLoading(false);
    });
    return () => {
      alive = false;
      savePosition();
      stopListening();
      closeVoices();
      voicesRef.current = null;
      earsRef.current?.close();
      earsRef.current = null;
      stopStallWatch();
      hls?.destroy();
      if (hlsRef.current === hls) hlsRef.current = null;
      arriving.current = () => null;
      // What was fetched ahead of this video would only slow down the next one.
      if (hls) void fetch(`${window.lumina.proxyBase}?stop=1`).catch(() => {});
      v.removeAttribute('src');
      v.load();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey]);

  // Lines the chosen subtitle file up with the voices, again and again: after a cut the rest needs another shift.
  useEffect(() => {
    const v = videoRef.current;
    const sub = subs[fileSub];
    if (!v || !sub || !autoSubs) return void setFound(null);
    syncWanted.current = true;
    const sync = syncer.current;
    sync?.forget();
    const key = () => `${watchKey}|${online ? props.extId : 'download'}|${sub.label}|${Math.round(v.duration || 0)}`;
    // Speech only: signs say nothing about when someone talks.
    const lines: Line[] = (sub.cues ?? []).filter((c) => !c.sign);
    let from = '';
    let told = false;
    let now: Shift | null = null;
    const apply = (s: Shift) => {
      // Good as it is: leave it exactly as the file says.
      const fits = s.scale === 1 && Math.abs(s.lag) < 0.25 ? { lag: 0, scale: 1 } : s;
      if (now && now.scale === fits.scale && Math.abs(now.lag - fits.lag) < 0.15) return;
      now = fits;
      setFound(fits);
    };
    setFound(null);
    const look = () => {
      if (syncer.current !== sync || !sync) return;
      if (v.duration > 0 && !from) {
        from = key();
        const old = savedShift(from);
        // Kept by the video's own clock: this time the player's may run differently.
        if (old && !now) apply({ ...old, lag: old.lag - clockRef.current });
      }
      if (lines.length < 10 || v.seeking) return;
      const s = sync.look(lines, v.currentTime);
      if (!s) return;
      apply(s);
      if (from) saveShift(from, { ...s, lag: s.lag + clockRef.current });
      if (!told && now && (Math.abs(now.lag) >= 0.5 || now.scale !== 1)) toast('Subtitles lined up with the voices.', 'success');
      told = true;
    };
    look();
    const t = setInterval(look, 2500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fileSub, subs, autoSubs]);

  // ───── Spoken words (src/voice) ─────
  const earsRef = useRef<Ears | null>(null);
  const voicesRef = useRef<Voices | null>(null);
  const telling = useRef<() => boolean>(() => false);
  const linesNow = useRef<() => VoiceLine[]>(() => []);
  const streamedRef = useRef<SubCue[]>([]);
  const skipsRef = useRef<SkipRange[]>([]);
  skipsRef.current = skips;
  /** The source's own subtitles were compared with what is said. */
  const checked = useRef(false);
  const hearing = useRef<() => boolean>(() => false);
  // Also for a while with the source's captions on: do they really say what the voices say?
  hearing.current = () => dubbed && voices && (voiceOn || (activeSub >= 0 && !subChosen.current && !checked.current));
  const compare = useRef(() => {});
  compare.current = () => {
    const ears = earsRef.current;
    if (!ears || subChosen.current || checked.current) return;
    const move = (c: SubCue) => ({ ...c, start: c.start * cueAt.scale + cueAt.lag, end: c.end * cueAt.scale + cueAt.lag });
    const shares = subs.map((s) => (s.lang?.startsWith('en') && s.cues ? saidShare(s.cues.filter((c) => !c.sign).map(move), ears.words, (t) => ears.covers(t)) : null));
    if (!shares.some((x) => x !== null)) return;
    checked.current = true;
    const best = shares.reduce((a: number, x, i) => ((x ?? 0) > (shares[a] ?? 0) ? i : a), 0);
    // The dub's real captions are better than anything written down by ear.
    if ((shares[best] ?? 0) >= 0.66) {
      if (activeSub !== best) setActiveSub(best);
    } else if (!voiceOn) setActiveSub(allSubs.length - 1);
  };
  useEffect(() => {
    if (dubbed && duration > 0) void earsRef.current?.remember(`${watchKey}|${online ? props.extId : 'download'}|${Math.round(duration)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dubbed, duration, sourceKey]);
  useEffect(() => {
    const names = namesIn(subs.filter((s) => s.lang?.startsWith('en')).flatMap((s) => s.cues ?? []));
    if (names.length) earsRef.current?.setNames(names);
  }, [subs, sourceKey]);
  /** Spoken words from now on, for every dub. */
  const matchVoices = () => {
    localStorage.setItem(pickKey(true), ''); // no other choice for dubs any more
    subChosen.current = false;
    checked.current = false;
    setDeaf('');
    updateSettings({ dubSubs: 'voices' });
    setActiveSub(allSubs.length - 1);
  };

  // Subtitles are drawn by Lumina itself: they can move above the control bar and take a delay.
  const signs = useAppState((s) => s.settings.signs) ?? 'place';
  const [shown, setShown] = useState<ReturnType<typeof subsAt>>({ text: '', top: '', signs: '' });
  const subWho = useAppState((s) => s.settings.subWho) ?? 'name';
  const [speakers, setSpeakers] = useState<Map<string, Speaker>>(() => new Map());
  // Who is who in the chosen file: colours at once, faces and full names when AniList has answered.
  useEffect(() => {
    const cues = subs[fileSub]?.cues;
    if (!cues || !namesHold(cues)) return setSpeakers((m) => (m.size ? new Map() : m));
    let alive = true;
    setSpeakers(plainSpeakers(cues));
    void meetSpeakers(cues, mediaId).then((m) => alive && setSpeakers(m)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [subs, fileSub, mediaId]);
  const spoken = (text: string, cues?: SubCue[]): SubRow[] => (!text ? [] : cues?.length && cues.map((c) => c.text).join('\n') === text ? cues.map((c) => ({ text: c.text, by: (c.who ? speakers.get(speakerKey(c.who)) : undefined) ?? byVoice(c) })) : [{ text }]);
  /** Paused: everyone who spoke in the last minute and a half, the latest first. */
  const fileScene = (() => {
    const cues = subs[fileSub]?.cues;
    if (playing || !speakers.size || subWho === 'off' || !cues) return [];
    const t = ((videoRef.current?.currentTime ?? 0) - cueAt.lag) / cueAt.scale;
    return [...new Set(cues.filter((c) => c.who && c.start <= t && c.end > t - 90).reverse().map((c) => speakerKey(c.who!)))].slice(0, 6).flatMap((k) => speakers.get(k) ?? []);
  })();
  // ───── Whose voice is it? (src/voice/voices.ts) Only when no file says who speaks. ─────
  const [, setHeard] = useState(0);
  const [cast, setCast] = useState<Person[]>([]);
  const [whoAsked, setWhoAsked] = useState<Speaker | null>(null);
  const tellFile = !voiceOn && activeSub >= 0 && activeSub < subs.length ? subs[activeSub]?.cues : undefined;
  const wantWho = subWho !== 'off' && activeSub >= 0 && !(tellFile && speakers.size) && !finished;
  telling.current = () => wantWho && (voiceOn || !!tellFile || streamedRef.current.length > 0) && !(activeSub >= subs.length && !voiceOn && speakers.size > 0);
  const moved = useMemo(() => tellFile?.filter((c) => !c.sign).map((c) => ({ start: c.start * cueAt.scale + cueAt.lag, end: c.end * cueAt.scale + cueAt.lag, text: c.text, who: c.who })), [tellFile, cueAt.scale, cueAt.lag]);
  linesNow.current = () => (voiceOn ? (earsRef.current?.lines.filter((l) => earsRef.current!.covers(l.end + 0.6)) ?? []) : (moved ?? streamedRef.current.filter((c) => !c.sign).map((c) => ({ start: c.start * cueAt.scale + cueAt.lag, end: c.end * cueAt.scale + cueAt.lag, text: c.text, who: c.who }))));
  useEffect(() => {
    if (!wantWho || mediaId <= 0) return;
    let alive = true;
    void wholeCast(mediaId).then((c) => alive && setCast(c)).catch(() => {});
    return () => {
      alive = false;
    };
  }, [wantWho, mediaId]);
  /** How this show's lines call somebody: "Luffy", not "Monkey". */
  const shortNames = useMemo(() => {
    const text = (moved ?? []).map((l) => l.text).join('\n');
    return new Map(cast.map((p) => {
      const calls = callsOf(p);
      const n = (w: string) => text.split(new RegExp(`(?<!\\p{L})${w.replace(/[^\p{L}\p{N}'’-]/gu, '')}(?!\\p{L})`, 'u')).length;
      return [p.name.full, calls.length ? calls.reduce((a, b) => (n(b) > n(a) ? b : a)) : p.name.full] as const;
    }));
  }, [cast, moved]);
  useEffect(() => {
    voicesRef.current?.setRoles(cast.map((p) => ({ name: p.name.full, calls: callsOf(p), sex: p.gender })));
  }, [cast, sourceKey, duration]);
  useEffect(() => {
    if (duration > 0) void voicesRef.current?.remember(`${mediaId > 0 ? mediaId : watchKey}|${dubbed ? 'dub' : 'sub'}`, String(epNumber), !getState().settings.incognito);
  }, [duration, sourceKey, mediaId, dubbed, epNumber]);
  useEffect(() => forgetLost(), []);
  const tellerOf = (t?: Teller): Speaker | undefined => {
    if (!t) return undefined;
    const p = t.role && cast.find((c) => c.name.full === t.role!.name);
    const color = COLORS[t.id % COLORS.length];
    return p ? { name: shortNames.get(p.name.full) ?? p.name.full, full: p.name.full, face: faceOf(p), color, teller: t.id, maybe: t.maybe } : { name: `Voice ${t.id + 1}`, color, teller: t.id };
  };
  const byVoice = (c: SubCue) => (wantWho ? tellerOf(voicesRef.current?.at(voiceOn ? c : { ...c, start: c.start * cueAt.scale + cueAt.lag })) : undefined);
  const scene: Speaker[] = (() => {
    if (fileScene.length || playing || !wantWho || !voicesRef.current) return fileScene;
    const t = videoRef.current?.currentTime ?? 0;
    const met = new Map<number, Speaker>();
    for (const l of linesNow.current().filter((l) => l.start <= t && l.end > t - 90).reverse()) {
      const by = tellerOf(voicesRef.current.at(l));
      if (by && !met.has(by.teller!)) met.set(by.teller!, by);
    }
    return [...met.values()].slice(0, 6);
  })();
  // Text in the picture that the file leaves out (ScreenText.tsx). A file with signs of its own knows better.
  const readSigns = useAppState((s) => s.settings.readSigns) ?? (window.lumina.platform === 'android' ? 'paused' : 'always');
  const fileSigns = (subs[fileSub]?.cues?.filter((c) => c.sign).length ?? 0) >= 4 || (!!subs[fileSub]?.ass && signs === 'place');
  const [origin, setOrigin] = useState('');
  useEffect(() => {
    if (mediaId > 0) void savedMedia(mediaId, title).then((m) => setOrigin(m?.countryOfOrigin ?? '')).catch(() => {});
  }, [mediaId, title]);
  const subLang = voiceOn ? 'en' : allSubs[activeSub]?.lang;
  const inPlace = activeSub >= 0 && signs === 'place' ? subs[fileSub]?.ass : undefined;
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const none: ReturnType<typeof subsAt> = { text: '', top: '', signs: '' };
    setShown(none);
    let raf = 0;
    let last = none;
    let lastAt = -1;
    let frame = 0;
    // Lines inside the stream arrive bit by bit.
    let streamed: SubCue[] = (streamedRef.current = []);
    let had = -1;
    let named = 0;
    const file = subs[fileSub]?.cues;
    const tick = () => {
      raf = requestAnimationFrame(tick);
      // Paused, or between frames of the video: nothing new to show (looked at now and then, lines load late).
      if (v.currentTime === lastAt && ++frame % 20) return;
      lastAt = v.currentTime;
      let cues = file;
      if (!cues && activeSub >= subs.length && !voiceOn) {
        // The stream's chosen track (hls.js keeps it "hidden" while Lumina draws it).
        for (const t of Array.from(v.textTracks)) {
          if (t.mode === 'disabled' || (t.kind !== 'subtitles' && t.kind !== 'captions') || !t.cues || t.cues.length === had) continue;
          had = t.cues.length;
          streamed = lendNames([{ cues: fromStream(Array.from(t.cues, (c) => ({ start: c.startTime, end: c.endTime, text: (c as VTTCue).text }))) }])[0].cues ?? [];
          streamedRef.current = streamed;
          const all = namesHold(streamed) ? plainSpeakers(streamed) : new Map<string, Speaker>();
          if (all.size !== named) setSpeakers(all), (named = all.size);
        }
        cues = streamed;
      }
      const now = activeSub >= 0 && cues ? subsAt(cues, (v.currentTime - cueAt.lag) / cueAt.scale) : { ...none };
      const heardAt = v.currentTime - voiceLag;
      // The first seconds after a start or a jump aren't written down yet: the source's line till then.
      if (voiceOn && earsRef.current?.covers(heardAt)) {
        const line = earsRef.current.at(heardAt);
        now.text = line?.text ?? '';
        now.top = '';
        now.who = line ? [line] : undefined;
      }
      if (inPlace || signs === 'off') now.signs = '';
      if (now.who?.map((c) => c.who).join() !== last.who?.map((c) => c.who).join() || now.text !== last.text || now.top !== last.top || now.signs !== last.signs) setShown((last = now));
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [activeSub, fileSub, voiceOn, voiceLag, subs, streamSubs, cueAt.lag, cueAt.scale, signs, inPlace]);

  const loadSubFile = async (f: File) => {
    try {
      const vtt = decodeText(await f.arrayBuffer());
      const read = await readSubs(vtt);
      if (!read.cues.length && !read.ass) throw new Error('no subtitle lines in it');
      const label = f.name.replace(/\.[^.]+$/, '');
      // A download keeps the file: it's there again next time (Remove in this menu takes it away).
      const own = task ? await addOwnSub(task.id, label, vtt).catch(() => null) : null;
      const src = `own:${own?.id ?? Date.now()}`;
      // The same file added again replaces the older copy.
      const rest = own ? subs.filter((s) => !(s.ownId && s.label === `${label} · Yours`)) : subs;
      setSubs([...rest, { label: own ? `${label} · Yours` : label, src, ownId: own?.id, ...read }]);
      subChosen.current = true;
      setActiveSub(rest.length);
      toast(own ? `Subtitles added to this download: ${f.name}` : `Loaded subtitles: ${f.name}`, 'success');
    } catch (e: any) {
      toast(`Couldn't read that subtitle file: ${e.message}`, 'error');
    }
  };
  const removeSub = (i: number) => {
    const s = subs[i];
    if (!s?.ownId || !task) return;
    void removeOwnSub(task.id, s.ownId);
    setSubs((prev) => prev.filter((_, k) => k !== i));
    setActiveSub((a) => (a === i ? -1 : a > i ? a - 1 : a));
    toast('Subtitles removed from this download.');
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.volume = volume;
    v.muted = muted;
    localStorage.setItem('lumina.volume', String(volume));
    localStorage.setItem('lumina.muted', muted ? '1' : '0');
  }, [volume, muted]);
  useEffect(() => localStorage.setItem('lumina.fit', fit), [fit]);
  useEffect(() => {
    const v = videoRef.current;
    if (v) v.playbackRate = v.defaultPlaybackRate = rate;
    localStorage.setItem('lumina.rate', String(rate));
  }, [rate, sourceKey]);

  // New source: clear end-of-episode and stall state.
  useEffect(() => {
    setUpNext(null);
    setStalled(false);
  }, [sourceKey]);

  // Long buffering: say so, and offer the next stream.
  useEffect(() => {
    if (!loading || error) {
      setStalled(false);
      return;
    }
    const t = setTimeout(() => setStalled(true), 7000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, sourceKey]);

  /** One quality step down (the connection can't carry this one). False if there is no lower one. */
  const ease = () => {
    const h = hlsRef.current;
    if (!h || h.levels.length < 2 || !h.autoLevelEnabled) return false;
    const cur = h.currentLevel >= 0 ? h.currentLevel : h.loadLevel;
    if (cur <= 0) return false;
    h.autoLevelCapping = cur - 1;
    h.nextLoadLevel = cur - 1;
    cappedAt.current = Date.now(); // goes up again after calm minutes
    return true;
  };
  /** Moves to a server of this source that was just measured, at the same moment. */
  const switchTo = (next: ExtStream, order: ExtStream[]) => {
    const { list, idx } = streamsRef.current;
    if (!list) return;
    beginSwap();
    setLoading(true);
    setPhase('mirror');
    toast('That server got slow. Switched to another one, same spot.');
    const at = list.indexOf(next);
    if (at >= 0 && at < idx) return setStreamIdx(at); // one left earlier that works again
    setStreams([...list.slice(0, idx + 1), next, ...order.filter((x) => x !== next && list.indexOf(x) > idx)]);
    setStreamIdx(idx + 1);
  };
  /**
   * Looks for another source while this one still plays, if this one has no second good server: when it fails, the
   * other takes over at once instead of after a search.
   */
  const findStandby = () => {
    if (props.kind !== 'online' || mediaId <= 0 || standbyNow()) return;
    const key = `${mediaId}:${epNumber}:${audio}`;
    const id = searchId.current;
    const all = videoSources(null).first.filter((e) => e.id !== srcId);
    if (!all.length) return;
    const from = srcId;
    void savedMedia(mediaId, title)
      .then((media) => findBestSource(media, epNumber, audio, { skip: [from], only: all.slice(0, 4), alive: () => id === searchId.current }))
      .then(({ best }) => {
        if (best?.smooth && id === searchId.current) standby.current = { key, at: Date.now(), found: best };
      })
      .catch(() => {});
  };

  /** When the quality was last held down for a slow line (0: it isn't). */
  const cappedAt = useRef(0);
  /**
   * Filling up. A line slower than the video would stop it every few seconds: after a stop it waits until there is
   * enough to play on for a good while (a few seconds the first time, more when it stops again), then goes on.
   */
  const [filling, setFilling] = useState<number | null>(null);
  const stopHold = useRef<() => void>(() => {});
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !sourceKey || !online) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const stops: number[] = [];
    let jumped = Date.now();
    let rateWas = 1;
    const end = () => {
      if (!timer) return;
      clearInterval(timer);
      timer = undefined;
      v.playbackRate = v.defaultPlaybackRate || rateWas || 1; // (another speed may have been picked meanwhile)
      setFilling(null);
    };
    stopHold.current = end;
    const onWaiting = () => {
      const now = Date.now();
      if (timer || v.paused || v.seeking || swapRef.current || now - jumped < 6000 || v.currentTime < 1 || getParty().status === 'live' || v.playbackRate === 0) return;
      stops.push(now);
      while (now - stops[0] > 240_000) stops.shift();
      const from = bufferAhead(v);
      rateWas = v.playbackRate;
      v.playbackRate = 0;
      timer = setInterval(() => {
        if (v.paused || v.seeking || v.ended || swapRef.current) return end();
        const waited = (Date.now() - now) / 1000;
        const b = bufferAhead(v);
        const left = Math.max(0, (v.duration || 0) - v.currentTime);
        // How many seconds of video come in per second. Under 1 the rest has to be there before.
        const gain = Math.max(0, (b - from) / Math.max(waited, 0.5)) / rateWas;
        const last = stops.length > 1 ? 150 : 45;
        // Pieces of ten seconds arrive all at once, so a line that is only just quick enough needs one to spare as well.
        const least = gain > 2.5 ? 4 : stops.length > 1 ? 22 : 12;
        const need = Math.min(left - 0.5, Math.max(least, (1 - gain) * Math.min(left, last)));
        const longest = stops.length > 1 ? 45 : 20;
        if (b >= need || (waited > longest && b > 6)) return end();
        if (waited > 1) setFilling(Math.min(1, Math.max(b / need, waited / longest)));
      }, 400);
    };
    const onSeeking = () => ((jumped = Date.now()), end());
    // Back online: go on loading at once, not at the next retry.
    const onBack = () => hlsRef.current?.startLoad(v.currentTime || -1);
    v.addEventListener('waiting', onWaiting);
    v.addEventListener('seeking', onSeeking);
    v.addEventListener('pause', end);
    window.addEventListener('online', onBack);
    return () => {
      end();
      v.removeEventListener('waiting', onWaiting);
      v.removeEventListener('seeking', onSeeking);
      v.removeEventListener('pause', end);
      window.removeEventListener('online', onBack);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, freshTry]);

  /** When the last piece of this stream came in (on a slow line: or when its playlist did). */
  const pieceAt = useRef(0);
  /** The piece of video coming in right now (see followPieces). */
  const arriving = useRef<ReturnType<typeof followPieces>>(() => null);
  // Watches whether the video really moves. After 1.5 s without video the other servers are measured, and at 5 s
  // the best one takes over at the same spot (sooner if this one has been stopping). If every server is as slow as
  // this one, it's the connection: switching wouldn't help, so the quality goes down a step instead.
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !sourceKey || !online) return;
    const MAX_WAIT = 5000;
    let alive = true;
    let started = false;
    let firstT = Infinity;
    let noted = false;
    let since = 0;
    let lastT = -1;
    let jumped = 0;
    let counted = false;
    let goodSince = 0;
    let lookedAround = false;
    let kicked = false;
    let check: { at: number; done: boolean; rank: Ranked | null } | null = null;
    const stops: number[] = [];
    const lowAt = { at: 0, b: 0, eased: 0 };
    // A video that is one file: its own sign that data comes in.
    let fileAt = 0;
    // A file that is coming in counts like a piece of a playlist: the watchdog only leaves a server that sends nothing.
    const onProgress = () => void (fileAt = pieceAt.current = Date.now());
    // Nothing has come in yet: counted from now, not as "for ever". A server that takes 8 s to answer (archive.org)
    // was left at once as dead, and with no other server the video never played.
    const begun = Date.now();
    const quiet = (now: number) => now - Math.max(pieceAt.current, begun);
    v.addEventListener('progress', onProgress);
    const onSeek = () => void (jumped = Date.now());
    v.addEventListener('seeking', onSeek);
    /** Measures this server and the next ones, at the same time. */
    const measure = () => {
      const { list, idx } = streamsRef.current;
      if (!list) return;
      // Pieces do come in: with no other server to go to (or a line that is slow by itself), measuring would only take
      // more of it away.
      if ((list.length < 2 || slowLine()) && quiet(Date.now()) < 8000) return void (check = { at: Date.now(), done: true, rank: null });
      const c: NonNullable<typeof check> = (check = { at: Date.now(), done: false, rank: null });
      void rankStreams([...list.slice(idx, idx + 4), ...list.slice(0, idx)].slice(0, 4), 3000)
        .catch(() => null)
        .then((x) => ((c.rank = x), (c.done = true)));
    };
    const stop = () => {
      alive = false;
      clearInterval(timer);
    };
    const timer = setInterval(() => {
      if (!alive) return;
      const now = Date.now();
      const t = v.currentTime;
      const moved = t !== lastT;
      const coming = arriving.current();
      if (coming?.fresh) pieceAt.current = now;
      if (moved && v.readyState >= 3) {
        // Sound, but a picture this device can't show (some HEVC and AV1 files): as good as broken.
        if (t - firstT > 3 && !v.videoWidth && v.duration > 60) {
          stop();
          return failover('This video’s picture can’t be shown on this device.');
        }
        if (!started) firstT = t;
        else if (!noted && t - firstT > 5 && props.kind === 'online') {
          noted = true;
          notePlayback(srcId, true);
        }
        started = true;
      }
      lastT = t;
      const idle = navigator.onLine === false || (started && v.paused) || v.ended || v.readyState >= 3 || !!v.error || hopping.current;
      if (idle || (moved && started && !v.seeking)) {
        since = 0;
        counted = false;
        kicked = false;
        if (check && now - check.at > 15_000) check = null;
        const b = bufferAhead(v);
        const left = (v.duration || 0) - t;
        if (started && !v.paused && left > 30) {
          // Running low: know where to go before it stops.
          if (b < 8 && !(coming && coming.eta < b) && now - jumped > 5000 && !check && goodSince && now - goodSince > 1200) measure();
          if (b >= 8) goodSince = now;
          // Shrinking towards nothing: a step lower in quality now, before it stops.
          if (now - lowAt.at > 6000) {
            if (b < 14 && lowAt.b - b > 2.5 && now - jumped > 10_000 && now - lowAt.eased > 20_000 && ease()) lowAt.eased = now;
            lowAt.at = now;
            lowAt.b = b;
          }
          // Playing well, with video to spare: find a second source if this one has no other good server.
          if (!lookedAround && b > 40 && t > 5) {
            lookedAround = true;
            const { list, idx } = streamsRef.current;
            const con = (navigator as any).connection;
            if (list && list.length - idx - 1 < 2 && !con?.saveData && con?.type !== 'cellular') setTimeout(() => alive && findStandby(), 15_000);
          }
        }
        return;
      }
      if (!since) since = now;
      const still = now - since;
      const { list, idx } = streamsRef.current;
      if (started && !counted && still >= 1500 && now - jumped > 8000) {
        counted = true;
        stops.push(now);
        while (now - stops[0] > 120_000) stops.shift();
      }
      // The video is on its way and nearly here. Measuring other servers or asking again now would take the line away
      // from it: that is what kept episodes buffering at the start.
      if (still < 20_000 && coming && coming.eta < 6) return;
      if (still < 4000 && !hlsRef.current && now - fileAt < 1000) return;
      if (still >= (started ? 900 : 2000) && !check) measure();
      // It has been stopping again and again: don't wait the full five seconds this time.
      const cur = list?.[idx];
      const rank = check?.done ? check.rank : null;
      // Already known that this server gives nothing (or far too little) while another is fast: go right away.
      const dead = !!rank && !!cur && (rank.speeds.get(cur) ?? 0) < 0.6 && rank.streams.some((x) => x !== cur && (rank.speeds.get(x) ?? 0) >= 1.3);
      const limit = dead ? 600 : started && stops.length >= 2 ? 2200 : MAX_WAIT;
      if (still < limit) return;
      if (check && !check.done && now - check.at < 3400) return; // the answer is a moment away
      if (rank && cur) {
        const speed = (x: ExtStream) => rank.speeds.get(x) ?? 0;
        const next = rank.streams.find((x) => x !== cur && speed(x) > 0);
        // Clearly faster, not just a little: what has arrived from this one is lost, and two equally slow servers
        // would hand the video back and forth.
        const better = next && speed(next) > speed(cur) * 1.5 && (speed(cur) < 1.3 || still > 8000);
        if (next && better) {
          stop();
          return switchTo(next, rank.streams);
        }
        if (speed(cur) === 0 && quiet(now) > 30_000) {
          // This server is gone, and so are the others here.
          stop();
          return failover(started ? 'This stream stopped.' : 'This stream did not start.');
        }
        if (standbyNow() && speed(cur) < 1.3) {
          stop();
          return void takeStandby();
        }
      } else if (check?.done && quiet(now) > 30_000) {
        stop();
        return failover('This stream stopped.');
      }
      if (!kicked) {
        // The server is fine, or as good as any: ask again from here, a quality step lower if it's too much.
        kicked = true;
        if (!rank || !cur || (rank.speeds.get(cur) ?? 0) < 1.3) ease();
        if (!coming) hlsRef.current?.startLoad(v.currentTime || -1);
        if (started || !slowLine()) findStandby();
      }
      // Still nothing: whatever the measurements say, this isn't working. A stream that does send pieces, only slowly
      // (a weak connection), gets longer: giving up would start the loading all over.
      const trickles = now - pieceAt.current < 30_000 || (!!rank && !!cur && (rank.speeds.get(cur) ?? 0) > 0);
      // A piece that is still coming in isn't thrown away for a fresh start of the same.
      if (still >= (coming ? 120_000 : trickles ? 45_000 : started ? 12_000 : 15_000)) {
        stop();
        failover(started ? 'This stream kept stopping.' : 'This stream did not start.');
      }
    }, 400);
    return () => {
      stop();
      v.removeEventListener('progress', onProgress);
      v.removeEventListener('seeking', onSeek);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceKey, freshTry]);

  // Sleep timer: pause when the time is up.
  useEffect(() => {
    if (typeof sleep !== 'number') return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= sleep) {
        videoRef.current?.pause();
        setSleep(null);
        toast('Sleep timer: paused');
      }
    }, 1000);
    return () => clearInterval(t);
  }, [sleep]);

  // Up next: count down, then play the next episode.
  useEffect(() => {
    if (upNext == null) return;
    if (upNext <= 0) {
      setUpNext(null);
      byItself.count++;
      byItself.last = Date.now();
      goNext();
      return;
    }
    const t = setTimeout(() => setUpNext((n) => (n == null ? n : n - 1)), 1000);
    return () => clearTimeout(t);
  }, [upNext, goNext]);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const on = () => setPip(true);
    const off = () => setPip(false);
    v.addEventListener('enterpictureinpicture', on);
    v.addEventListener('leavepictureinpicture', off);
    return () => {
      v.removeEventListener('enterpictureinpicture', on);
      v.removeEventListener('leavepictureinpicture', off);
      if (document.pictureInPictureElement === v) void document.exitPictureInPicture().catch(() => {});
    };
  }, []);
  // Night sound: loud parts come down. Kept on this device.
  const [night, setNight] = useState(() => localStorage.getItem('lumina.night') === '1');
  const nightRef = useRef<NightSound | null>(null);
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const n = (nightRef.current = nightSound(v));
    return () => n.close();
  }, []);
  useEffect(() => {
    localStorage.setItem('lumina.night', night ? '1' : '0');
    nightRef.current?.set(night);
  }, [night]);
  // Sharper picture (Anime4K), drawn over the video. Kept on this device: another one may be too slow for it.
  const [sharp, setSharp] = useState(() => canSharpen() && localStorage.getItem('lumina.sharp') === '1');
  const sharpCanvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const v = videoRef.current;
    if (!sharp || !v || !sharpCanvas.current) return;
    return sharpen(v, sharpCanvas.current, (why) => {
      setSharp(false);
      localStorage.setItem('lumina.sharp', '0');
      toast(why === 'slow' ? "Sharper picture is off: it's too much work for this device" : "Sharper picture doesn't work on this device's graphics", 'info');
    });
  }, [sharp]);
  const toggleSharp = () => {
    localStorage.setItem('lumina.sharp', sharp ? '0' : '1');
    setSharp(!sharp);
    if (!sharp && (videoRef.current?.videoHeight ?? 0) > SHARP_MAX) toast('This video is sharp already. Lower qualities will be sharpened.', 'info');
  };
  const togglePip = () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) void document.exitPictureInPicture().catch(() => {});
    else void v.requestPictureInPicture().catch((e) => toast(`Picture-in-picture isn't available: ${e.message}`, 'error'));
  };

  // Video events
  const onLoadedMetadata = () => {
    const v = videoRef.current!;
    setDuration(v.duration);
    // Skip times belong to one cut of the episode: fetch again when a new stream (sub/dub, server) is another length.
    if (malId && !sourceSkips.current && Number.isFinite(v.duration) && Math.abs(skipLen.current - v.duration) > 2) {
      const len = (skipLen.current = v.duration);
      fetchSkipTimes(malId, Math.floor(epNumber), len).then(
        (s) => skipLen.current === len && !sourceSkips.current && setSkips(s),
        () => skipLen.current === len && setSkips([]),
      );
    }
    if (swapRef.current) {
      // A swapped stream: same moment (in a party, where the others are now), same play/pause state.
      const paused = swapRef.current.paused;
      partyRemote.current = Date.now() + 1500;
      v.currentTime = swapTarget(v.playbackRate);
      pendingSeek.current = null;
      if (paused) v.pause();
      else void v.play().catch(() => {});
      const done = () => {
        v.removeEventListener('seeked', done);
        setTimeout(() => {
          swapRef.current = null;
          partyResync();
        }, 400);
      };
      v.addEventListener('seeked', done);
      return;
    }
    if (pendingSeek.current != null) {
      v.currentTime = pendingSeek.current;
      pendingSeek.current = null;
      return;
    }
    const w = getState().watch[watchKey];
    const ptNow = getParty();
    // A party guest starts where the host is: resuming at their own spot made everyone jump there.
    if (ptNow.status === 'live' && ptNow.role === 'guest') return;
    if (w && w.t > 5 && w.t < v.duration - 60) {
      v.currentTime = w.t;
      toast(`Resumed at ${formatTime(w.t)}`);
    }
  };

  /** Buffered bar: the range that holds the playhead (kept current while paused, too). */
  const updateBuffered = () => {
    const v = videoRef.current;
    if (!v) return;
    let buf = 0;
    for (let i = 0; i < v.buffered.length; i++) {
      if (v.buffered.start(i) <= v.currentTime + 0.5 && v.buffered.end(i) >= v.currentTime) buf = v.buffered.end(i);
    }
    setBuffered(buf);
  };
  /** Paused with the frame already decoded: nothing is loading, whatever 'waiting' said. */
  const settleLoading = () => {
    const v = videoRef.current;
    if (v && (v.readyState >= 3 || (v.paused && v.readyState >= 2))) setLoading(false);
  };

  /** When the picture last moved on: the diary counts the time that really went by, at any speed. */
  const tickAt = useRef(0);
  const onTimeUpdate = () => {
    const v = videoRef.current!;
    setTime(v.currentTime);
    const tick = Date.now();
    if (!v.paused && tick - tickAt.current < 3000) noteTime('w', mediaId, (tick - tickAt.current) / 1000, props.kind === 'online' ? props.extId : undefined);
    tickAt.current = tick;
    updateBuffered();
    // Seeked back from the end screen: put it away.
    if (!v.ended && v.duration - v.currentTime > 3) {
      if (finished) setFinished(false);
      if (upNext != null) setUpNext(null);
    }
    // In between, every second: the exact spot, should Lumina be ended from outside.
    noteSpot(() => {
      if (v.paused || swapRef.current || !(v.duration > 0) || !Number.isFinite(v.duration) || v.currentTime < 5 || getParty().status === 'live') return null;
      const prev = getState().watch[watchKey];
      const base = prev && prev.at !== myLast.current?.at && prev.at > sessionBase.current ? sessionBase.current : prev?.at;
      const pos: WatchPos = { t: v.currentTime, d: v.duration, at: Date.now(), ...(base ? { b: base } : {}), ...(prev?.c || syncedRef.current ? { c: 1 as const } : {}) };
      return { key: 'watch', id: watchKey, pos, mediaId, title, number: epNumber };
    });
    if (Date.now() - lastSave.current > 5000) {
      lastSave.current = Date.now();
      savePosition();
    }
    const s = getState();
    // A skip coming up (intro, recap), or the "+85 s" button early on: have the video at its end loading already.
    // Only with plenty in hand: right after the start it took the line from the video itself.
    const spare = bufferAhead(v) > 30;
    if (spare) for (const r of skips) if (r.type !== 'ed' && r.start - v.currentTime < 60 && v.currentTime < r.end) warmAt(r.end);
    if (spare && !skips.length && v.currentTime < 240 && Date.now() - warm85.current > 40_000) {
      warm85.current = Date.now();
      warmAt(v.currentTime + 85);
    }
    // Its links as soon as this video has plenty in hand (some sources take 5 s to answer): "Next" is quick from early on.
    if (!linked.current && props.kind === 'online' && hasNext && v.currentTime > 5 && (bufferAhead(v) > 40 || bufferAhead(v) >= v.duration - v.currentTime - 1)) {
      linked.current = true;
      void sourceStreams(props.extId, props.episodes[nextIndex].id, audio).catch(() => {});
    }
    // Resolve the next episode's streams ahead of time.
    if (!prefetched.current && props.kind === 'online' && hasNext && v.duration > 0 && v.currentTime / v.duration > 0.7) {
      prefetched.current = true;
      void prepareEpisode(props.extId, props.episodes[nextIndex], audio).catch(() => {});
    }
    if (!syncedRef.current && v.duration > 0 && v.currentTime / v.duration >= s.settings.syncThreshold) markWatched();
  };

  /** Past the "counts as watched" mark (or at the end): record it here, on your other devices and on AniList. */
  const markWatched = () => {
    if (syncedRef.current) return;
    syncedRef.current = true;
    const s = getState();
    if (isIncognito()) shelveDone(mediaId, epNumber, totalEpisodes);
    // Kept on this device (and your others) whether or not AniList is linked.
    markWatchedLocal(mediaId, epNumber);
    noteDone('w', mediaId, 0, props.kind === 'online' ? props.extId : undefined);
    // Next episodes for offline, on Wi-Fi, if that's turned on.
    if (props.kind === 'online' && mediaId > 0 && (s.settings.autoDownloadNext ?? 0) > 0) {
      void downloadAhead({ extId: props.extId, itemId: props.itemId, mediaId, title, cover, total: totalEpisodes }, props.episodes, epNumber, audio).then(
        (n) => n > 0 && toast(`Downloading the next ${n === 1 ? 'episode' : `${n} episodes`} for offline`, 'success'),
        () => {},
      );
    }
    savePosition();
    if (s.auth && s.settings.autoSync && mediaId > 0 && !isIncognito()) {
      syncProgress(mediaId, epNumber, totalEpisodes)
        .then((r) => r && toast(`AniList updated: episode ${epNumber}${r.status === 'COMPLETED' ? ' (completed!)' : ''}${r.pending ? ' (will sync when online)' : ''}`, 'success'))
        .catch((e) => toast(`AniList sync failed: ${e.message}`, 'error'));
    }
  };

  const onEnded = () => {
    markWatched();
    savePosition(true);
    if (sleep === 'end') {
      setSleep(null);
      toast('Sleep timer: stopped after this episode');
      return;
    }
    // In a party, guests wait for the host to start the next episode.
    const pt = getParty();
    if (pt.status === 'live' && pt.role === 'guest') return;
    // Last episode of the season (or of what the source has): say so clearly instead of sitting on the last
    // frame, and never roll on into the next season's episodes on its own.
    if (!hasNext || seasonEnd) {
      setUpNext(null);
      setFinished(true);
      return;
    }
    if (!getState().settings.autoNext) return;
    // A long run nobody touched: maybe you fell asleep. Not in a party, where the others are there.
    if (getState().settings.stillThere !== false && pt.status !== 'live' && byItself.count >= 4 && Date.now() - byItself.touched > 90 * 60_000) return setStill(true);
    setUpNext(5);
  };

  // Watch party: let the party read and steer this player, and tell it what the user does.
  const party = usePartyState();
  const [partyOpen, setPartyOpen] = useState(false);
  const partyRemote = useRef(0);
  /** A seek the party asked for is under way (its 'seeked' event isn't the user's). */
  const remoteSeek = useRef(false);
  useEffect(() => {
    const v = videoRef.current;
    if (party.status !== 'live' || !v) return;
    const expected = { play: 0, pause: 0, ratechange: 0 };
    attachPartyPlayer({
      info: () => ({
        mediaId,
        malId,
        title,
        cover,
        total: totalEpisodes,
        extId: online ? props.extId : undefined,
        itemId: online ? props.itemId : undefined,
        ep: epNumber,
        epTitle,
      }),
      read: () => {
        const el = videoRef.current;
        if (!el) return null;
        // Mid-swap the video is reloading: report where it really is, not 0:00 and paused.
        if (swapRef.current) return { pos: swapTarget(el.playbackRate), paused: swapRef.current.paused, rate: el.playbackRate };
        return { pos: el.currentTime, paused: el.paused, rate: el.playbackRate };
      },
      ready: (seconds = 4) => {
        const el = videoRef.current;
        if (!el || swapRef.current || !(el.duration > 0)) return false;
        // HAVE_FUTURE_DATA, plus a few seconds buffered ahead of the playhead.
        if (el.readyState < 3) return false;
        for (let i = 0; i < el.buffered.length; i++) {
          if (el.buffered.start(i) <= el.currentTime + 0.5 && el.buffered.end(i) >= Math.min(el.duration, el.currentTime + seconds) - 0.2) return true;
        }
        return seconds <= 4 && el.readyState >= 4;
      },
      stuck: () => {
        const el = videoRef.current;
        if (!el || el.paused || el.ended) return false;
        // Mid-swap or mid-seek counts as stuck; otherwise only when there's nothing left to play.
        return !!swapRef.current || el.seeking || el.readyState < 3;
      },
      ahead: () => {
        const el = videoRef.current;
        if (!el) return 0;
        for (let i = 0; i < el.buffered.length; i++)
          if (el.buffered.start(i) <= el.currentTime + 0.5 && el.buffered.end(i) > el.currentTime) return el.buffered.end(i) >= el.duration - 1 ? 999 : el.buffered.end(i) - el.currentTime;
        return 0;
      },
      has: (pos) => {
        const el = videoRef.current;
        if (!el || swapRef.current) return false;
        for (let i = 0; i < el.buffered.length; i++) if (el.buffered.start(i) <= pos && el.buffered.end(i) >= Math.min(el.duration, pos + 3) - 0.2) return true;
        return false;
      },
      ease: () => void ease(),
      apply: ({ pos, paused, rate }) => {
        const el = videoRef.current;
        if (!el) return;
        if (swapRef.current) {
          // Still loading the other audio: remember what the host wants, it's applied once the stream is ready.
          swapRef.current = { pos, paused, at: Date.now() };
          return;
        }
        // Streams often start a fraction after 0:00 (or after a gap): a paused video waits forever on the empty bit before it.
        for (let i = 0; i < el.buffered.length; i++) {
          const from = el.buffered.start(i);
          if (pos < from && from - pos < 1) pos = from + 0.05;
        }
        if (!el.duration) pendingSeek.current = pos;
        else if (Math.abs(el.currentTime - pos) > 1.5) {
          // The 'seeking' this causes must not be taken for the user's.
          remoteSeek.current = true;
          el.currentTime = pos;
        }
        // The events this causes aren't the user's (only these: a pause of yours right after a correction still counts).
        const soon = Date.now() + 1200;
        if (Math.abs(el.playbackRate - rate) > 0.01) (expected.ratechange = soon), (el.playbackRate = rate);
        if (paused && !el.paused) (expected.pause = soon), el.pause();
        else if (!paused && el.paused) (expected.play = soon), void el.play().catch(() => {});
      },
    });
    // The player moves the video by itself, too: to its place when a stream has loaded, and a little over small gaps.
    // Sent on as "skipped to 0:00", that threw the whole party back and made everyone load again.
    let begun = !v.paused && v.readyState >= 3 && v.currentTime > 0;
    let wasAt = v.currentTime;
    let seekSend: number | undefined;
    const onPlaying = () => void (begun = true);
    const onEmptied = () => void (begun = false);
    const onTime = () => {
      if (!v.seeking) wasAt = v.currentTime;
    };
    const guest = () => getParty().role === 'guest';
    const local = (a: 'play' | 'pause' | 'rate', e: keyof typeof expected) => () => {
      if (Date.now() < expected[e]) return void (expected[e] = 0);
      if (Date.now() < partyRemote.current || v.ended || swapRef.current || (guest() && !begun)) return;
      partyLocalAction(a);
    };
    // Told when it starts, not when it has loaded: on a slow line that took so long that the next word from the host
    // had already undone it.
    const onSeeking = () => {
      const from = wasAt;
      wasAt = v.currentTime;
      if (remoteSeek.current) return void (remoteSeek.current = false);
      if (Date.now() < partyRemote.current || v.ended || swapRef.current) return;
      if (guest() && (!begun || Math.abs(v.currentTime - from) < 2)) return;
      partySeeking();
      clearTimeout(seekSend); // dragging along the bar: only where it ends
      seekSend = window.setTimeout(() => partyLocalAction('seek'), 200);
    };
    const handlers: Record<string, () => void> = {
      play: local('play', 'play'),
      pause: local('pause', 'pause'),
      ratechange: local('rate', 'ratechange'),
      seeking: onSeeking,
      playing: onPlaying,
      emptied: onEmptied,
      timeupdate: onTime,
    };
    for (const [e, f] of Object.entries(handlers)) v.addEventListener(e, f);
    return () => {
      for (const [e, f] of Object.entries(handlers)) v.removeEventListener(e, f);
      clearTimeout(seekSend);
      attachPartyPlayer(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [party.status, mediaId, epNumber]);

  // Controls
  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    // Interrupted by a pause or a new stream: nothing went wrong.
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
    setFlash({ play: !v.paused, at: Date.now() });
  };
  /**
   * A jump to where nothing is loaded waits for one whole piece. In the best quality that can take seconds, so the first
   * one comes in a quality that's here in a moment (if its playlist is known already), and the next is as good as before.
   */
  const landQuick = (t: number) => {
    const v = videoRef.current;
    const h = hlsRef.current;
    if (!v || !h || !h.autoLevelEnabled || h.levels.length < 2 || !(h.bandwidthEstimate > 0)) return;
    for (let i = 0; i < v.buffered.length; i++) if (v.buffered.start(i) <= t && v.buffered.end(i) > t + 0.5) return;
    const now = h.nextAutoLevel;
    const piece = h.levels[now]?.details?.fragments.find((x) => x.start <= t && t < x.start + x.duration);
    if (!piece || warmed.current.has(piece.url)) return;
    const secs = (l: number) => (h.levels[l].bitrate * piece.duration) / h.bandwidthEstimate;
    let to = now;
    for (let l = now; l >= 0 && secs(to) > 0.6; l--) if (h.levels[l].details) to = l;
    if (to < now) h.nextAutoLevel = to;
  };
  /** Missed what was said: back to where the last line starts (the one before, right after it began), or 6 seconds. */
  const again = () => {
    const v = videoRef.current;
    if (!v) return;
    const t = (v.currentTime - cueAt.lag) / cueAt.scale;
    const said = (activeSub >= 0 ? subs[fileSub]?.cues : undefined)?.filter((c) => !c.sign && c.start < t - 1.2 && c.start > t - 25);
    const from = said?.length ? Math.max(...said.map((c) => c.start)) * cueAt.scale + cueAt.lag - 0.25 : v.currentTime - 6;
    seek(Math.max(0, from));
    if (v.paused) void v.play().catch(() => {});
  };
  const seek = (t: number) => {
    const v = videoRef.current;
    if (!v || !(v.duration > 0)) return;
    const to = Math.max(0, Math.min(v.duration - 0.25, t));
    landQuick(to);
    v.currentTime = to;
    // Move the bar now: waiting for 'timeupdate' made the handle jump back while the video seeked.
    setTime(to);
  };
  // Dragging the seek bar previews the spot and seeks once on release, so the handle follows the mouse/finger.
  const [scrub, setScrub] = useState<number | null>(null);
  const scrubbing = useRef(false);
  const endScrub = (value?: number) => {
    if (!scrubbing.current) return;
    scrubbing.current = false;
    const t = value ?? scrub;
    if (t != null && Number.isFinite(t)) seek(t);
    setScrub(null);
    setHover(null);
  };
  /** Pointer over the controls: they stay up, so a button never fades away under the cursor. */
  const overControls = useRef(false);
  const toggleFullscreen = () => {
    // Android: the player already fills the screen; the button switches between landscape and portrait.
    if (window.lumina.platform === 'android') {
      const next = !fullscreen;
      window.lumina.playerMode?.(next);
      setFullscreen(next);
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrapRef.current?.requestFullscreen();
  };
  const close = () => {
    savePosition();
    if (document.fullscreenElement) void document.exitFullscreen();
    closePlayer();
    // Still in the party: nothing reopens the episode by itself while it just plays on, so offer the way back.
    const pt = getParty();
    if (pt.status === 'live' && pt.playing) toast('You left the screening. The party goes on.', 'alert', { label: 'Back to it', run: () => void backToScreening() });
  };

  useEffect(() => {
    const onFs = () => window.lumina.platform !== 'android' && setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' && (e.target as HTMLInputElement).type !== 'range') return;
      const v = videoRef.current;
      if (!v || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^[0-9]$/.test(e.key) && v.duration) {
        seek((v.duration * Number(e.key)) / 10);
        poke();
        return;
      }
      // With Caps Lock on, too.
      switch (e.key.length === 1 ? e.key.toLowerCase() : e.key) {
        case 'p':
          togglePip();
          break;
        case ' ':
        case 'k':
          e.preventDefault();
          if (!e.repeat) togglePlay(); // held down, it flickered between the two
          break;
        case 'ArrowRight':
          e.preventDefault(); // the seek bar, still focused from a click, would jump on top of this
          seek(v.currentTime + (e.shiftKey ? 30 : 5));
          break;
        case 'ArrowLeft':
          e.preventDefault();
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
        case 'r':
          again();
          break;
        case 'z':
          nudgeDelay(-0.1);
          break;
        case 'x':
          nudgeDelay(0.1);
          break;
        case 'a':
          setFit((f) => (f === 'contain' ? 'cover' : f === 'cover' ? 'fill' : 'contain'));
          break;
        case 'n':
          if (hasNext) goNext();
          break;
        case '?':
        case '/':
          setShowKeys((x) => !x);
          break;
        case 'Escape':
          if (showKeys) setShowKeys(false);
          else if (partyOpen) setPartyOpen(false);
          else if (upNext != null) setUpNext(null);
          else if (menu !== 'none') setMenu('none');
          else if (!document.fullscreenElement) close();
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
  // Android: the brightness swipe sets the screen's brightness, starting from where it is, and gives it back on close.
  useEffect(() => {
    const sb = window.lumina.screenBrightness;
    if (!sb) return;
    void sb.get().then((v) => Number.isFinite(v) && setBrightness(Math.max(0.01, Math.min(1, v))), () => {});
    return () => sb.set(-1);
  }, []);

  /**
   * Shows the controls, and hides them again once the mouse rests: quickly over the picture, a little later over
   * the controls themselves. They stay while a menu is open or you're dragging the seek bar.
   */
  const menuOpen = useRef(false);
  menuOpen.current = menu !== 'none';
  const lastMouse = useRef({ x: -1, y: -1 });
  const poke = () => {
    setShowControls(true);
    clearTimeout(hideTimer.current);
    const idle = overControls.current ? 3000 : 1800;
    hideTimer.current = window.setTimeout(() => {
      if (menuOpen.current || scrubbing.current) return poke();
      if (videoRef.current && !videoRef.current.paused) setShowControls(false);
    }, idle);
  };
  /** Mouse moves: some mice and touchpads report "moves" while resting, which kept the controls up for good. */
  const onMouseMove = (e: React.MouseEvent) => {
    const l = lastMouse.current;
    if (Math.abs(e.clientX - l.x) + Math.abs(e.clientY - l.y) < 3) return;
    lastMouse.current = { x: e.clientX, y: e.clientY };
    poke();
  };

  // Touch: tap shows/hides controls, double-tap left/right seeks 10s,
  // vertical swipe on the left half = brightness, right half = volume.
  /** Held for half a second: faster until let go. Not in a watch party, where everyone shares one speed. */
  const startHold = () => {
    endHold.current?.();
    held.current = false;
    const v = videoRef.current;
    if (!v || v.paused || getParty().status === 'live') return;
    const timer = window.setTimeout(() => {
      if (v.paused || drag.current?.moved) return;
      held.current = true;
      const to = v.playbackRate >= 2 ? 3 : 2;
      v.playbackRate = to;
      setFast(to);
    }, 500);
    const stop = () => {
      clearTimeout(timer);
      for (const n of ['pointerup', 'pointercancel', 'blur']) window.removeEventListener(n, stop);
      endHold.current = null;
      // The speed that is set, also when an episode or a server changed meanwhile.
      if (held.current) v.playbackRate = v.defaultPlaybackRate;
      setFast(0);
    };
    endHold.current = stop;
    for (const n of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(n, stop);
  };
  const onVideoDown = (e: React.PointerEvent<HTMLVideoElement>) => {
    pointerType.current = e.pointerType;
    if (e.button === 0) startHold();
    if (e.pointerType === 'mouse') return;
    const r = e.currentTarget.getBoundingClientRect();
    const left = e.clientX < r.left + r.width / 2;
    drag.current = { x: e.clientX, y: e.clientY, base: left ? brightness : volume, kind: null, moved: false };
    (drag.current as any).left = left;
    // Keep getting this finger's moves and its lift, even over the controls or the bubble.
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* not capturable */
    }
  };
  /** The finger went away without a normal lift (the system took the touch): end the swipe and hide its bubble. */
  const onVideoCancel = () => {
    drag.current = null;
    setTimeout(() => setGesture(null), 500);
  };
  const onVideoMove = (e: React.PointerEvent<HTMLVideoElement>) => {
    const d = drag.current;
    if (!d || e.pointerType === 'mouse' || held.current) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 14) endHold.current?.(); // a swipe, not a hold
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
      const sb = window.lumina.screenBrightness;
      // Android: the screen's own brightness (0.01 – 1). Elsewhere: a filter on the picture (0.25 – 1.5).
      const v = sb ? Math.max(0.01, Math.min(1, d.base - (dy / h) * 1.2)) : Math.max(0.25, Math.min(1.5, d.base - (dy / h) * 1.5));
      setBrightness(v);
      sb?.set(v);
      setGesture({ kind: 'bright', value: v });
    }
  };
  const onVideoTap = (e: React.PointerEvent<HTMLVideoElement>) => {
    if (e.pointerType === 'mouse') return;
    const d = drag.current;
    drag.current = null;
    if (held.current) return;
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
    const next = Math.round(Math.max(0, Math.min(1, volume + (e.deltaY < 0 ? 0.05 : -0.05))) * 100) / 100;
    setVolume(next);
    setMuted(false);
    setGesture({ kind: 'vol', value: next });
    poke();
  };
  useEffect(() => {
    if (!gesture) return;
    // Gone 0.7 s after the last change, or 1.5 s while a finger still rests on the screen. Never left up for good:
    // a swipe the system took over (no lift ever came) used to leave the brightness bubble on screen.
    const t = setTimeout(() => setGesture(null), drag.current ? 1500 : 700);
    return () => clearTimeout(t);
  }, [gesture]);
  // Intros and outros always play; the button jumps past one.
  const activeSkip = skips.find((r) => time >= r.start && time < r.end - 1);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 650);
    return () => clearTimeout(t);
  }, [flash]);
  useEffect(() => {
    if (!seekFlash) return;
    const t = setTimeout(() => setSeekFlash(null), 600);
    return () => clearTimeout(t);
  }, [seekFlash]);

  const changeAudio = () => {
    // keep position (and play state, and the party's sync) when switching Sub <-> Dub
    beginSwap();
  };

  const pct = duration ? (time / duration) * 100 : 0;
  const bufPct = duration ? (buffered / duration) * 100 : 0;

  return (
    <div
      ref={wrapRef}
      className={cx('player', (!showControls && playing) && 'hide-ui', loading && 'is-loading', error && 'has-error', partyOpen && party.status === 'live' && 'party-open')}
      onMouseMove={onMouseMove}
      onMouseLeave={() => playing && setShowControls(false)}
      onWheel={onWheel}
      onPointerDown={(e) => {
        if (menu !== 'none' && !(e.target as HTMLElement).closest('.menu-wrap')) setMenu('none');
      }}
      style={{ ['--sub-scale' as any]: subScale, ['--cover' as any]: cover ? `url("${cover}")` : undefined }}
    >
      <video
        ref={videoRef}
        crossOrigin="anonymous"
        style={{ objectFit: fit, filter: brightness !== 1 && !window.lumina.screenBrightness ? `brightness(${brightness})` : undefined }}
        onPointerDown={onVideoDown}
        onPointerMove={onVideoMove}
        onPointerUp={onVideoTap}
        onPointerCancel={onVideoCancel}
        onClick={() => pointerType.current === 'mouse' && !held.current && togglePlay()}
        onDoubleClick={() => pointerType.current === 'mouse' && toggleFullscreen()}
        onPlay={() => (setPlaying(true), poke())}
        onPause={() => (setPlaying(false), setShowControls(true), settleLoading(), !swapRef.current && savePosition())}
        onSeeked={() => (settleLoading(), updateBuffered(), !swapRef.current && savePosition())}
        onLoadedData={settleLoading}
        onProgress={updateBuffered}
        onWaiting={() => setLoading(true)}
        onPlaying={() => {
          setLoading(false);
          setError(''); // given up on, but it came through after all
          const cur = streams?.[streamIdx];
          if (cur && props.kind === 'online' && mediaId > 0 && mirrorSaved.current !== cur.url) {
            mirrorSaved.current = cur.url;
            rememberMirror(mediaId, srcId, cur);
          }
        }}
        onCanPlay={() => (setLoading(false), setError(''))}
        onLoadedMetadata={onLoadedMetadata}
        onTimeUpdate={onTimeUpdate}
        onEnded={onEnded}
        onError={() => {
          const v = videoRef.current;
          if (!v?.src || v.src.startsWith('blob:')) return; // hls.js reports its own errors
          failover('This video format could not be played.');
        }}
      />
      <canvas ref={sharpCanvas} className="sharp" style={{ objectFit: fit, filter: brightness !== 1 && !window.lumina.screenBrightness ? `brightness(${brightness})` : undefined }} aria-hidden />

      {loading && !error && !duration && cover && <div className="player-backdrop" />}
      {loading && !error && (
        <div className="player-center">
          <div className="player-loading">
            <Spinner size={46} />
            <div className="loading-phase" key={duration && phase === 'connecting' ? 'buf' : phase}>
              {duration && phase === 'connecting'
                ? 'Buffering…'
                : phase === 'switch'
                  ? 'Finding this episode on another source…'
                  : phase === 'audio'
                  ? `Finding the ${audio.toUpperCase()} on your sources…`
                  : phase === 'repos'
                  ? 'Not on your sources: checking your repositories…'
                  : phase === 'streams'
                  ? 'Finding streams…'
                  : phase === 'mirror'
                    ? 'Picking the fastest mirror…'
                    : streams && streams.length > 1
                      ? `Connecting to mirror ${streamIdx + 1} of ${streams.length}…`
                      : 'Connecting…'}
            </div>
            {stalled && phase === 'connecting' && (
              <div className="stall-hint glass strong">
                <span>{duration ? 'Still buffering: this source is slow right now.' : 'This source is taking a while to start.'}</span>
                {streams && (
                  <button className="btn sm primary" onClick={() => failover('')}>
                    Try another stream
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {showKeys && (
        <div className="keys-overlay" onClick={() => setShowKeys(false)}>
          <div className="keys-card glass strong" onClick={(e) => e.stopPropagation()}>
            <div className="keys-head">
              <h3>Keyboard shortcuts</h3>
              <button className="icon-btn" onClick={() => setShowKeys(false)} aria-label="Close">✕</button>
            </div>
            <div className="keys-grid">
              {([
                ['Space / K', 'Play or pause'],
                ['← / →', 'Back or forward 5 s (Shift: 30 s)'],
                ['↑ / ↓', 'Volume'],
                ['M', 'Mute'],
                ['0 – 9', 'Jump to 0% … 90%'],
                ['S', 'Skip intro (or 85 s)'],
                ['N', 'Next episode'],
                ['[ / ]', 'Slower / faster'],
                ['Hold the picture', 'Double speed'],
                [', / .', 'Frame back / forward (paused)'],
                ['R', 'Hear the last line again'],
                ['Z / X', 'Subtitles earlier / later'],
                ['A', 'Fit, Zoom, Stretch'],
                ['F', 'Fullscreen'],
                ['P', 'Picture-in-picture'],
                ['?', 'Show or hide this list'],
                ['Esc', 'Close'],
              ] as const).map(([k, what]) => (
                <div className="keys-row" key={k}>
                  <span className="keys-k">{k.split(' / ').map((x, i) => <kbd key={i}>{x}</kbd>)}</span>
                  <span>{what}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {flash && !loading && (
        <div key={flash.at} className="center-flash" aria-hidden>
          {flash.play ? <IPlay size={38} /> : <IPause size={38} />}
        </div>
      )}
      {upNext != null && hasNext && (
        <div className="up-next glass strong">
          <div className="up-next-ring" style={{ ['--p' as any]: upNext / 5 }}>
            <b>{upNext}</b>
          </div>
          <div className="up-next-text">
            <span className="muted small">Up next</span>
            <b>Episode {online ? props.episodes[nextIndex]?.number : props.queue[queueIdx + 1]?.episode}</b>
          </div>
          <button className="btn sm primary" onClick={() => (setUpNext(null), goNext())}>
            <INext size={16} /> Play now
          </button>
          <button className="btn sm glass" onClick={() => setUpNext(null)}>
            Cancel
          </button>
        </div>
      )}
      {filling != null && !error && (
        <div className="filling" role="status">
          <b>Your internet is slower than this video</b>
          <span className="muted">Loading some ahead, so it doesn’t keep stopping.</span>
          <div className="filling-bar"><i style={{ transform: `scaleX(${filling})` }} /></div>
          <button className="btn sm glass" onClick={() => stopHold.current()}>Play now</button>
        </div>
      )}
      {still && !finished && !error && (
        <div className="still" role="dialog" aria-label="Still watching?">
          <div className="glass strong">
            <h2>Still watching?</h2>
            <span className="muted">The next episode waits until you say so.</span>
            <div className="row-actions">
              <button className="btn primary" autoFocus onClick={() => (setStill(false), goNext())}>Yes, go on</button>
              <button className="btn glass" onClick={close}>That's it for today</button>
            </div>
          </div>
        </div>
      )}
      {finished && !error && (
        <EndScene
          kind="anime"
          mediaId={mediaId}
          title={title}
          cover={props.kind === 'online' ? props.cover : props.task.cover}
          at={epNumber}
          total={totalEpisodes}
          done={!!seasonEnd}
          onBack={() => setFinished(false)}
          onLeave={close}
          actions={
            <>
              {hasNext && seasonEnd && (
                <button className="btn glass" onClick={() => (setFinished(false), goNext())}>
                  Keep going: episode {online ? props.episodes[nextIndex]?.number : ''}
                </button>
              )}
              <button
                className="btn glass"
                onClick={() => {
                  const v = videoRef.current;
                  setFinished(false);
                  if (v) (v.currentTime = 0), void v.play().catch(() => {});
                }}
              >
                Watch again
              </button>
              <button className="btn ghost" onClick={close}>
                <IBack size={16} /> Back to episodes
              </button>
            </>
          }
        />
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
              {missing?.repo && (
                <button className="btn primary" onClick={installFound}>
                  Install {missing.repo.meta.name} and play
                </button>
              )}
              {missing && !missing.repo && (
                <button className="btn primary" onClick={() => (clearMissing(), setFreshTry((n) => n + 1))}>
                  Try again
                </button>
              )}
              {missing?.unlabelled && (
                <button className="btn glass" title="This source doesn't say whether it is dubbed" onClick={playUnlabelled}>
                  Play {getState().installed[missing.unlabelled.extId]?.name ?? 'another source'} (audio not stated)
                </button>
              )}
              {missing && (
                <button className="btn glass" onClick={() => updateSettings({ audio: audio === 'dub' ? 'sub' : 'dub' })}>
                  Switch to {audio === 'dub' ? 'SUB' : 'DUB'}
                </button>
              )}
              <button className="btn glass" onClick={close}>Close</button>
            </div>
          </div>
        </div>
      )}

      {readSigns !== 'off' && activeSub >= 0 && !fileSigns && !error && !finished && duration > 0 && (
        <ScreenText key={`${sourceKey}|${epNumber}`} video={videoRef} fit={fit} mode={readSigns} from={origin === 'CN' ? 'zh-CN' : 'ja'} skip={(t) => skipsRef.current.some((s) => s.type !== 'recap' && t >= s.start && t < s.end)} remember={`${watchKey}|${Math.round(duration)}`} keep={!incognito} />
      )}
      {inPlace && <Signs key={fileSub} ass={inPlace} video={videoRef} fit={fit} clock={cueAt} />}
      {activeSub >= 0 && (
        <div className={cx('subs-high', (showControls || !playing) && 'lift')}>
          <SubLines rows={spoken(shown.top, shown.topWho)} lang={subLang} top />
          {shown.signs && <div className="signs-small">{shown.signs}</div>}
        </div>
      )}
      {activeSub >= 0 && <SubLines rows={spoken(shown.text, shown.who)} lang={subLang} lift={showControls || !playing} />}
      {scene.length > 0 && showControls && !finished && !still && menu === 'none' && !loading && (
        <div className="scene-cast" aria-label="In this scene">
          <span>In this scene</span>
          {scene.map((x) => {
            const inside = (
              <>
                {x.face ? <SourceImg src={x.face} wide={48} none={null} /> : <i style={{ background: x.color }}>{x.teller !== undefined && !x.full ? '?' : x.name.slice(0, 1)}</i>}
                <b style={{ color: x.color }}>{x.full ?? x.name}{x.maybe && '?'}</b>
              </>
            );
            return x.teller === undefined ? <div key={x.name}>{inside}</div> : (
              <button key={x.teller} title="Who is this?" onClick={(e) => (e.stopPropagation(), setWhoAsked(x))}>
                {inside}
                <small>{x.full ? 'Change' : 'Who is this?'}</small>
              </button>
            );
          })}
        </div>
      )}
      {whoAsked && !playing && (
        <WhoPicker voice={whoAsked} cast={cast} close={() => setWhoAsked(null)} pick={(name) => (voicesRef.current?.pick(whoAsked.teller!, name), setWhoAsked(null), toast(`${name} it is, in every episode from now on.`, 'success'))} />
      )}
      {gesture && (
        <div className="gesture-hud glass strong">
          {gesture.kind === 'vol' ? <IVolume size={18} /> : <span>☀</span>}
          <div className="gesture-bar">
            <span
              style={{
                width: `${Math.round((gesture.kind === 'vol' || window.lumina.screenBrightness ? gesture.value : (gesture.value - 0.25) / 1.25) * 100)}%`,
              }}
            />
          </div>
        </div>
      )}
      {fast > 0 && <div className="fast-hud glass strong">{fast}× speed</div>}
      {activeSkip && (
        <button key={`${activeSkip.type}${activeSkip.start}`} className="skip-chip btn primary" onClick={() => seek(activeSkip.end)}>
          <ISkip size={16} /> {activeSkip.type === 'op' ? 'Skip intro' : activeSkip.type === 'recap' ? 'Skip recap' : 'Skip outro'}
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
        <button className="icon-btn" onClick={goNext} disabled={!hasNext} aria-label="Next episode">
          <INext size={26} />
        </button>
      </div>
      <div
        className="player-top"
        onPointerEnter={(e) => e.pointerType === 'mouse' && (overControls.current = true)}
        onPointerLeave={() => (overControls.current = false)}
      >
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
        <IncognitoPill />
        {party.status === 'live' && (
          <button className={cx('party-pill', partyOpen && 'on')} onClick={(e) => (e.stopPropagation(), setPartyOpen((x) => !x))} title="Watch party">
            <IUsers size={15} /> <span className="pp-label">Party · </span>
            {party.members.length}
          </button>
        )}
        {window.lumina.platform !== 'android' && (
          <button className="icon-btn keys-btn" onClick={() => setShowKeys((x) => !x)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts">
            ?
          </button>
        )}
        {online && <AudioToggle size="sm" onChange={changeAudio} />}
      </div>
      {partyOpen && party.status === 'live' && (
        <div className="player-party-backdrop" onClick={(e) => (e.stopPropagation(), setPartyOpen(false))} onPointerDown={(e) => e.stopPropagation()} />
      )}
      {partyOpen && party.status === 'live' && (
        <div className="player-party glass strong" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
          <PartyPanel compact onClose={() => setPartyOpen(false)} />
        </div>
      )}

      <div
        className="player-bottom glass strong"
        onClick={(e) => e.stopPropagation()}
        onPointerEnter={(e) => e.pointerType === 'mouse' && (overControls.current = true)}
        onPointerLeave={() => (overControls.current = false)}
      >
        <div
          className={cx('seek', scrub != null && 'scrubbing')}
          onPointerMove={(e) => {
            if (!duration || e.pointerType !== 'mouse' && !scrubbing.current) return;
            const r = e.currentTarget.getBoundingClientRect();
            const f = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
            setHover({ x: e.clientX - r.left, t: f * duration });
            clearTimeout(hoverWarm.current);
            hoverWarm.current = window.setTimeout(() => warmAt(f * duration), 140);
          }}
          onPointerLeave={() => !scrubbing.current && setHover(null)}
        >
          <div className="seek-buf" style={{ width: `${bufPct}%` }} />
          <div className="seek-fill" style={{ width: `${duration ? ((scrub ?? time) / duration) * 100 : pct}%` }} />
          {skips.map((r, i) => (
            <div key={i} className="seek-skip" style={{ left: `${(r.start / (duration || 1)) * 100}%`, width: `${((r.end - r.start) / (duration || 1)) * 100}%` }} />
          ))}
          <ScrubPreview info={srcInfo.current} t={hover?.t ?? 0} x={hover?.x ?? 0} enabled={scrubOn} visible={!!hover} />
          <input
            type="range"
            min={0}
            max={duration || 1}
            step="any"
            value={scrub ?? time}
            disabled={!duration}
            onPointerDown={(e) => {
              scrubbing.current = true;
              poke();
              // Where you press is usually where you land: a head start until you let go.
              const r = e.currentTarget.getBoundingClientRect();
              if (duration) warmAt(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration);
              // Keep getting the move/up events even when the pointer leaves the thin bar.
              try {
                e.currentTarget.setPointerCapture(e.pointerId);
              } catch {
                /* not supported */
              }
            }}
            onPointerUp={(e) => endScrub(Number(e.currentTarget.value))}
            onPointerCancel={(e) => endScrub(Number(e.currentTarget.value))}
            onLostPointerCapture={(e) => endScrub(Number(e.currentTarget.value))}
            onChange={(e) => {
              const t = Number(e.target.value);
              if (scrubbing.current) {
                setScrub(t);
                const r = e.currentTarget.getBoundingClientRect();
                setHover({ x: (t / (duration || 1)) * r.width, t });
              } else seek(t); // keyboard arrows on the focused bar
            }}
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
          <button className="icon-btn" onClick={goNext} disabled={!hasNext} title="Next episode (N)">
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
          {canSharpen() && (
            <button className={cx('btn sm glass', sharp && 'on')} onClick={toggleSharp} aria-pressed={sharp} title="Sharper lines for videos under 1080p (Anime4K). Uses more power.">
              Sharper
            </button>
          )}
          <div className="menu-wrap">
            <button className={cx('icon-btn', activeSub >= 0 && 'active')} onClick={() => setMenu(menu === 'subs' ? 'none' : 'subs')} title="Subtitles">
              <ICC size={20} />
            </button>
            {menu === 'subs' && (
              <div className="menu glass strong">
                <button className={cx(activeSub === -1 && 'on')} onClick={() => ((subChosen.current = true), setActiveSub(-1), localStorage.setItem(pickKey(dubbed), 'off'), setMenu('none'))}>Off</button>
                {allSubs.map((s, i) => (
                  <button
                    key={s.voice ? 'voice' : s.src || `hls${s.hlsId}`}
                    className={cx(activeSub === i && 'on')}
                    onClick={() => {
                      setMenu('none');
                      if (s.voice) return matchVoices();
                      subChosen.current = true;
                      setActiveSub(i);
                      localStorage.setItem(pickKey(dubbed), JSON.stringify({ lang: s.lang ?? '', label: s.label }));
                    }}
                  >
                    {s.label}
                    {s.ownId && (
                      <span
                        role="button"
                        tabIndex={0}
                        className="sub-remove"
                        title="Remove from this download"
                        aria-label={`Remove ${s.label}`}
                        onClick={(e) => (e.stopPropagation(), removeSub(i))}
                        onKeyDown={(e) => e.key === 'Enter' && (e.stopPropagation(), removeSub(i))}
                      >
                        ×
                      </span>
                    )}
                  </button>
                ))}
                {dubbed && <div className="sub-note">{voiceOn ? 'Written down from the voices on this device. A word can be misheard.' : 'Subtitles from the source are often translated from the Japanese and differ from the Dub.'}</div>}
                {!allSubs.length && <span className="muted small">No subtitle tracks</span>}
                <button onClick={() => subFileRef.current?.click()}>{task ? 'Add a file to this download… (SRT / VTT / ASS)' : 'Load file… (SRT / VTT / ASS)'}</button>
                {activeSub >= 0 && <button onClick={() => (setMenu('none'), again())} title="R">Hear the last line again</button>}
                <div className="menu-row">
                  <span>Delay</span>
                  <button onClick={() => nudgeDelay(-0.1)} title="Z">−</button>
                  <b>{(voiceOn ? voiceLag : cueAt.lag).toFixed(1)}s</b>
                  <button onClick={() => nudgeDelay(0.1)} title="X">+</button>
                </div>
                {activeSub >= 0 && activeSub < subs.length && (
                  <button className={cx(autoSubs && 'on')} onClick={() => updateSettings({ subAutoSync: !autoSubs })} title="Lines subtitles up with the voices by itself">
                    Auto-sync: {!autoSubs ? 'Off' : shift ? 'lined up' : 'listening…'}
                  </button>
                )}
                {activeSub >= 0 && (
                    <button className={cx(subWho !== 'off' && 'on')} onClick={() => updateSettings({ subWho: subWho === 'name' ? 'color' : subWho === 'color' ? 'off' : 'name' })}>
                      Who is speaking: {subWho === 'name' ? 'Name' : subWho === 'color' ? 'Colour' : 'Off'}
                    </button>
                )}
                {wantWho && <div className="sub-note">Recognised by the voices, on this device. Pause to say who somebody is.</div>}
                <div className="menu-row">
                  <span>Size</span>
                  <button onClick={() => updateSettings({ subScale: Math.max(0.6, Math.round((subScale - 0.1) * 10) / 10) })}>−</button>
                  <b>{Math.round(subScale * 100)}%</b>
                  <button onClick={() => updateSettings({ subScale: Math.min(2, Math.round((subScale + 0.1) * 10) / 10) })}>+</button>
                </div>
              </div>
            )}
          </div>
          {props.kind === 'online' && mediaId > 0 && (
            <div className="menu-wrap">
              <button className="btn sm glass player-source" onClick={() => setMenu(menu === 'source' ? 'none' : 'source')} title="Source">
                {getState().installed[srcId]?.name ?? 'Source'}
              </button>
              {menu === 'source' && (
                <div className="menu glass strong">
                  <div className="menu-title">Source</div>
                  <button className={cx(!isManualSource(mediaId) && 'on')} onClick={() => void pickSource('auto')}>
                    Auto · best that plays
                  </button>
                  {[...videoSources(null).first, ...videoSources(null).rest].map((e) => (
                    <button key={e.id} className={cx(e.id === srcId && 'on')} onClick={() => void pickSource(e.id)}>
                      {e.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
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
                        beginSwap();
                        setStreamIdx(i);
                        setMenu('none');
                      }}
                    >
                      {s.quality ?? `Stream ${i + 1}`} {streamCut(s) && !/censor|uncut|bd|blu/i.test(s.quality ?? '') ? `· ${CUT_NAMES[streamCut(s) as 'uncut']}` : ''} {s.audio ? `· ${s.audio.toUpperCase()}` : ''}
                    </button>
                  ))}
                  {window.lumina.castVideo && stream && (
                    <button
                      className="menu-cast"
                      onClick={() => {
                        setMenu('none');
                        videoRef.current?.pause();
                        savePosition();
                        void window.lumina.castVideo!(stream.url, stream.headers, `${title} · Episode ${epNumber}`, stream.type === 'hls' && !stream.dash).catch((e) =>
                          toast(String(e?.message ?? e), 'error'),
                        );
                      }}
                    >
                      Cast or open in another app…
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="menu-wrap">
            <button
              className={cx('btn sm glass', (sleep != null || night) && 'on')}
              onClick={() => setMenu(menu === 'sleep' ? 'none' : 'sleep')}
              title="Sleep timer and night sound"
            >
              <svg width={15} height={15} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
              </svg>
              {sleep === 'end' ? 'End' : typeof sleep === 'number' ? `${Math.max(1, Math.ceil((sleep - now) / 60000))}m` : ''}
            </button>
            {menu === 'sleep' && (
              <div className="menu glass strong">
                <div className="menu-title">Sleep timer</div>
                {([['Off', null], ['End of episode', 'end'], ['15 minutes', 15], ['30 minutes', 30], ['45 minutes', 45], ['1 hour', 60]] as const).map(([label, v]) => (
                  <button
                    key={label}
                    className={cx((v === null ? sleep === null : v === 'end' ? sleep === 'end' : false) && 'on')}
                    onClick={() => {
                      setSleep(v === null || v === 'end' ? v : Date.now() + v * 60_000);
                      setNow(Date.now());
                      setMenu('none');
                      if (v) toast(v === 'end' ? 'Stops after this episode' : `Pauses in ${label}`);
                    }}
                  >
                    {label}
                  </button>
                ))}
                <div className="menu-title">Sound</div>
                <button className={cx(night && 'on')} aria-pressed={night} onClick={() => (setNight(!night), setMenu('none'))} title="Turns loud moments down and leaves voices as they are">
                  Night sound
                </button>
              </div>
            )}
          </div>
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
          {document.pictureInPictureEnabled && (
            <button className={cx('icon-btn', pip && 'active')} onClick={togglePip} title="Picture-in-picture (P)">
              <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <rect x="2.5" y="4.5" width="19" height="15" rx="3" />
                <rect x="12" y="11" width="7" height="6" rx="1.5" fill="currentColor" stroke="none" />
              </svg>
            </button>
          )}
          <button className="icon-btn" onClick={toggleFullscreen} title={fullscreen ? 'Exit fullscreen (F)' : 'Fullscreen (F)'}>
            <IFull size={20} />
          </button>
        </div>
      </div>
    </div>
  );
}

/** Thumbnail above the seek bar: a second, muted, low-quality copy of the video seeked to the hovered time. */
function ScrubPreview({ info, t, x, enabled, visible }: { info: { src: string; isHls: boolean } | null; t: number; x: number; enabled: boolean; visible: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const busy = useRef(false);
  const want = useRef(t);
  want.current = t;
  // The preview player starts on the first hover, then stays loaded for this source.
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(false), [info]);
  useEffect(() => {
    if (visible) setArmed(true);
  }, [visible]);
  useEffect(() => {
    const v = ref.current;
    if (!v || !info || !enabled || !armed) return;
    busy.current = false;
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
  }, [info, enabled, armed]);
  useEffect(() => {
    if (visible) (ref.current as any)?.__seek?.();
  }, [t, visible]);
  return (
    <div className={cx('scrub-preview', visible && 'show')} style={{ left: x }}>
      {enabled && info && armed && <video ref={ref} muted playsInline preload="metadata" crossOrigin="anonymous" />}
      <span>{formatTime(t)}</span>
    </div>
  );
}
