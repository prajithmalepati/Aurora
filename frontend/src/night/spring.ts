/** A spring keeps its speed when its target changes, so every move can be interrupted. */
export interface Spring {
  /** current value */
  v: number
  /** target */
  t: number
  /** speed */
  s: number
  /** response time in seconds */
  r: number
}

/** What a stretch of time does to a spring: offset and speed after it are `(a·x + b·s, c·x + d·s)`. */
export interface Glide {
  a: number
  b: number
  c: number
  d: number
}

/** The exact solution, not many small steps: a move is the same at 30 frames a second, at 240 and after a long frame.
 *  `w` is how fast the spring is (2π / response); under a damping of 1 it swings past its target. */
export function glide(w: number, dt: number, damp = 1): Glide {
  const swing = w * Math.sqrt(1 - damp * damp)
  const e = Math.exp(-damp * w * dt)
  const cos = swing ? e * Math.cos(swing * dt) : e
  const b = swing ? (e * Math.sin(swing * dt)) / swing : e * dt
  return { a: cos + damp * w * b, b, c: -w * w * b, d: cos - damp * w * b }
}

export const spring = (v: number, response = 0.4): Spring => ({ v, t: v, s: 0, r: response })

/** Advance by dt seconds. Returns false once the spring is at rest. */
export function step(p: Spring, dt: number): boolean {
  const { a, b, c, d } = glide((2 * Math.PI) / p.r, dt)
  const x = p.v - p.t
  p.v = p.t + a * x + b * p.s
  p.s = c * x + d * p.s
  if (Math.abs(p.t - p.v) < 1e-4 && Math.abs(p.s) < 1e-3) {
    p.v = p.t
    p.s = 0
    return false
  }
  return true
}
