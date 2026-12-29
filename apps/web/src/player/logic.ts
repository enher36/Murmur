import type { Cue } from "@murmur/shared";

const transitions = {
  idle: ["loading"],
  loading: ["playing", "paused", "buffering", "seeking", "error", "ended"],
  playing: ["paused", "buffering", "seeking", "ended", "error"],
  buffering: ["playing", "paused", "seeking", "ended", "error"],
  seeking: ["playing", "paused", "buffering", "ended", "error"],
  paused: ["playing", "seeking", "buffering", "ended", "error"],
  ended: ["playing", "seeking", "paused", "error"],
  error: ["loading"],
};
export type State = keyof typeof transitions;
export function transition(state: State, next: State, sequence: number, current: number): State {
  if (sequence !== current) return state;
  return next === "loading" || next === "idle" || transitions[state].includes(next) ? next : state;
}
export type Loop = { a: number; b?: number };
export function loopAt(loop: Loop | null, t: number, manual = false) {
  if (!loop || loop.b === undefined) return { loop, t };
  if (manual && (t < loop.a || t >= loop.b)) return { loop: null, t };
  return { loop, t: !manual && t >= loop.b - 0.04 ? loop.a : t };
}
export function sleepGain(deadline: number | null, now: number, seconds: number) {
  if (deadline === null) return 1;
  if (now >= deadline) return 0;
  return seconds <= 0 ? 1 : Math.min(1, (deadline - now) / (seconds * 1000));
}
export function cueIndex(cues: Cue[], ms: number, offset: number) {
  const t = ms - offset;
  let lo = 0,
    hi = cues.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startMs <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo && t < cues[lo - 1].endMs ? lo - 1 : -1;
}
