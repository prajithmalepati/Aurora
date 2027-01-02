import { describe, it, expect, vi } from "vitest"
import { fold } from "@/lib/finder"
import { buildIndex, loadIndex, type GroupId, type LibraryIndex } from "../index"
import { wall } from "../model"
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
  it("takes a genre in two languages for one, and a query asks for both", () => {
    const data = library([{ genre: "Rock" }, { genre: "Rock" }, { genre: "Рок/Pop" }])
    const index = buildIndex({ ...data, genres: { рок: "rock" } })
    expect(index.facets.genre.values).toMatchObject([{ value: "rock", label: "Rock", total: 3, spellings: ["Rock", "Рок"] }, { value: "pop", total: 1 }])
  })

  it("splits genre on semicolon, slash and NUL, once per song", () => {
    const index = buildIndex(library([{ genre: "Rock; Pop\0 Rock ;" }, { genre: "R&B/Soul, Funk" }, {}, { genre: "Rock/Hard Rock; Singer/Songwriter" }]))
    expect(codesOf(index, "genre", 0)).toEqual(["rock", "pop"])
    expect(codesOf(index, "genre", 1)).toEqual(["r&b", "soul, funk"])
    expect(codesOf(index, "genre", 3)).toEqual(["rock", "hard rock", "singer/songwriter"])
    expect(codesOf(index, "genre", 2)).toEqual([])
  })

  it("makes one value of two spellings, shown as most songs write it", () => {
    const index = buildIndex(
      library([
        { genre: "rock", artist: "the beatles" },
        { genre: "Rock; ROCK", artist: "The Beatles" },
        { genre: "Rock", artist: "The Beatles" },
        { artist: "Sigur Ros" },
        { artist: "Sigur Rós" },
      ]),
    )
    expect(index.facets.genre.values).toMatchObject([{ value: "rock", key: "genre:rock", label: "Rock", total: 3 }])
    expect(labels(index, "artist")).toEqual(["The Beatles", "Sigur Ros", "Sigur Rós"])
    expect(index.facets.artist.values[0].total).toBe(3)
  })

  it("shows the first spelling in id order on a tie", () => {
    const index = buildIndex(library([{ genre: "IDM" }, { genre: "Idm" }]))
    expect(labels(index, "genre")).toEqual(["IDM"])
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

  it("names the music director of a film with every song of it, and nobody for a compilation", () => {
    const { artist } = buildIndex(library([
      { artist: "Ava", album_artist: "Mira" }, { artist: "MIRA, Ben", album_artist: "Mira" }, { artist: "Cleo", album_artist: "Various Artists" },
    ])).facets
    expect(artist.values.map((v) => [v.label, v.total])).toEqual([["Mira", 2], ["Ava", 1], ["Ben", 1], ["Cleo", 1]])
  })

  it("ignores the case of the names, not the accents", () => {
    const [a, b, c] = covers(
      library([{ album: "Hits", artist: "Ana" }, { album: "HITS", artist: "ana" }, { album: "Hits", artist: "Aná" }]),
    )
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    const [d, e] = covers(
      library([
        { album: "Now", album_artist: "Various" },
        { album: "now", album_artist: "VARIOUS" },
      ]),
    )
    expect(d).toBe(e)
  })

  it("makes one cover of a compilation that only shares its picture", () => {
    const [a, b] = covers(library([{ album: "OST", artist: "A", art: "h1.jpg" }, { album: "OST", artist: "B", art: "h1.jpg" }]))
    expect(a).toBe(b)
  })

  it("keeps albums of one title and different pictures apart", () => {
    const [a, b] = covers(library([{ album: "Hits", artist: "A", art: "h1.jpg" }, { album: "Hits", artist: "A", art: "h2.jpg" }]))
    expect(a).not.toBe(b)
  })

  it("keeps two albums of one picture and different titles apart", () => {
    const [a, b] = covers(library([{ album: "One", artist: "A", art: "h.jpg" }, { album: "Two", artist: "A", art: "h.jpg" }]))
    expect(a).not.toBe(b)
  })

  it("goes by the album artist before the picture", () => {
    const [a, b] = covers(
      library([
        { album: "X", album_artist: "V", art: "h1.jpg" },
        { album: "X", album_artist: "V", art: "h2.jpg" },
      ]),
    )
    expect(a).toBe(b)
  })

  it("gives every song without an album its own cover", () => {
    const keys = covers(library([{ artist: "A" }, { artist: "A" }, { artist: "A", album: "" }]))
    expect(new Set(keys).size).toBe(3)
  })

  it("shows a cover by its first song that has a picture", () => {
    const index = buildIndex(
      library([
        { album: "X", album_artist: "A" },
        { album: "X", album_artist: "A", art: "x.jpg" },
        { album: "Y", album_artist: "A" },
        { album: "Y", album_artist: "A", artwork_url: "http://y" },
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

  /** How often loading a library of one song pauses, when `step` ms pass with every look at the clock. */
  const pauses = async (step: number) => {
    const data = library([{ id: 9, artist: "A" }])
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data, message: "ok" }) }))
    let time = 0
    const pause = vi.fn(async () => {})
    const index = await loadIndex(() => (time += step), pause)
    vi.unstubAllGlobals()
    expect(index.size).toBe(1)
    return pause.mock.calls.length
  }

  it("takes no pause for a library that is quickly built", async () => {
    expect(await pauses(0)).toBe(0)
  })

  it("pauses between the steps of one that takes long, and not before every 12 ms", async () => {
    const often = await pauses(20)
    expect(often).toBeGreaterThan(5)
    expect(await pauses(5)).toBeGreaterThan(0)
    expect(await pauses(5)).toBeLessThan(often)
  })

  it("handles an empty library", () => {
    const index = buildIndex(library([]))
    expect(index.size).toBe(0)
    expect(index.facets.genre.values).toEqual([])
    expect(index.order.colour.length).toBe(0)
  })
})

describe("songs under one cover", () => {
  const album = { album: "Alb", album_artist: "Band" }
  const data = library([
    { ...album, artist: "B", year: 2001, disc: 2, track: 1, art: "x.jpg" },
    { ...album, artist: "A", year: 2003, track: null },
    { ...album, artist: "A", year: 2000, disc: 1, track: 2 },
    { ...album, artist: "B", year: 2002, track: 1 },
    { ...album, artist: "A", year: 2000, disc: 1, track: 2 },
  ])

  it.each(["colour", "year", "artist"] as const)("stand by disc, track and id when sorted by %s", (arrange) => {
    const index = buildIndex(data)
    const all = new Uint8Array(index.size).fill(1)
    const { songs } = wall(index, all, arrange)
    expect([...songs].map((row) => index.id[row])).toEqual([4, 3, 5, 2, 1])
  })

  it("leaves the cover's own song and the order of the covers alone", () => {
    const index = buildIndex(
      library([
        { album: "Two", artist: "B", year: 2000, track: 2 },
        { album: "One", artist: "A", year: 1990 },
        { album: "Two", artist: "B", year: 1980, track: 1 },
      ]),
    )
    const all = new Uint8Array(index.size).fill(1)
    const shown = wall(index, all, "year")
    // "Two" still stands first, for its song from 1980, and is still pictured by its first song
    expect([...shown.covers].map((c) => index.coverKey[c])).toEqual([index.coverKey[0], index.coverKey[1]])
    expect([...index.coverSong]).toEqual([0, 1])
    expect([...shown.songs]).toEqual([2, 0, 1])
  })
})
