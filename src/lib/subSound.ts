// Gives subSync.ts the sound of what's being watched: from the pieces hls.js has buffered (minutes ahead of the
// picture), or, for a plain video file, from the sound as it plays.
import Hls from 'hls.js';
import type { SubSync } from './subSync';
import type { Ears } from '../voice/listen';
import { RATE as SPEECH_RATE } from '../voice/ear';

const RATE = 8000;

function mono(b: AudioBuffer): Float32Array {
  const out = new Float32Array(b.length);
  for (let c = 0; c < b.numberOfChannels; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i] / b.numberOfChannels;
  }
  return out;
}
const hasBox = (d: Uint8Array, name: string) => {
  // Top-level boxes only.
  for (let p = 0; p + 8 <= d.length; ) {
    const size = ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
    if (String.fromCharCode(d[p + 4], d[p + 5], d[p + 6], d[p + 7]) === name) return true;
    if (size < 8) break;
    p += size;
  }
  return false;
};

/**
 * `wanted`: true (there are subtitles to line up), false (there aren't), null (not known yet: the sound is kept).
 * `ears` ("Spoken words", for a dub) gets every piece as well, still packed.
 */
export function listenToHls(hls: Hls, sync: SubSync, wanted: () => boolean | null, ears: Ears | null): () => void {
  let alive = true;
  let init: Uint8Array | null = null;
  let parts: { frag: unknown; type: string; data: Uint8Array }[] = [];
  let ready: { start: number; init: Uint8Array | null; data: Uint8Array[] }[] = [];
  let busy = false;
  let failures = 0;
  const ctx = new OfflineAudioContext(1, 1, RATE);

  const work = async () => {
    if (busy) return;
    busy = true;
    while (alive && ready.length && failures < 4) {
      const want = wanted();
      if (want === false) ready = [];
      if (!want) break;
      const job = ready.shift()!;
      const all = job.init ? [job.init, ...job.data] : job.data;
      const file = new Uint8Array(all.reduce((n, d) => n + d.length, 0));
      let at = 0;
      for (const d of all) file.set(d, at), (at += d.length);
      try {
        const sound = mono(await ctx.decodeAudioData(file.buffer));
        if (alive) sync.push(sound, job.start);
        failures = 0;
      } catch {
        // A sound format the browser only plays, or a broken piece.
        failures++;
      }
    }
    busy = false;
  };

  hls.on(Hls.Events.BUFFER_APPENDING, (_e, d) => {
    if (!alive || (d.type !== 'audio' && d.type !== 'audiovideo') || (!ears && (failures >= 4 || wanted() === false))) return;
    const data = d.data.slice();
    if (hasBox(data, 'moov')) init = data;
    else parts.push({ frag: d.frag, type: d.type, data });
    if (parts.length > 60) parts.splice(0, 30);
  });
  hls.on(Hls.Events.FRAG_BUFFERED, (_e, d) => {
    const mine = parts.filter((p) => p.frag === d.frag);
    if (mine.length) {
      parts = parts.filter((p) => p.frag !== d.frag);
      const es = d.frag.elementaryStreams as Record<string, { startPTS: number; endPTS: number } | null>;
      const own = es[mine[0].type];
      const start = own?.startPTS ?? d.frag.start;
      ears?.addPacked(start, own ? own.endPTS - own.startPTS : d.frag.duration, init, mine.map((p) => p.data));
      if (failures >= 4 || wanted() === false) return;
      ready.push({ start, init, data: mine.map((p) => p.data) });
      // Subtitles that take long to load: the latest few minutes are enough.
      if (ready.length > 40) ready.shift();
    }
    void work();
  });
  const again = setInterval(() => ready.length && void work(), 2000);
  return () => {
    alive = false;
    clearInterval(again);
    parts = [];
    ready = [];
  };
}

/** A plain video file: listens along while it plays. What you hear doesn't go through here. */
export function listenToVideo(v: HTMLVideoElement, sync: SubSync, wanted: () => boolean | null): () => void {
  let stop = () => {};
  const begin = () => {
    if (!wanted() || v.paused || v.readyState < 3) return;
    const capture = (v as unknown as { captureStream?: () => MediaStream }).captureStream;
    clearInterval(wait);
    if (!capture) return;
    try {
      const stream = capture.call(v);
      stream.getVideoTracks().forEach((t) => t.stop());
      if (!stream.getAudioTracks().length) return;
      const ctx = new AudioContext({ sampleRate: RATE });
      const from = ctx.createMediaStreamSource(stream);
      const tap = ctx.createScriptProcessor(4096, 2, 1);
      let last: Float32Array | null = null;
      tap.onaudioprocess = (e) => {
        if (v.paused || v.seeking || v.readyState < 3) return void (last = null);
        const now = mono(e.inputBuffer);
        // With the end of the one before, so no step in between goes missing.
        const both = new Float32Array((last ? 256 : 0) + now.length);
        if (last) both.set(last.subarray(last.length - 256));
        both.set(now, last ? 256 : 0);
        sync.push(both, v.currentTime - (both.length / RATE) * v.playbackRate, v.playbackRate);
        last = now;
      };
      from.connect(tap);
      // It only runs while connected; it puts out silence.
      tap.connect(ctx.destination);
      stop = () => {
        tap.onaudioprocess = null;
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
      };
    } catch {
      /* no listening along here: subtitles keep their own times */
    }
  };
  const wait = setInterval(begin, 1000);
  return () => {
    clearInterval(wait);
    stop();
  };
}

/** How far ahead of the picture the silent copy below gets, in seconds. */
const LEAD = 30;
/** And while there are voices to be learnt. */
const FAR = 150;
/** It plays this much faster. Taken up at as many more samples a second, that is the original sound again. Not at three
 * times: "Spoken words" then got 34 % of the words right instead of 75 %. */
const FAST = 2;
/**
 * "Spoken words" for a plain video file: its sound can't be taken out of the file, so a silent copy that nobody sees
 * plays a little ahead, and that one is listened to.
 */
export function listenAhead(v: HTMLVideoElement, ears: Ears, on: () => boolean, far: () => boolean = () => false): () => void {
  let copy: HTMLVideoElement | null = null;
  let ctx: AudioContext | null = null;
  let tap: ScriptProcessorNode | null = null;
  let from: MediaStreamAudioSourceNode | null = null;
  const drop = () => {
    if (tap) tap.onaudioprocess = null;
    from?.disconnect();
    from = tap = null;
    void ctx?.close().catch(() => {});
    ctx = null;
    copy?.removeAttribute('src');
    copy?.load();
    copy = null;
  };
  const begin = () => {
    const c = (copy = document.createElement('video'));
    c.crossOrigin = v.crossOrigin;
    c.preload = 'auto';
    c.volume = 0;
    c.muted = true;
    c.preservesPitch = false;
    c.playbackRate = c.defaultPlaybackRate = FAST;
    c.src = v.currentSrc || v.src;
    c.currentTime = v.currentTime;
    c.onplaying = () => {
      const capture = (c as unknown as { captureStream?: () => MediaStream }).captureStream;
      if (tap || !capture || copy !== c) return;
      try {
        const stream = capture.call(c);
        stream.getVideoTracks().forEach((t) => t.stop());
        if (!stream.getAudioTracks().length) return;
        ctx = new AudioContext({ sampleRate: SPEECH_RATE * FAST });
        from = ctx.createMediaStreamSource(stream);
        tap = ctx.createScriptProcessor(4096, 2, 1);
        tap.onaudioprocess = (e) => {
          if (c.paused || c.seeking || c.readyState < 3) return;
          const now = mono(e.inputBuffer);
          ears.addSound(now, c.currentTime - now.length / SPEECH_RATE);
        };
        from.connect(tap);
        tap.connect(ctx.destination);
      } catch {
        drop();
      }
    };
  };
  let back = 0;
  const step = setInterval(() => {
    if (!on() || !(v.currentSrc || v.src) || v.readyState < 2) {
      if (copy && !on()) drop();
      return;
    }
    // The picture comes first: a second reader of the file waits until there is some in hand.
    if (!copy && !inHand(v)) return;
    if (!copy) begin();
    const c = copy!;
    const lead = c.currentTime - v.currentTime;
    const most = far() ? FAR : LEAD;
    // Somewhere else in the video now, or overtaken by the picture.
    // Or a jump back to where nothing was heard yet, while the copy waits far ahead.
    const deaf = lead > 4 && !v.seeking && Date.now() - back > 10_000 && !ears.has(v.currentTime + 0.3, v.currentTime + 1);
    if (!c.seeking && (lead < -0.5 || lead > FAR + 30 || deaf)) {
      if (deaf) back = Date.now();
      c.currentTime = v.currentTime;
    }
    else if (lead > most) c.pause();
    else if (c.paused && !c.ended && lead < most - 8) void c.play().catch(() => {});
  }, 500);
  return () => {
    clearInterval(step);
    drop();
  };
}

/** Ten seconds loaded ahead, or everything there is. */
function inHand(v: HTMLVideoElement): boolean {
  for (let i = 0; i < v.buffered.length; i++) {
    if (v.buffered.start(i) <= v.currentTime + 0.1 && v.buffered.end(i) >= Math.min(v.currentTime + 10, v.duration - 0.5)) return true;
  }
  return false;
}

/** How long the clock in a video stream runs before it starts over: 33 bits at 90 kHz. */
const WRAP = 2 ** 33 / 90000;

/** The earliest time stamp in the first bytes of an MPEG-TS piece, in seconds. */
export function firstStamp(b: Uint8Array): number | null {
  let first: number | null = null;
  for (let i = 0; i + 188 <= b.length; i += 188) {
    if (b[i] !== 0x47) return first;
    if (!(b[i + 1] & 0x40) || !(b[i + 3] & 0x10)) continue;
    let p = i + 4;
    if (b[i + 3] & 0x20) p += 1 + b[p];
    if (p + 14 > i + 188 || b[p] || b[p + 1] || b[p + 2] !== 1 || b[p + 3] < 0xc0 || b[p + 3] > 0xef || !(b[p + 7] & 0x80)) continue;
    const q = p + 9;
    const t = ((b[q] & 14) * 2 ** 29 + b[q + 1] * 2 ** 22 + (b[q + 2] & 254) * 2 ** 14 + b[q + 3] * 2 ** 7 + (b[q + 4] >> 1)) / 90000;
    if (first === null || t < first) first = t;
  }
  return first;
}

/**
 * Resuming halfway, the player has only the playlist's word for where a piece belongs, and some playlists are seconds
 * off by then (10 s written for every piece, whatever its length). Compares with the clock inside the video's very
 * first piece. `found` gets how many seconds the player's time runs behind the video's own.
 */
export function checkClock(hls: Hls, found: (secs: number) => void): void {
  hls.once(Hls.Events.INIT_PTS_FOUND, (_e, d) => {
    const all = hls.levels[d.frag.level]?.details?.fragments;
    const first = all?.[0];
    // Only MPEG-TS pieces carry such a clock.
    if (!first || first.initSegment || d.frag.type !== 'main' || d.frag.sn === first.sn || d.frag.cc !== first.cc) return;
    const base = d.initPTS / d.timescale;
    const off = new AbortController();
    // Once what's being waited for is in.
    hls.once(Hls.Events.FRAG_BUFFERED, () => {
      const limit = setTimeout(() => off.abort(), 15_000);
      void (async () => {
        const r = await fetch(first.url, { headers: { Range: 'bytes=0-131599' }, signal: off.signal });
        if (!r.ok || !r.body) return;
        const rd = r.body.getReader();
        let buf = new Uint8Array(0);
        while (buf.length < 131_600) {
          const { done, value } = await rd.read();
          if (done) break;
          const more = new Uint8Array(buf.length + value.length);
          more.set(buf);
          more.set(value, buf.length);
          buf = more;
        }
        const stamp = firstStamp(buf);
        // These clocks start over every 26.5 hours, and hls.js gives a time before zero as one just short of that.
        const by = stamp === null ? 0 : base - stamp - Math.round((base - stamp) / WRAP) * WRAP;
        if (Math.abs(by) > 0.25 && Math.abs(by) < 120) found(by);
      })()
        .catch(() => {})
        .finally(() => (clearTimeout(limit), off.abort()));
    });
    hls.once(Hls.Events.DESTROYING, () => off.abort());
  });
}
