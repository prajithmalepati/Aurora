import { describe, it, expect } from "vitest"

import { buildUpdatePatch, resolveEditQuery } from "./SaveSmartPlaylistDialog"

describe("buildUpdatePatch", () => {
  it("includes the current query in the update patch", () => {
    const patch = buildUpdatePatch({
      name: "My Playlist",
      emoji: "🎸",
      query: 'genre is "rock" and bpm > 120',
    })

    expect(patch).toEqual({
      name: "My Playlist",
      emoji: "🎸",
      query: 'genre is "rock" and bpm > 120',
    })
  })

  it("converts an empty emoji to null", () => {
    const patch = buildUpdatePatch({
      name: "Minimal",
      emoji: "",
      query: "artist is foo",
    })

    expect(patch).toEqual({
      name: "Minimal",
      emoji: null,
      query: "artist is foo",
    })
  })

  it("says nothing about a color, so that a stored one stays", () => {
    const stored = { name: "Mix", color: "#5eead4", emoji: "", query: "year > 2020" }
    expect(buildUpdatePatch(stored)).not.toHaveProperty("color")
  })

  it("trims name", () => {
    const patch = buildUpdatePatch({
      name: "  Padded  ",
      emoji: "🔥",
      query: "year > 2020",
    })

    expect(patch.name).toBe("Padded")
  })
})

describe("resolveEditQuery", () => {
  it("returns the stored query when supplied query is blank", () => {
    const stored = 'genre is "rock" and bpm > 120'
    expect(resolveEditQuery("", stored)).toBe(stored)
  })

  it("returns the stored query when supplied query is whitespace-only", () => {
    const stored = "year > 2020"
    expect(resolveEditQuery("   ", stored)).toBe(stored)
  })

  it("returns the supplied query unchanged when nonblank (Mix edit)", () => {
    const supplied = 'artist is "radiohead" '
    expect(resolveEditQuery(supplied, "old stored query")).toBe(supplied)
  })
})
