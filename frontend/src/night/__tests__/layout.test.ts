import { describe, expect, it } from "vitest"
import { wallLayout } from "../layout"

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
