import { describe, expect, it } from "vitest"
import { pulledWidth } from "../columnPull"

describe("pulledWidth", () => {
  it("grows a column whose left edge goes left, and shrinks it to the right", () => {
    expect(pulledWidth(160, -60, 100, 400)).toBe(220)
    expect(pulledWidth(160, 40, 100, 400)).toBe(120)
    expect(pulledWidth(160, 0, 100, 400)).toBe(160)
  })
  it("stops at the smallest and the largest width", () => {
    expect(pulledWidth(160, 500, 100, 400)).toBe(100)
    expect(pulledWidth(160, -500, 100, 400)).toBe(400)
  })
  it("never goes under the smallest, also with no room to grow", () => {
    expect(pulledWidth(96, -50, 96, 96)).toBe(96)
    expect(pulledWidth(100, -50, 100, 80)).toBe(100)
  })
})
