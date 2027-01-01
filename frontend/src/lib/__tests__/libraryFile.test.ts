import { expect, it, vi } from "vitest"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const { addedWords } = await import("../libraryFile")

const nothing = { found: 3, songs: 4, not_found: [], playlists: 0, placed: 0, smart_playlists: 0, tags: 0, plays: 0, corrected: 0 }

it("says what a file adds, and nothing of what it does not", () => {
  expect(addedWords(nothing)).toEqual([])
  expect(addedWords({ ...nothing, playlists: 1, placed: 12, smart_playlists: 2, tags: 1, plays: 1234, corrected: 1 })).toEqual([
    "1 playlist with 12 songs", "2 smart playlists", "1 tag on your songs", "1,234 plays", "1 song with your own details or lyrics",
  ])
  expect(addedWords({ ...nothing, placed: 1 })).toEqual(["1 song in playlists you have"])
})
