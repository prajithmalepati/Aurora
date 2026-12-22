import { afterEach, describe, expect, it, vi } from "vitest"
import { coverUrls, pickCovers, toSceneCover, type CoverSong } from "../covers"

afterEach(() => vi.unstubAllGlobals())

const song = (over: Partial<CoverSong> = {}): CoverSong => ({
  id: 1,
  title: "Tide",
  artist: "Ada",
  album: "Harbour",
  album_art_path: "a b#1.jpg",
  artwork_url: null,
  source: "local",
  ...over,
})

describe("coverUrls", () => {
  it("asks the server for the two small sizes, with the name encoded", () => {
    vi.stubGlobal("window", { __AURORA_BASE_URL__: "http://127.0.0.1:9", __AURORA_TOKEN__: "t" })
    const urls = coverUrls(song())
    expect(urls.thumbUrl).toBe("http://127.0.0.1:9/api/album-art/a%20b%231.jpg?size=160&token=t")
    expect(urls.heroUrl).toBe("http://127.0.0.1:9/api/album-art/a%20b%231.jpg?size=480&token=t")
  })

  it("reads the base at call time", () => {
    vi.stubGlobal("window", { __AURORA_BASE_URL__: "http://127.0.0.1:1" })
    const first = coverUrls(song()).thumbUrl
    vi.stubGlobal("window", { __AURORA_BASE_URL__: "http://127.0.0.1:2" })
    expect(coverUrls(song()).thumbUrl).not.toBe(first)
  })

  it("goes through the artwork proxy for remote art, and has nothing for none", () => {
    const remote = coverUrls(song({ album_art_path: null, artwork_url: "https://x/y.jpg", source: "addon:z" }))
    expect(remote.thumbUrl).toContain("/api/addons/artwork?url=https%3A%2F%2Fx%2Fy.jpg&addon=z")
    expect(remote.heroUrl).toBe(remote.thumbUrl)
    expect(coverUrls(song({ album_art_path: null }))).toMatchObject({ thumbUrl: null, heroUrl: null })
  })

  it("gives one album one id, and a song without an album its own", () => {
    expect(coverUrls(song({ id: 1 })).id).toBe(coverUrls(song({ id: 2, album_art_path: "other.jpg" })).id)
    expect(coverUrls(song({ album_artist: "Bo" })).id).not.toBe(coverUrls(song()).id)
    expect(coverUrls(song({ album: null, id: 1 })).id).not.toBe(coverUrls(song({ album: null, id: 2 })).id)
  })

  it("letters a sleeve with the album, else the title", () => {
    expect(toSceneCover(song()).letter).toBe("H")
    expect(toSceneCover(song({ album: null })).letter).toBe("T")
  })
})

describe("pickCovers", () => {
  const queue = (n: number) =>
    Array.from({ length: n }, (_, i) => song({ id: i + 1, album: `al${i}`, album_art_path: `${i}.jpg` }))

  it("takes each album of the queue once, with a picture if any of its songs has one", () => {
    const songs = [song({ id: 1, album_art_path: null }), song({ id: 2 }), song({ id: 3, album: "Other" })]
    const covers = pickCovers(songs, 0, [])
    expect(covers).toHaveLength(2)
    expect(covers[0].thumbUrl).not.toBeNull()
  })

  it("takes at most 600, the current song's surroundings among them", () => {
    const covers = pickCovers(queue(2000), 1500, [])
    expect(covers).toHaveLength(600)
    const ids = new Set(covers.map((c) => c.id))
    for (let i = 1497; i <= 1506; i++) expect(ids.has(coverUrls(queue(2000)[i]).id)).toBe(true)
  })

  it("keeps the set it had while the current song's surroundings are in it", () => {
    const songs = queue(2000)
    const first = pickCovers(songs, 0, [])
    expect(pickCovers(songs, 100, first).map((c) => c.id)).toEqual(first.map((c) => c.id))
    expect(pickCovers(songs, 900, first).map((c) => c.id)).not.toEqual(first.map((c) => c.id))
  })
})
