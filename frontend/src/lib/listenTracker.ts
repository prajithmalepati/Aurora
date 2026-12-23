/**
 * Listen threshold: decides when a playback counts as a "play".
 *
 * A play = track length >= 30 s AND listened time >= min(50% of the track, 4 min).
 * Unknown duration counts at 4 minutes listened. Pure, no timers: the caller
 * feeds playback ticks (media position + wall clock) and posts once when
 * `onTick` returns true.
 */

const MIN_TRACK_SEC = 30;
const MAX_THRESHOLD_MS = 240_000;

export interface ListenTracker {
  onPlay(nowMs: number): void;
  onTick(positionSec: number, nowMs: number): boolean;
  onSeek(): void;
  reset(): void;
  readonly listenedMs: number;
  readonly crossed: boolean;
  readonly thresholdMs: number | null;
}

const known = (n: number | null | undefined): n is number =>
  n != null && Number.isFinite(n) && n > 0;

/** `durationSec` is the span being played (a trimmed playlist entry's span,
 *  else the track); `trackSec` is the whole track, which the 30 s minimum
 *  applies to (defaults to `durationSec`). */
function computeThreshold(
  durationSec: number | null | undefined,
  trackSec: number | null | undefined,
): number | null {
  const track = trackSec === undefined ? durationSec : trackSec;
  if (!known(track) || !known(durationSec)) return MAX_THRESHOLD_MS;
  if (track < MIN_TRACK_SEC) return null;
  return Math.min(durationSec * 500, MAX_THRESHOLD_MS);
}

export function createListenTracker({
  durationSec,
  trackSec,
}: {
  durationSec: number | null | undefined;
  trackSec?: number | null;
}): ListenTracker {
  const thresholdMs = computeThreshold(durationSec, trackSec);
  let listenedMs = 0;
  let crossed = false;
  let baseline: { pos: number; wall: number } | null = null;

  return {
    onPlay() {
      baseline = null;
    },
    onSeek() {
      baseline = null;
    },
    reset() {
      listenedMs = 0;
      crossed = false;
      baseline = null;
    },
    onTick(positionSec, nowMs) {
      const prev = baseline;
      baseline = { pos: positionSec, wall: nowMs };
      if (!prev) return false;
      const posDelta = (positionSec - prev.pos) * 1000;
      const wallDelta = nowMs - prev.wall;
      if (posDelta > 0 && wallDelta > 0) listenedMs += Math.min(posDelta, wallDelta);
      if (!crossed && thresholdMs !== null && listenedMs >= thresholdMs) {
        crossed = true;
        return true;
      }
      return false;
    },
    get listenedMs() {
      return listenedMs;
    },
    get crossed() {
      return crossed;
    },
    thresholdMs,
  };
}
