import { describe, expect, it } from "vitest"
import { fadeAt } from "../fadeCurves"

describe("the fade's curves, for the player and for its picture", () => {
  it("keeps the power even on the even curve", () => {
    for (const t of [0, 0.25, 0.5, 0.8, 1]) {
      const [out, into] = fadeAt("equalpower", t)
      expect(out ** 2 + into ** 2).toBeCloseTo(1)
    }
  })

  it("starts with the old song alone and ends with the new one", () => {
    for (const curve of ["linear", "equalpower", "lagged"] as const) {
      expect(fadeAt(curve, 0)).toEqual([1, 0])
      expect(fadeAt(curve, 1)).toEqual([0, 1])
    }
  })
})
