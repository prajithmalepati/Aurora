import type { LyricLine } from "@/types/lyrics"

/**
 * Index of the line being sung at `positionSec`: the last line whose time is
 * at or before the position. -1 before the first line or when there are none.
 * Lines must be sorted by `t_ms` (the server guarantees this).
 */
export function activeLineIndex(lines: readonly LyricLine[], positionSec: number): number {
  const ms = positionSec * 1000
  let lo = 0
  let hi = lines.length - 1
  let ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].t_ms <= ms) {
      ans = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return ans
}

/** A wait before the first words from this long on gets a line of its own. */
export const LONG_WAIT_MS = 8000

export const hasWords = (line: string) => !/^[\s\u2669-\u266c]*$/.test(line)

export function withWaits(lines: LyricLine[]): LyricLine[] {
  const first = lines[0]
  return first && hasWords(first.line) && first.t_ms >= LONG_WAIT_MS ? [{ t_ms: 0, line: "" }, ...lines] : lines
}
