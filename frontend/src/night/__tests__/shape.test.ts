import { describe, expect, it } from "vitest"
import { bend, squircle } from "../shape"

describe("bend", () => {
  it("stretches a pill into its straight sides", () => {
    expect(bend(38, { height: 76 })).toEqual({ ry: 38, rx: 76 * 0.66, n: 2.35 })
  })

  it("starts the turn of other boxes earlier than a circle would", () => {
    expect(bend(22, { height: 300 })).toEqual({ ry: 22 * 1.42, rx: 22 * 1.42, n: 3 })
  })
})

describe("squircle", () => {
  it("is a closed path that stays inside its box", () => {
    const path = squircle(48, 40, 12)
    expect(path.startsWith('path("M')).toBe(true)
    expect(path.endsWith('Z")')).toBe(true)
    const points = path.slice(7, -3).split("L").map((p) => p.split(" ").map(Number))
    expect(points).toHaveLength(60)
    for (const [x, y] of points) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(48)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(40)
    }
  })
})
