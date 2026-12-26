import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"

beforeAll(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  vi.stubGlobal("window", globalThis)
})
afterEach(() => vi.unstubAllGlobals())

const load = () => import("../groups/useFolders")
const nothing = { imported: 0, newSongs: 0, moved: 0, copies: 0, known: 0, replaced: 0, playlists: 0, covers: 0 }

describe("what a look into a folder says", () => {
  it("says when only covers came", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, known: 12, covers: 12 }, "New disk")).toBe("Covers updated for 12 songs in New disk")
    expect(lookedMessage({ ...nothing, imported: 1, newSongs: 1, covers: 1 }, "New disk")).toBe("1 song added from New disk")
  })

  it("counts the songs it added", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, imported: 2, newSongs: 2, copies: 1 }, "New disk")).toBe("2 songs added from New disk")
  })

  it("says that a folder of copies holds songs the library has", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, copies: 4 }, "New disk")).toBe("The 4 songs in New disk are already in your library")
    expect(lookedMessage({ ...nothing, copies: 1 }, "New disk")).toBe("The song in New disk is already in your library")
  })

  it("keeps “Nothing new” for files it knew", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, known: 4 }, "New disk")).toBe("Nothing new in New disk")
    expect(lookedMessage({ ...nothing, known: 4, copies: 1 }, "New disk")).toBe("Nothing new in New disk")
    expect(lookedMessage(nothing, "New disk")).toBe("Nothing new in New disk")
  })

  it("counts the songs a better copy took the place of", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, replaced: 2, known: 4 }, "New disk")).toBe("2 songs upgraded from New disk")
    expect(lookedMessage({ ...nothing, replaced: 1, imported: 3, newSongs: 3 }, "New disk")).toBe("3 songs added from New disk, 1 upgraded")
  })

  it("names the playlists it made", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, imported: 2, newSongs: 2, playlists: 1 }, "Music")).toBe("2 songs added from Music, 1 new playlist")
    expect(lookedMessage({ ...nothing, imported: 2, moved: 2, playlists: 3 }, "Music")).toBe("2 songs found again in Music, 3 new playlists")
  })
})

describe("what is said once a folder is where it was chosen to be", () => {
  it("counts the songs found again, and the new ones if there are any", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, known: 4 }, "Renamed disk", 4)).toBe("4 songs found again in Renamed disk")
    expect(lookedMessage({ ...nothing, imported: 2, newSongs: 2, known: 4 }, "Renamed disk", 4)).toBe("4 songs found again in Renamed disk, 2 added")
  })

  it("counts those the look found again itself, and does not take a reread file for a new one", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, imported: 4, moved: 1 }, "Renamed disk", 3)).toBe("4 songs found again in Renamed disk")
  })

  it("does not call a song that only changed its place or its tags an added one", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, imported: 2, moved: 2 }, "New disk")).toBe("2 songs found again in New disk")
    expect(lookedMessage({ ...nothing, imported: 1, known: 3 }, "New disk")).toBe("1 song read again in New disk")
  })

  it("says what the look found when no song was found again", async () => {
    const { lookedMessage } = await load()
    expect(lookedMessage({ ...nothing, imported: 2, newSongs: 2 }, "Other", 0)).toBe("2 songs added from Other")
    expect(lookedMessage(nothing, "Other", 0)).toBe("Nothing new in Other")
  })
})

it("reads from the done event what the look did", async () => {
  const done = { type: "done", imported: 3, new_songs: 1, moved: 2, replaced: 4, skipped_same_format: 1, skipped_lower_quality: 2, skipped_exact: 5, playlists_created: 6, pictures: 7 }
  const body = new Response(`data: {"type":"total","total":1}\n\ndata: ${JSON.stringify(done)}\n\n`)
  vi.stubGlobal("fetch", async () => body)
  const { look } = await load()

  const result = await look("/music", new AbortController().signal, () => {})

  expect(result).toEqual({ imported: 3, newSongs: 1, moved: 2, copies: 3, known: 5, replaced: 4, playlists: 6, covers: 7 })
})

it("does not take a look that was cut off for one that found nothing", async () => {
  vi.stubGlobal("fetch", async () => new Response(`data: {"type":"total","total":9}\n\n`))
  const { look } = await load()
  await expect(look("/music", new AbortController().signal, () => {})).rejects.toThrow("interrupted")
})
