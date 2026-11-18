import { describe, expect, it, vi } from "vitest"

vi.stubGlobal("localStorage", {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
})

const { previousTrackAction } = await import("../useMediaSession")

describe("previousTrackAction", () => {
  it("restarts the track after 3 seconds", () => {
    expect(previousTrackAction(3.1)).toBe("restart")
    expect(previousTrackAction(120)).toBe("restart")
  })
  it("goes to the previous song within the first 3 seconds", () => {
    expect(previousTrackAction(0)).toBe("previous")
    expect(previousTrackAction(3)).toBe("previous")
  })
})
