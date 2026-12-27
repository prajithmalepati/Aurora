/* What a song is doing over time: bass, middle and treble, precomputed by the server (GET /songs/{id}/levels).
 * No live analyser: createMediaElementSource takes the sound away from the <audio> element for good, and cost
 * silence on first play and skip. */
import { BASE_URL, getAuroraToken } from "@/lib/api"
import { clamp, lerp } from "./math"

export interface Levels {
  /** frames per second */
  hz: number
  frames: number
  /** frames * 3 bytes: [bass, mid, treble] per frame */
  data: Uint8Array
}

/** [bass, mid, treble, loudness], each 0..1. */
export type Levels4 = [number, number, number, number]

export function decodeLevels(hz: number, frames: number, base64: string): Levels {
  const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
  return { hz, frames: Math.min(frames, Math.floor(data.length / 3)), data }
}

const CACHE_CAP = 12
const cache = new Map<number, Promise<Levels | null>>()

async function fetchLevels(songId: number): Promise<Levels | null> {
  const token = getAuroraToken()
  const res = await fetch(`${BASE_URL()}/songs/${songId}/levels`, {
    headers: token ? { "X-Aurora-Token": token } : {},
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`levels: ${res.status}`)
  const { data } = (await res.json()) as { data: { hz: number; frames: number; levels: string } }
  return decodeLevels(data.hz, data.frames, data.levels)
}

/** The levels of a song, or null when there are none. Keeps the last 12 songs asked for. */
export function loadLevels(songId: number): Promise<Levels | null> {
  // not in the library, so there is nothing to have measured
  if (songId < 0) return Promise.resolve(null)
  let entry = cache.get(songId)
  if (entry) {
    cache.delete(songId)
  } else {
    const request: Promise<Levels | null> = fetchLevels(songId).catch(() => {
      // not a 404: draw the gentle motion for now and ask again next time
      if (cache.get(songId) === request) cache.delete(songId)
      return null
    })
    entry = request
  }
  cache.set(songId, entry)
  if (cache.size > CACHE_CAP) cache.delete(cache.keys().next().value as number)
  return entry
}

const loudness = (bass: number, mid: number, treble: number) => Math.min(1, bass * 0.45 + mid * 0.55 + treble * 0.1)

/** The levels at a moment, written into `out`. With no data: a slow, gentle motion that depends only on the time. */
export function levelsAt(levels: Levels | null, seconds: number, out: Levels4 = [0, 0, 0, 0]): Levels4 {
  if (!levels || levels.frames < 1) {
    out[0] = 0.35 + 0.1 * Math.sin(seconds * 0.9)
    out[1] = 0.35 + 0.09 * Math.sin(seconds * 0.63 + 2)
    out[2] = 0.25 + 0.06 * Math.sin(seconds * 1.3 + 4)
  } else {
    const { data, frames, hz } = levels
    const x = clamp(seconds * hz, 0, Math.max(0, frames - 1.001))
    const i = x | 0
    const f = x - i
    const j = Math.min(i + 1, frames - 1)
    for (let k = 0; k < 3; k++) out[k] = (data[i * 3 + k] * (1 - f) + data[j * 3 + k] * f) / 255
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
