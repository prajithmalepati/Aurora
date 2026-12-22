/* How keys and the wheel move the playhead. */
import { clamp } from "./math"

const KEY_STEPS: Record<string, number> = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }

/** Where a key press goes to, or null when the range input should deal with the key itself. */
export function keySeek(key: string, position: number, duration: number): number | null {
  const step = KEY_STEPS[key]
  return step === undefined ? null : clamp(position + step, 0, duration)
}

/** Where a turn of the wheel goes to: 5 s, or 30 s with Ctrl. */
export function wheelSeek(deltaY: number, fast: boolean, position: number, duration: number): number | null {
  if (!deltaY || duration <= 0) return null
  return clamp(position + Math.sign(deltaY) * (fast ? 30 : 5), 0, duration)
}
