/* The seek bar's wave: three soft strands of light that leave the playhead and travel slowly back over the part you have
   heard. The song decides how high they swing: over the whole bar where it was loud and where it was quiet, and close to
   the playhead what it is doing now. There each strand has a part of the music of its own: the bass, the voices and
   what lies in the middle, and the treble. A beat lifts a strand as a whole, so the wave stays round. */
import { calm, levelsAt, type Levels, type Levels4 } from "./levels"
import { clamp, lerp, smooth } from "./math"

/** the drawing is taller than the bar, so that a wide swing is not cut off; M is its middle */
export const HEIGHT = 84
const M = HEIGHT / 2
/** how fast the wave travels back from the playhead, in px/s */
export const SPEED = 34
/** px between two values along the bar */
const STEP = 6
/** what was heard lately: so many values, so many a second */
const RN = 256
const PER_SECOND = 20

/** the strands, for the bass, the middle and the treble: wavelength in px, share of the height, how fast it travels,
 *  where it starts */
const STRANDS = [
  [138, 1, 0.8, 0],
  [104, 0.86, 1, 2.1],
  [74, 0.62, 1.35, 4.4],
] as const

/** What one strand has heard. */
class Ear {
  /** what was heard lately, so many values a second */
  private ring = new Float32Array(RN).fill(0.4)
  private head = 0
  private near = 0.4
  private nearer = 0.4
  /** how loud it has been for the last seconds: a beat is what stands out from that */
  private usual = 0.4
  /** 0..1: the beat, as it is dying away */
  beat = 0

  hear(level: number, dt: number): void {
    const k = 1 - Math.exp(-dt / 0.13)
    this.near += (level - this.near) * k
    this.nearer += (this.near - this.nearer) * k
    this.usual += (level - this.usual) * (1 - Math.exp(-dt / 1.6))
    const out = clamp((1.7 * (level - this.usual)) / (this.usual + 0.15))
    this.beat += (out - this.beat) * (1 - Math.exp(-dt / (out > this.beat ? 0.045 : 0.26)))
  }

  keep(): void {
    this.head = (this.head + 1) % RN
    this.ring[this.head] = this.nearer
  }

  /** what was heard d values ago */
  past(d: number): number {
    const i = d | 0
    const a = this.ring[(this.head - i + RN * 2) % RN]
    return a + (this.ring[(this.head - i - 1 + RN * 2) % RN] - a) * (d - i)
  }
}

export interface WaveOptions {
  width: number
  /** 0..1 of the song */
  progress: number
  /** 0 flat, 1 fully alive */
  flow: number
  /** 0..1 while held or pointed at */
  grab: number
  /** where the pointer is, in px, and how much it counts */
  pointer: [x: number, strength: number]
  /** what is still to come is a groove in the glass, not a line on it */
  groove?: boolean
  inks: (string | CanvasGradient)[]
}

/** How loud the song is along a bar of n values, without anything narrower than a wave, and how loud it is as a whole. */
export function shapeOf(levels: Levels | null, duration: number, width: number): Float32Array {
  const n = Math.ceil(width / STEP) + 2
  const c = calm(levels, duration)
  let whole = 0.5
  if (levels && levels.frames > 0) {
    const o: Levels4 = [0, 0, 0, 0]
    whole = 0
    for (let i = 0; i < 200; i++) whole += levelsAt(levels, ((i + 0.5) / 200) * duration, o)[3] / 200
  }
  const strength = lerp(0.45, 1, smooth(0.08, 0.5, whole))
  let a: Float32Array = Float32Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i / n) * c.length)
    const to = Math.max(from + 1, Math.floor(((i + 1) / n) * c.length))
    let sum = 0
    for (let k = from; k < to; k++) sum += c[k]
    return levels ? (sum / (to - from)) * strength : 0.4
  })
  const reach = Math.round(18 / STEP)
  for (let pass = 0; pass < 3; pass++) {
    a = a.map((_, i) => {
      let sum = 0
      for (let k = -reach; k <= reach; k++) sum += a[clamp(i + k, 0, n - 1)]
      return sum / (2 * reach + 1)
    })
  }
  return a
}

export class Wave {
  private shape: Float32Array = new Float32Array(2)
  /** what the shape goes over into, while more of the song comes */
  private goal: Float32Array = this.shape
  private ears = STRANDS.map(() => new Ear())
  private part = 0
  private heardAt = 0
  /** px travelled */
  private gone = 0

  /** Changes whenever the wave has moved on. */
  get phase(): number {
    return this.gone
  }

  /** The song or the width changed; `grown`: there is more of the same song. */
  fit(levels: Levels | null, duration: number, width: number, grown = false): void {
    this.goal = shapeOf(levels, duration, width)
    if (!grown || this.goal.length !== this.shape.length) this.shape = this.goal
  }

  private grow(dt: number): void {
    const { goal } = this
    if (this.shape === goal) return
    const k = 1 - Math.exp(-dt / 0.6)
    const next = this.shape.map((v, i) => v + (goal[i] - v) * k)
    this.shape = next.every((v, i) => Math.abs(goal[i] - v) < 0.002) ? goal : next
  }

  /** Listen. `now` is in ms, `on` while the song plays or the bar is held, `slow` halves the motion. */
  hear(now: number, levels: Levels4, on: boolean, slow: boolean): void {
    const dt = clamp((now - this.heardAt) / 1000, 0, 0.1)
    this.heardAt = now
    this.grow(dt)
    if (!on) return
    this.gone += dt * SPEED * (slow ? 0.5 : 1)
    this.ears.forEach((ear, i) => ear.hear(levels[i], dt))
    for (this.part += dt * PER_SECOND; this.part >= 1; this.part--) for (const ear of this.ears) ear.keep()
  }

  /** How far strand k swings at x, with the playhead at x1. It comes to rest at both ends. */
  swing(x: number, x1: number, k = 0): number {
    const at = clamp(x / STEP, 0, this.shape.length - 1.001)
    const i = at | 0
    const whole = lerp(this.shape[i], this.shape[i + 1], at - i)
    const s = x1 - x
    const ear = this.ears[k]
    // what is heard now travels back with the wave
    const now = clamp(ear.past(Math.min(RN - 3, this.part + (s / SPEED) * PER_SECOND))) * Math.exp(-s / 340)
    return (2.6 + 8 * whole + 7 * now + 9 * ear.beat * Math.exp(-s / 190)) * smooth(0, 52, s) * smooth(-6, 70, x)
  }

  /** The height of strand k at x, against the line. */
  private strand(k: number, x: number, x1: number, alive: number): number {
    const [length, share, speed, start] = STRANDS[k]
    const swing = this.swing(x, x1, k) * alive
    const turn = ((x - x1 + this.gone * speed) / length) * Math.PI * 2 + start
    return swing * share * (Math.sin(turn) * 0.88 + Math.sin(turn * 0.41 + start) * 0.22)
  }

  draw(ctx: CanvasRenderingContext2D, { width: w, progress, flow, grab, pointer: [px, near], groove, inks }: WaveOptions): void {
    const x1 = clamp(progress) * w
    ctx.clearRect(0, 0, w, HEIGHT)
    ctx.lineCap = ctx.lineJoin = "round"
    // what is still to come
    const rest = Math.min(x1, w - 2)
    const line = (wide: number, ink: string, at = M) => {
      ctx.lineWidth = wide + grab
      ctx.strokeStyle = ink
      ctx.beginPath()
      ctx.moveTo(rest, at)
      ctx.lineTo(w - 4, at)
      ctx.stroke()
    }
    if (groove) {
      // light falls in from above: the far wall is lit, the near one dark
      line(7, "rgb(255 255 255/.2)", M + 0.7)
      line(7, "rgb(0 0 0/.34)", M - 0.3)
      line(5.4, "rgb(255 255 255/.13)", M + 0.3)
    } else line(3, "rgb(255 255 255/.22)")
    if (near > 0.01) this.gather(ctx, px, near)

    const n = Math.max(2, Math.ceil(x1 / STEP))
    const X = (i: number) => (i / n) * x1
    const alive = flow > 0.01
    const lines: number[][] = []
    if (alive) {
      const much = flow * (1 + 0.3 * grab)
      for (let k = 0; k < 3; k++) lines.push(Array.from({ length: n + 1 }, (_, i) => M - this.strand(k, X(i), x1, much)))
    }
    const trace = (Y: number[]) => {
      ctx.moveTo(2, Y[0])
      for (let i = 1; i < n; i++) ctx.quadraticCurveTo(X(i), Y[i], X(i + 0.5), (Y[i] + Y[i + 1]) / 2)
      ctx.lineTo(x1, Y[n])
    }
    if (alive) {
      const [A, B, C] = lines
      for (const [other, ink, alpha] of [[B, inks[1], 0.34], [C, inks[2], 0.28]] as const) {
        ctx.globalAlpha = alpha * clamp(flow)
        ctx.fillStyle = ink
        ctx.beginPath()
        trace(A)
        for (let i = n; i >= 0; i--) ctx.lineTo(X(i), other[i])
        ctx.fill()
      }
      ctx.lineWidth = 1.7
      for (const [Y, ink, alpha] of [[B, inks[1], 0.8], [C, inks[2], 0.62]] as const) {
        ctx.globalAlpha = alpha * clamp(flow)
        ctx.strokeStyle = ink
        ctx.beginPath()
        trace(Y)
        ctx.stroke()
      }
      ctx.globalAlpha = 1
    }
    ctx.lineWidth = lerp(3.6, 3, clamp(flow)) + grab
    ctx.strokeStyle = inks[0]
    ctx.beginPath()
    if (alive) trace(lines[0])
    else {
      ctx.moveTo(2, M)
      ctx.lineTo(Math.max(2, x1), M)
    }
    ctx.stroke()
  }

  /** Light gathers under the pointer. */
  private gather(ctx: CanvasRenderingContext2D, x: number, near: number): void {
    const g = ctx.createRadialGradient(x, M, 0, x, M, 46)
    g.addColorStop(0, `rgb(255 255 255/${0.34 * near})`)
    g.addColorStop(0.35, `rgb(255 255 255/${0.1 * near})`)
    g.addColorStop(1, "rgb(255 255 255/0)")
    ctx.save()
    ctx.translate(0, M * 0.72)
    ctx.scale(1, 0.28)
    ctx.fillStyle = g
    ctx.fillRect(x - 46, M - 46, 92, 92)
    ctx.restore()
  }
}
