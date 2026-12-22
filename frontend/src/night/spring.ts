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
  /** damping ratio */
  d: number
}

export const spring = (v: number, response = 0.4, damp = 1): Spring => ({ v, t: v, s: 0, r: response, d: damp })

/** Advance by dt seconds. Returns false once the spring is at rest. */
export function step(p: Spring, dt: number): boolean {
  const w = (2 * Math.PI) / p.r
  p.s += (w * w * (p.t - p.v) - 2 * p.d * w * p.s) * dt
  p.v += p.s * dt
  if (Math.abs(p.t - p.v) < 1e-4 && Math.abs(p.s) < 1e-3) {
    p.v = p.t
    p.s = 0
    return false
  }
  return true
}
