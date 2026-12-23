import { describe, expect, it } from "vitest"
import { APPLE_REACH, bend, squircle, SUPER } from "../shape"

/** points along the path's lines and curves */
function points(path: string): [number, number][] {
  const out: [number, number][] = []
  let at: [number, number] = [0, 0]
  for (const [, command, body] of path.matchAll(/([MLC])([^MLCZ"]+)/g)) {
    const n = body.trim().split(" ").map(Number)
    if (command !== "C") {
      const to: [number, number] = [n[0], n[1]]
      for (let i = 1; command === "L" && i <= 200; i++) {
        out.push([at[0] + ((to[0] - at[0]) * i) / 200, at[1] + ((to[1] - at[1]) * i) / 200])
      }
      at = to
      continue
    }
    for (let i = 1; i <= 200; i++) {
      const t = i / 200
      const u = 1 - t
      const mix = (k: number) => u * u * u * at[k] + 3 * u * u * t * n[k] + 3 * u * t * t * n[2 + k] + t * t * t * n[4 + k]
      out.push([mix(0), mix(1)])
    }
    at = [n[4], n[5]]
  }
  return out
}

describe("bend", () => {
  it("ends a pill in true half circles", () => {
    expect(bend(38, { width: 1000, height: 76 })).toEqual({ rx: 38, ry: 38, n: 2 })
  })

  it("gives other boxes the continuous corner, never past half the box", () => {
    expect(bend(22, { width: 400, height: 300 })).toEqual({ rx: 22 * SUPER.reach, ry: 22 * SUPER.reach, n: SUPER.power })
    expect(bend(20, { width: 44, height: 300 }).rx).toBe(22)
  })
})

describe("squircle", () => {
  it("is a closed path that stays inside its box", () => {
    const path = squircle(48, 40, 12)
    expect(path.startsWith('path("M')).toBe(true)
    expect(path.endsWith('Z")')).toBe(true)
    for (const [x, y] of points(path)) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(48)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(40)
    }
  })

  it.each([12, 20, 38])("is within 0.4 px of the shaders' and the stylesheets' corner at radius %i", (r) => {
    const size = 200
    const curve = points(squircle(size, size, r)).filter(([x, y]) => x < APPLE_REACH * r + 0.01 && y < APPLE_REACH * r + 0.01)
    const R = SUPER.reach * r
    const one = Array.from({ length: 3000 }, (_, i) => {
      const t = (i / 2999) * (Math.PI / 2)
      return [R - R * Math.cos(t) ** (2 / SUPER.power), R - R * Math.sin(t) ** (2 / SUPER.power)]
    })
    // beyond its own reach the superellipse's corner is the straight edge
    const off = ([x, y]: [number, number]) =>
      Math.min(...one.map(([a, b]) => Math.hypot(a - x, b - y)), x >= R ? y : Infinity, y >= R ? x : Infinity)
    expect(Math.max(...curve.map(off))).toBeLessThan(0.4)
  })
})
