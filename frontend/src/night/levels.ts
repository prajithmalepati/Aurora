/* What a song is doing over time: bass, middle and treble, precomputed by the server (GET /songs/{id}/levels).
 * No live analyser: createMediaElementSource takes the sound away from the <audio> element for good, and cost
 * silence on first play and skip. */
import { clamp, lerp } from "./math"

export interface Levels {
  /** frames per second */
  hz: number
  frames: number
  /** frames * 3 bytes: [bass, mid, treble] per frame */
  data: Uint8Array
  /** the song is still being fetched, and has more than this */
  coming?: boolean
}

/** [bass, mid, treble, loudness], each 0..1. */
export type Levels4 = [number, number, number, number]

export function decodeLevels(hz: number, frames: number, base64: string, coming = false): Levels {
  const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  return { hz, frames: Math.min(frames, Math.floor(data.length / 3)), data, coming }
}

const loudness = (bass: number, mid: number, treble: number) => Math.min(1, bass * 0.45 + mid * 0.55 + treble * 0.1)

/** a slow, gentle motion that depends only on the time */
const gentle = [
  (s: number) => 0.35 + 0.1 * Math.sin(s * 0.9),
  (s: number) => 0.35 + 0.09 * Math.sin(s * 0.63 + 2),
  (s: number) => 0.25 + 0.06 * Math.sin(s * 1.3 + 4),
]

/** The levels at a moment, written into `out`. With no data the gentle motion, and where a song has not come yet: it
 *  goes over into that within its last second. */
export function levelsAt(levels: Levels | null, seconds: number, out: Levels4 = [0, 0, 0, 0]): Levels4 {
  const known = levels && levels.frames > 0 ? (levels.coming ? clamp(levels.frames / levels.hz - seconds) : 1) : 0
  if (known < 1) for (let k = 0; k < 3; k++) out[k] = gentle[k](seconds)
  if (levels && known > 0) {
    const { data, frames, hz } = levels
    const x = clamp(seconds * hz, 0, Math.max(0, frames - 1.001))
    const i = x | 0
    const f = x - i
    const j = Math.min(i + 1, frames - 1)
    for (let k = 0; k < 3; k++) {
      const v = (data[i * 3 + k] * (1 - f) + data[j * 3 + k] * f) / 255
      out[k] = known < 1 ? lerp(out[k], v, known) : v
    }
  }
  out[3] = loudness(out[0], out[1], out[2])
  return out
}

/** The song's loudness with everything fast taken out, four values a second: this is what the aurora follows. */
export function calm(levels: Levels | null, duration: number): Float32Array {
  const n = Math.ceil(Math.max(0, duration) * 4) + 2
  const o: Levels4 = [0, 0, 0, 0]
  let a = Float32Array.from({ length: n }, (_, i) => levelsAt(levels, i / 4, o)[3])
  for (let pass = 0; pass < 3; pass++) {
    const b = new Float32Array(n)
    let sum = 0
    let count = 0
    for (let i = -4; i < n; i++) {
      if (i + 4 < n) {
        sum += a[i + 4]
        count++
      }
      if (i - 5 >= 0) {
        sum -= a[i - 5]
        count--
      }
      if (i >= 0) b[i] = sum / count
    }
    a = b
  }
  const sorted = Float32Array.from(a).sort()
  const lo = sorted[Math.floor(n * 0.05)]
  const hi = sorted[Math.floor(n * 0.97)]
  return a.map((v) => clamp((v - lo) / (hi - lo || 1)))
}

/** `calm` at a moment. */
export function calmAt(c: Float32Array, seconds: number): number {
  const x = clamp(seconds * 4, 0, c.length - 1.001)
  const i = x | 0
  return lerp(c[i], c[i + 1], x - i)
}
