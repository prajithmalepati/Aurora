import { describe, expect, it } from "vitest"
import { albumLayout, wallLayout } from "../layout"

describe("wallLayout", () => {
  it("makes a few covers large and keeps them inside the window", () => {
    const { boxes, cols, height } = wallLayout(8, 1440, 900, 190)
    expect(boxes).toHaveLength(8)
    expect(cols).toBe(5)
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(32)
      expect(b.x + b.size).toBeLessThanOrEqual(1440 - 32 + 0.001)
      expect(b.y).toBeGreaterThanOrEqual(204)
      expect(b.size).toBeLessThanOrEqual(300)
    }
    expect(height).toBeGreaterThan(boxes[7].y + boxes[7].size)
  })

  it("lets a large mix scroll, with covers no smaller than about 112 px", () => {
    const { boxes, height } = wallLayout(600, 1440, 900, 190)
    expect(height).toBeGreaterThan(900)
    expect(boxes[0].size).toBeGreaterThan(105)
  })

  it("copes with nothing to show", () => {
    expect(wallLayout(0, 1440, 900, 190).boxes).toEqual([])
  })
})

describe("albumLayout", () => {
  it("leaves room for two lines under every cover, at any width", () => {
    for (const width of [320, 868, 1048, 1368, 2300]) {
      const { boxes, cols, height } = albumLayout(98, width, 900, 90)
      expect(cols).toBeGreaterThanOrEqual(2)
      expect(boxes[cols].y - boxes[0].y - boxes[0].size).toBeGreaterThanOrEqual(46)
      expect(boxes[cols - 1].x + boxes[0].size).toBeLessThanOrEqual(width - 32 + 0.001)
      expect(height).toBeGreaterThan(boxes[97].y + boxes[97].size + 46)
    }
  })
})
