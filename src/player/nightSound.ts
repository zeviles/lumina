// "Night sound": loud parts come down, voices stay as they are. The effect (`chain`) and the way round the volume are
// from Koma (github.com/Braedennn/Koma-Stream, public/js/night-audio.js), MIT License, Copyright (c) 2026 TotallyNoire;
// the licence text is in public/licenses/koma.txt.

/** One for the app: a browser allows only a few. */
let context: AudioContext | null = null;

/** The effect itself. */
export function chain(ctx: BaseAudioContext): { input: AudioNode; output: AudioNode } {
  const level = ctx.createDynamicsCompressor();
  const threshold = -18; // above normal speech
  const ratio = 8;
  level.threshold.value = threshold;
  level.ratio.value = ratio;
  level.knee.value = 0;
  level.attack.value = 0.005;
  level.release.value = 0.25;
  // Web Audio's compressor always raises its output by 60 % of the most it can cut: voices would jump up. Taken out again.
  const trim = ctx.createGain();
  trim.gain.value = 10 ** ((0.6 * threshold * (1 - 1 / ratio)) / 20);
  level.connect(trim);
  return { input: level, output: trim };
}

export interface NightSound {
  set(on: boolean): void;
  close(): void;
}

/** For one video element. Its sound only goes through here once it was switched on, and from then on for good. */
export function nightSound(video: HTMLVideoElement): NightSound {
  let on = false;
  let closed = false;
  let source: MediaElementAudioSourceNode | null = null;
  let before: GainNode;
  let after: GainNode;
  // The volume is already in the sound that arrives: undone before the effect and redone after it, or turning the
  // volume down would hardly work.
  const volume = () => {
    if (!source) return;
    const v = video.volume || 1;
    before.gain.value = 1 / v;
    after.gain.value = v;
  };
  const apply = async () => {
    if (!source) {
      if (!on || video.paused) return;
      context ??= new AudioContext();
      // The video keeps its own sound until the context really runs, instead of going silent.
      await context.resume();
      if (source || !on || closed || !video.isConnected) return;
      source = context.createMediaElementSource(video);
      before = context.createGain();
      after = context.createGain();
      const { input, output } = chain(context);
      before.connect(input);
      output.connect(after).connect(context.destination);
      volume();
    }
    source.disconnect();
    source.connect(on ? before : context!.destination);
    if (!video.paused) await context!.resume();
  };
  const go = () => void apply().catch(() => {});
  // A running context keeps the sound device, and so the computer, awake.
  const rest = () => void (source && context?.suspend().catch(() => {}));
  video.addEventListener('play', go);
  video.addEventListener('pause', rest);
  video.addEventListener('volumechange', volume);
  return {
    set(v) {
      on = v;
      go();
    },
    close() {
      closed = true;
      video.removeEventListener('play', go);
      video.removeEventListener('pause', rest);
      video.removeEventListener('volumechange', volume);
      source?.disconnect();
      rest();
    },
  };
}
