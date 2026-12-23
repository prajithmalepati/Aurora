import { describe, expect, it } from "vitest"
import { chipsThatFit } from "../chipsThatFit"

describe("chipsThatFit", () => {
  it("shows all when all fit, with no room kept for a count", () => {
    expect(chipsThatFit([50, 50], 104, 4, 40)).toBe(2)
  })

  it("keeps room for the count of the rest", () => {
    expect(chipsThatFit([50, 50, 50], 147, 4, 40)).toBe(1)
    expect(chipsThatFit([50, 50, 50], 148, 4, 40)).toBe(2)
  })

  it("shows none rather than half of one", () => {
    expect(chipsThatFit([160, 50], 100, 4, 40)).toBe(0)
  })
})
