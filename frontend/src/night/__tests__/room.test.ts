import { describe, expect, it } from "vitest"
import { skySize } from "../room"

describe("skySize", () => {
  it("is a third of the canvas, never under 480 nor over 1280 wide", () => {
    expect(skySize(800)).toEqual({ w: 480, h: 216 })
    expect(skySize(1920)).toEqual({ w: 640, h: 288 })
    expect(skySize(2560)).toEqual({ w: 853, h: 384 })
    expect(skySize(3840)).toEqual({ w: 1280, h: 576 })
    expect(skySize(7680)).toEqual({ w: 1280, h: 576 })
  })
})
