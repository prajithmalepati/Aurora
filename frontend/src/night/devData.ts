/* Made-up covers and sound for the dev page. */
import type { Levels } from "./levels"
import type { SceneCover, SceneSong } from "./scene"

let seed = 11
const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647

const WORDS = ["Tide", "Ember", "Glass", "North", "Violet", "Harbour", "Static", "Cedar", "Signal", "Meadow"]

function gradient(hue: number, size: number, i: number): string {
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = size
  const g = canvas.getContext("2d")!
  const fill = g.createLinearGradient(0, 0, size, size * (0.4 + (i % 4) * 0.2))
  const grey = i % 13 === 7
  fill.addColorStop(0, `oklch(.68 ${grey ? 0 : 0.17} ${hue})`)
  fill.addColorStop(1, `oklch(.3 ${grey ? 0 : 0.11} ${hue + 70})`)
  g.fillStyle = fill
  g.fillRect(0, 0, size, size)
  g.fillStyle = `oklch(.85 ${grey ? 0 : 0.12} ${hue + 180} / .85)`
  g.beginPath()
  g.arc(size * (0.3 + (i % 3) * 0.2), size * 0.42, size * 0.18, 0, Math.PI * 2)
  g.fill()
  g.fillStyle = "rgb(255 255 255 / .9)"
  g.font = `700 ${size * 0.11}px "Inter Variable", sans-serif`
  g.fillText(WORDS[i % WORDS.length].toUpperCase(), size * 0.08, size * 0.86)
  return canvas.toDataURL("image/png")
}

export interface DevSong extends SceneSong {
  title: string
  artist: string
}

export function makeLibrary(count = 40): { covers: SceneCover[]; songs: DevSong[] } {
  const covers = Array.from({ length: count }, (_, i) => {
    const hue = (i * 360) / count
    const lettered = i % 17 === 16
    return {
      id: `cover-${i}`,
      thumbUrl: lettered ? null : gradient(hue, 160, i),
      heroUrl: lettered ? null : gradient(hue, 480, i),
      letter: WORDS[i % WORDS.length][0],
      hue,
    }
  })
  const songs = covers.map((cover, i) => ({
    id: i + 1,
    coverId: cover.id,
    duration: 150 + ((i * 37) % 120),
    title: `${WORDS[i % 10]} ${WORDS[(i * 3 + 4) % 10]}`,
    artist: `The ${WORDS[(i * 7 + 2) % 10]} Club`,
  }))
  return { covers, songs }
}

/** A song with a kick twice a second, a moving middle, hats, and a quiet passage every half minute. */
export function makeLevels(duration: number): Levels {
  const frames = Math.ceil(duration * 25)
  const data = new Uint8Array(frames * 3)
  for (let i = 0; i < frames; i++) {
    const t = i / 25
    const loud = t % 32 > 24 ? 0.25 : 1
    const kick = Math.exp(-(t % 0.5) * 11)
    const hat = Math.exp(-((t + 0.25) % 0.5) * 18)
    data.set(
      [
        255 * loud * Math.min(1, 0.12 + 0.85 * kick),
        255 * loud * (0.35 + 0.3 * Math.abs(Math.sin(t * 2.3)) + 0.25 * random()),
        255 * loud * Math.min(1, 0.1 + 0.6 * hat + 0.2 * random()),
      ],
      i * 3,
    )
  }
  return { hz: 25, frames, data }
}

/** A playhead that moves with the wall clock while playing. */
export class DevClock {
  private position = 48
  private at = performance.now()
  private playing = true

  get = (): number => this.position + (this.playing ? (performance.now() - this.at) / 1000 : 0)

  set(position: number, playing = this.playing): void {
    this.position = position
    this.playing = playing
    this.at = performance.now()
  }
}
