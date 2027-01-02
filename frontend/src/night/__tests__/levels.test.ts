import { describe, expect, it } from "vitest"
import { calm, calmAt, decodeLevels, levelsAt } from "../levels"

const base64 = (bytes: number[]) => Buffer.from(bytes).toString("base64")

describe("decodeLevels", () => {
  it("decodes base64 to bytes", () => {
    const levels = decodeLevels(25, 2, base64([0, 128, 255, 1, 2, 3]))
    expect([...levels.data]).toEqual([0, 128, 255, 1, 2, 3])
    expect(levels.frames).toBe(2)
  })

  it("never claims more frames than it has", () => {
    expect(decodeLevels(25, 9, base64([1, 2, 3])).frames).toBe(1)
  })
})

describe("levelsAt", () => {
  const levels = decodeLevels(25, 3, base64([0, 0, 0, 255, 255, 255, 51, 102, 0]))

  it("interpolates between frames and derives loudness", () => {
    const half = levelsAt(levels, 0.02)
    expect(half[0]).toBeCloseTo(0.5)
    expect(half[3]).toBeCloseTo(0.5 * 0.45 + 0.5 * 0.55 + 0.5 * 0.1)
    expect(levelsAt(levels, 0.04)).toEqual([1, 1, 1, 1])
  })

  it("holds the first and last frames outside the song", () => {
    expect(levelsAt(levels, -5)).toEqual([0, 0, 0, 0])
    const end = levelsAt(levels, 999)
    expect(end[0]).toBeCloseTo(0.2, 2)
    expect(end[1]).toBeCloseTo(0.4, 2)
  })

  it("handles a single frame", () => {
    expect(levelsAt(decodeLevels(25, 1, base64([255, 0, 0])), 3)).toEqual([1, 0, 0, 0.45])
  })

  it("moves slowly and the same way every time when there is no data", () => {
    const seen = new Set<number>()
    for (let t = 0; t < 60; t += 0.04) {
      const a = levelsAt(null, t)
      expect(a).toEqual(levelsAt(null, t))
      for (let k = 0; k < 4; k++) {
        expect(a[k]).toBeGreaterThan(0)
        expect(a[k]).toBeLessThan(0.6)
        expect(Math.abs(levelsAt(null, t + 0.04)[k] - a[k])).toBeLessThan(0.02)
      }
      seen.add(Math.round(a[0] * 100))
    }
    expect(seen.size).toBeGreaterThan(5)
  })

  it("goes over into the gentle motion where the song has not come yet, without a step", () => {
    const loud = Array.from({ length: 25 * 10 * 3 }, () => 255)
    const coming = decodeLevels(25, 250, base64(loud), true)
    expect(levelsAt(coming, 8.9)).toEqual([1, 1, 1, 1])
    expect(levelsAt(coming, 10.5)).toEqual(levelsAt(null, 10.5))
    for (let t = 8; t < 12; t += 0.02) {
      expect(Math.abs(levelsAt(coming, t)[0] - levelsAt(coming, t + 0.02)[0])).toBeLessThan(0.03)
    }
  })

  it("writes into the array it is given", () => {
    const out: [number, number, number, number] = [9, 9, 9, 9]
    expect(levelsAt(levels, 0, out)).toBe(out)
  })
})

describe("calm", () => {
  it("is low in a quiet stretch and high in a loud one", () => {
    const bytes: number[] = []
    for (let i = 0; i < 25 * 40; i++) bytes.push(...(i < 25 * 20 ? [10, 10, 10] : [240, 240, 240]))
    const c = calm(decodeLevels(25, 1000, base64(bytes)), 40)
    expect(c).toHaveLength(162)
    expect([...c].every((v) => v >= 0 && v <= 1)).toBe(true)
    expect(calmAt(c, 5)).toBeLessThan(0.1)
    expect(calmAt(c, 35)).toBeGreaterThan(0.9)
    expect(calmAt(c, 20)).toBeGreaterThan(0.3)
    expect(calmAt(c, 20)).toBeLessThan(0.7)
  })

  it("is finite for a song of no length", () => {
    expect([...calm(null, 0)].every(Number.isFinite)).toBe(true)
  })
})
