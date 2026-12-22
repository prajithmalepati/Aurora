import { describe, it, expect, vi } from "vitest"
import { buildIndex, fold, loadIndex, type GroupId, type LibraryIndex } from "../index"
import { library } from "./library"

const labels = (index: LibraryIndex, group: GroupId) => index.facets[group].values.map((v) => v.label)
const codesOf = (index: LibraryIndex, group: GroupId, song: number) => {
  const f = index.facets[group]
  return [...f.codes.subarray(f.offsets[song], f.offsets[song + 1])].map((c) => f.values[c].value)
}

describe("fold", () => {
  it("ignores case and accents", () => {
    expect(fold("Björk CAFÉ Sigur Rós")).toBe("bjork cafe sigur ros")
    expect(fold("MØ Łódź")).toBe("mo lodz")
  })
  it("leaves marks that are not accents alone", () => {
    expect(fold("が")).toBe("が")
    expect(fold("ஆ கி")).toBe("ஆ கி")
  })
})

describe("facet values", () => {
  it("splits genre on semicolon and NUL only, once per song", () => {
    const index = buildIndex(library([{ genre: "Rock; Pop\0 Rock ;" }, { genre: "R&B/Soul, Funk" }, {}]))
    expect(codesOf(index, "genre", 0)).toEqual(["Rock", "Pop"])
    expect(codesOf(index, "genre", 1)).toEqual(["R&B/Soul, Funk"])
    expect(codesOf(index, "genre", 2)).toEqual([])
  })

  it("orders eras by time with unknown last, and lengths from short to long", () => {
    const index = buildIndex(
      library([{ year: 2004, duration: 301 }, { duration: 179 }, { year: 1999, duration: 300 }, { year: 1990, duration: 180 }]),
    )
    expect(labels(index, "era")).toEqual(["1990s", "2000s", "Unknown year"])
    expect(labels(index, "length")).toEqual(["Under 3 min", "3 to 5 min", "Over 5 min"])
    expect(index.facets.length.values.map((v) => v.total)).toEqual([1, 2, 1])
  })

  it("gives no artist or length value to songs that have none", () => {
    const index = buildIndex(library([{ artist: null, duration: null }]))
    expect(codesOf(index, "artist", 0)).toEqual([])
    expect(codesOf(index, "length", 0)).toEqual([])
    expect(codesOf(index, "era", 0)).toEqual(["unknown"])
  })

  it("orders the others by count then name, naming tags and playlists", () => {
    const index = buildIndex(
      library(
        [{ artist: "Zed", tags: [2], playlists: [1] }, { artist: "Abe", tags: [2, 1] }, { artist: "Zed" }, { artist: "Bo" }],
        ["calm", "loud"],
        ["Road"],
      ),
    )
    expect(labels(index, "artist")).toEqual(["Zed", "Abe", "Bo"])
    expect(labels(index, "tag")).toEqual(["loud", "calm"])
    expect(index.facets.tag.values[0].key).toBe("tag:2")
    expect(index.facets.playlist.values).toMatchObject([{ key: "playlist:1", label: "Road", total: 1 }])
  })
})

describe("covers", () => {
  const covers = (data: ReturnType<typeof library>) => {
    const index = buildIndex(data)
    return [...index.coverOf].map((c) => index.coverKey[c])
  }

  it("keeps the same album title by two artists apart", () => {
    const [a, b] = covers(library([{ album: "Hits", artist: "A" }, { album: "Hits", artist: "B" }]))
    expect(a).not.toBe(b)
  })

  it("makes one cover of a compilation with an album artist", () => {
    const keys = covers(
      library([
        { album: "Now", artist: "A", album_artist: "Various" },
        { album: "Now", artist: "B", album_artist: "Various" },
      ]),
    )
    expect(keys[0]).toBe(keys[1])
  })

  it("gives every song without an album its own cover", () => {
    const keys = covers(library([{ artist: "A" }, { artist: "A" }, { artist: "A", album: "" }]))
    expect(new Set(keys).size).toBe(3)
  })

  it("shows a cover by its first song that has a picture", () => {
    const index = buildIndex(
      library([
        { album: "X", artist: "A" },
        { album: "X", artist: "A", art: "x.jpg" },
        { album: "Y", artist: "A" },
        { album: "Y", artist: "A", artwork_url: "http://y" },
      ]),
    )
    expect([...index.coverSong]).toEqual([1, 3])
  })
})

describe("loadIndex", () => {
  it("builds from the server's envelope", async () => {
    const data = library([{ id: 9, artist: "A", duration: 61 }])
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data, message: "ok" }) })
    vi.stubGlobal("fetch", fetchMock)
    const index = await loadIndex()
    vi.unstubAllGlobals()
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/api\/library\/index$/)
    expect(index.size).toBe(1)
    expect([...index.id]).toEqual([9])
    expect([...index.duration]).toEqual([61])
  })

  it("handles an empty library", () => {
    const index = buildIndex(library([]))
    expect(index.size).toBe(0)
    expect(index.facets.genre.values).toEqual([])
    expect(index.order.colour.length).toBe(0)
  })
})
