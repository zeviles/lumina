// How a party guest gets back in step with the host without causing new buffering. A jump to a spot that isn't loaded
// throws away what is, so the video loads again, falls behind again, and so on. So: jump only where the video is
// already loaded, catch up by playing slightly faster while there's enough loaded, and let a slow connection lag a
// little rather than stop all the time.

export interface SyncState {
  /** Seconds the host is ahead of this device (negative: this one is ahead). */
  drift: number;
  /** Seconds of video loaded after the current spot. */
  ahead: number;
  /** The host's spot is already loaded here. */
  loaded: boolean;
  /** Out of video right now. */
  stuck: boolean;
  /** The host went somewhere else (skipped, rewound): follow at once. */
  moved: boolean;
  /** Milliseconds since the last jump. */
  sinceJump: number;
  /** Jumps to unloaded spots in the last few minutes. */
  jumps: number;
}
export type SyncMove = { do: 'nothing' } | { do: 'normal' } | { do: 'rate'; by: number } | { do: 'jump'; loaded: boolean };

/** Closer than this counts as together. */
const TOGETHER_S = 0.3;
/** Further off than this isn't closed by playing faster alone, if a jump costs nothing. */
const JUMP_S = 3;
/** Behind this much, a jump that has to load is worth it. */
const FAR_S = 40;
/** Playing faster uses up what's loaded: only with this much in hand. */
const SPARE_S = 6;

export function nextMove(s: SyncState): SyncMove {
  const off = Math.abs(s.drift);
  if (s.moved && off > 1.5) return { do: 'jump', loaded: s.loaded };
  if (off <= TOGETHER_S) return { do: 'normal' };
  if (off > JUMP_S && s.loaded && s.sinceJump > 2500) return { do: 'jump', loaded: true };
  // Each jump that has to load makes the next one wait longer: 15 s, 30 s, 1 min, 2 min.
  const patience = Math.min(120_000, 15_000 * 2 ** s.jumps);
  if (off > FAR_S && s.sinceJump > patience) return { do: 'jump', loaded: false };
  if (s.stuck) return { do: 'nothing' };
  if (s.drift < 0) return { do: 'rate', by: off < 1.5 ? -0.03 : -0.06 };
  if (s.ahead < SPARE_S) return { do: 'normal' };
  return { do: 'rate', by: off < 1.5 ? 0.03 : off < 6 ? 0.06 : 0.1 };
}

/** Where the host is compared with what was expected from its last message: did it skip or rewind? */
export function hostMoved(last: { pos: number; at: number; paused: boolean; rate: number } | null, pos: number, at: number): boolean {
  if (!last) return true;
  const expected = last.paused ? last.pos : last.pos + (Math.max(0, at - last.at) / 1000) * last.rate;
  // Less than expected but not behind the last message is a host that was loading, not one that rewound.
  return pos > expected + 2.5 || pos < last.pos - 1.5;
}
