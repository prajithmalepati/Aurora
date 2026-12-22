/* The seek bar is a string and the song plucks it. Bass, middle and treble are written down sixty times a second at the
   playhead and travel back along the part you have heard, so a drum hit is a bump you can follow and a quiet passage
   goes still. Dragging plucks it with whatever is under your finger. The part still to come is a plain line. */
import { clamp, lerp, smooth } from "./math"
import type { Levels4 } from "./levels"

const RN = 1024
/** how fast a bump travels back from the playhead, in px/s */
export const SPEED = 120
/** the box is 48 px high; M is its middle */
export const HEIGHT = 48
const M = HEIGHT / 2
const BEAT = [2.1, 3.7, 6.3]

export interface StringShape {
  /** segments; point i is at x = x1 - i * x1 / n */
  n: number
  A: number[]
  B: number[]
  C: number[]
}

export interface DrawOptions {
  width: number
  /** 0..1 of the song */
  progress: number
  /** 0 flat, 1 fully alive */
  flow: number
  /** 0..1 while held */
  grab: number
  inks: (string | CanvasGradient)[]
}

export class PluckedString {
  private ring = [0, 1, 2].map(() => new Float32Array(RN))
  private head = 0
  private part = 0
  private heardAt = 0
  private slow = [0, 0, 0]
  private fast = [0, 0, 0]
  private turn = [0, 2, 4]

  /** Changes whenever the string has moved on. */
  get phase(): number {
    return this.head + this.part
  }

  /** Listen. `now` is in ms, `on` while the song plays or the bar is dragged, `calm` halves the motion. */
  hear(now: number, levels: Levels4, on: boolean, calm: boolean): void {
    this.part += Math.min(0.1, Math.max(0, now - this.heardAt) / 1000) * 60
    this.heardAt = now
    const k0 = calm ? 0.5 : 1
    const { slow, fast, turn } = this
    for (; this.part >= 1; this.part--) {
      this.head = (this.head + 1) % RN
      for (let k = 0; k < 3; k++) {
        const v = on ? levels[k] : 0
        slow[k] += (v - slow[k]) * 0.018
        fast[k] += (v - fast[k]) * (v > fast[k] ? 0.55 : 0.13)
        turn[k] += (BEAT[k] * k0 * Math.PI) / 30
        this.ring[k][this.head] =
          k0 * (slow[k] * 0.2 + Math.max(0, fast[k] - slow[k] * 0.8) * 1.5) * Math.sin(turn[k])
      }
    }
  }

  /** Band k as it is s px behind the playhead. */
  past(k: number, s: number): number {
    const d = this.part + (s * 60) / SPEED
    const i = d | 0
    const r = this.ring[k]
    const a = r[(this.head - i + RN * 2) % RN]
    return a + (r[(this.head - i - 1 + RN * 2) % RN] - a) * (d - i)
  }

  /** The heights of the three strands between the playhead at x1 and the start of the bar. */
  offsets(x1: number, flow: number): StringShape {
    const n = Math.max(2, Math.ceil(x1 / 4))
    const A: number[] = []
    const B: number[] = []
    const C: number[] = []
    if (flow < 0.01) return { n, A, B, C }
    const lim = (v: number) => (20 * v) / (1 + Math.abs(v))
    for (let i = 0; i <= n; i++) {
      const x = x1 - (i * x1) / n
      const s = x1 - x
      const t = flow * smooth(0, 18, s) * smooth(0, 26, x) * (0.34 + 0.66 * Math.exp(-s / 230))
      const a = this.past(0, s)
      const b = this.past(1, s)
      const c = this.past(2, s)
      A.push(M + t * lim(a * 2.1 + b * 0.9 + c * 0.4))
      B.push(M + t * lim(b * 1.6 - a * 1.3))
      C.push(M + t * lim(c * 1.5 - b * 1 + a * 0.5))
    }
    return { n, A, B, C }
  }

  draw(ctx: CanvasRenderingContext2D, { width: w, progress, flow: f, grab: g, inks }: DrawOptions): void {
    const x1 = clamp(progress) * w
    const { n, A, B, C } = this.offsets(x1, f)
    const X = (i: number) => x1 - (i * x1) / n
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    ctx.clearRect(0, 0, w, HEIGHT)
    ctx.lineWidth = 3.5 + 1.5 * g
    ctx.strokeStyle = "rgb(255 255 255/.24)"
    ctx.beginPath()
    ctx.moveTo(Math.min(x1, w - 3), M)
    ctx.lineTo(w - 3, M)
    ctx.stroke()

    const trace = (Y: number[] | null) => {
      ctx.moveTo(x1, Y ? Y[0] : M)
      if (!Y) {
        ctx.lineTo(3, M)
        return
      }
      for (let i = 1; i < n; i++) ctx.quadraticCurveTo(X(i), Y[i], X(i + 0.5), (Y[i] + Y[i + 1]) / 2)
      ctx.lineTo(3, M)
    }
    /** the area between strand A and another one */
    const between = (other: number[], ink: string | CanvasGradient) => {
      ctx.fillStyle = ink
      ctx.beginPath()
      trace(A)
      for (let i = n - 1; i > 0; i--) ctx.lineTo(X(i), other[i])
      ctx.fill()
    }
    const strand = (Y: number[], alpha: number, ink: string | CanvasGradient) => {
      ctx.globalAlpha = alpha
      ctx.strokeStyle = ink
      ctx.beginPath()
      trace(Y)
      ctx.stroke()
    }
    if (A.length) {
      ctx.globalAlpha = 0.2 * f
      between(B, inks[1])
      between(C, inks[2])
      ctx.lineWidth = 1.4
      strand(B, 0.75 * f, inks[1])
      strand(C, 0.6 * f, inks[2])
      ctx.globalAlpha = 1
    }
    ctx.lineWidth = lerp(4, 2.8, f) + g
    ctx.strokeStyle = inks[0]
    ctx.beginPath()
    trace(A.length ? A : null)
    ctx.stroke()
  }

  /** The logo: an A whose crossbar is this same string. */
  markD(flow: number): string {
    const top: string[] = []
    const bot: string[] = []
    const sway = this.turn[0] * 0.22
    const a = 4.4 + 7 * flow * Math.min(1, Math.max(0, this.fast[0] - this.slow[0] * 0.6))
    for (let k = 0; k <= 22; k++) {
      const x = 26 + (k * 48) / 22
      const y = 65 + a * Math.sin((x / 40) * 2 * Math.PI + 2.2 - sway)
      top.push(`${x.toFixed(1)} ${(y - 6).toFixed(1)}`)
      bot.push(`${x.toFixed(1)} ${(y + 6).toFixed(1)}`)
    }
    return `M${top.join("L")}L${bot.reverse().join("L")}Z`
  }
}
