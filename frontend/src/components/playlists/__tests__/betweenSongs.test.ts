import { describe, expect, it } from "vitest"
import { fadeDraft, fadePatch, fadeWords } from "../betweenSongs"

const settings = { enabled: true, duration: 5, curve: "equalpower" as const }
const own = { crossfade_enabled: 1, crossfade_duration_s: 8, crossfade_curve: "lagged" as const }
const unset = { crossfade_enabled: null, crossfade_duration_s: null }

describe("the fade of a playlist in the edit dialog", () => {
  it("starts from what the playlist says, and from Settings where it says nothing", () => {
    expect(fadeDraft(unset, settings)).toEqual({ mode: "settings", seconds: 5, curve: "equalpower" })
    expect(fadeDraft(own, settings)).toEqual({ mode: "own", seconds: 8, curve: "lagged" })
    expect(fadeDraft({ crossfade_enabled: 0, crossfade_duration_s: null }, settings).mode).toBe("none")
    // an old playlist that asked for 0 s gets the shortest fade there is
    expect(fadeDraft({ crossfade_enabled: 1, crossfade_duration_s: 0 }, settings).seconds).toBe(1)
  })

  it("sends nothing when the fade was not touched", () => {
    for (const playlist of [unset, own, { crossfade_enabled: 1, crossfade_duration_s: null }]) {
      const was = fadeDraft(playlist, settings)
      expect(fadePatch(was, { ...was })).toEqual({})
    }
  })

  it("sends nulls for as in Settings", () => {
    expect(fadePatch(fadeDraft(own, settings), { mode: "settings", seconds: 8, curve: "lagged" })).toEqual({
      crossfade_enabled: null, crossfade_duration_s: null, crossfade_curve: null,
    })
  })

  it("sends length and shape for its own, and neither for no fade", () => {
    const was = fadeDraft(unset, settings)
    expect(fadePatch(was, { ...was, mode: "own" })).toEqual({
      crossfade_enabled: 1, crossfade_duration_s: 5, crossfade_curve: "equalpower",
    })
    expect(fadePatch(was, { ...was, mode: "none" })).toEqual({
      crossfade_enabled: 0, crossfade_duration_s: null, crossfade_curve: null,
    })
  })

  it("says in two words how songs follow each other", () => {
    expect(fadeWords(unset, settings)).toBe("Fade 5 s")
    expect(fadeWords(unset, { ...settings, enabled: false })).toBe("No fade")
    expect(fadeWords(own, settings)).toBe("Fade 8 s")
    expect(fadeWords({ crossfade_enabled: 0, crossfade_duration_s: null }, settings)).toBe("No fade")
  })
})
