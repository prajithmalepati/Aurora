import { describe, expect, it } from "vitest"
import { buildIndex } from "../index"
import { emptyState, runMix } from "../model"
import { coverNameOf, coverSongOf, duration, labelOf } from "../wall"
import { library } from "./library"

const index = buildIndex(
  library([
    { title: "One", artist: "A", album: "Both", year: 1990, art: "a.jpg" },
    { title: "Two", artist: "A", album: "Both", year: 1990, art: "a.jpg" },
    { title: "Alone", artist: "B", year: 2001 },
  ]),
)
const { wall } = runMix(index, { ...emptyState(), arrange: "artist" })

describe("labelOf", () => {
  it("names an album with its number of songs, and a single song by title", () => {
    expect(labelOf(index, wall, 0)).toEqual({ action: "Play Both, 2 songs", name: "Both", detail: "A, 2 songs" })
    expect(labelOf(index, wall, 1)).toEqual({ action: "Play Alone by B", name: "Alone", detail: "B, 2001" })
  })

  it("names the song that plays where the mix leaves out the album's first one", () => {
    const film = buildIndex(
      library([
        { title: "Theirs", artist: "A", album: "Film", album_artist: "All", art: "a.jpg" },
        { title: "Hers", artist: "B", album: "Film", album_artist: "All", art: "a.jpg" },
      ]),
    )
    const hers = film.facets.artist.values.find((v) => v.label === "B")!.key
    const mix = runMix(film, { ...emptyState(), picks: new Map([[hers, 1]]) })
    expect(labelOf(film, mix.wall, 0)).toMatchObject({ action: "Play Hers by B", name: "Hers" })
  })
})

describe("coverNameOf", () => {
  it("is the album's, and the song's own where its picture is another one", () => {
    const of = (art: string, color: string) => ({ artist: "A", album: "Film", album_artist: "All", art, color })
    const film = buildIndex(
      library([
        { title: "First", ...of("a.jpg", "oklch(0.3 0.08 52)") },
        { title: "Saved twice", ...of("b.jpg", "oklch(0.3 0.08 55)") },
        { title: "Another", ...of("c.jpg", "oklch(0.35 0.08 320)") },
      ]),
    )
    const [first, twice, another] = film.columns.id.map((id) => coverNameOf(film, id))
    expect(first).toBe(film.coverKey[0])
    expect(twice).toBe(first)
    expect(another).not.toBe(first)
    expect(coverNameOf(film, 99)).toBeUndefined()
  })
})

describe("coverSongOf", () => {
  it("is the song that stands for the cover", () => {
    expect(coverSongOf(index, wall.covers[0])).toMatchObject({ id: 1, album: "Both", album_art_path: "a.jpg" })
  })
})

describe("duration", () => {
  it("is written as the prototype writes it", () => {
    expect([duration(59), duration(3599), duration(81_780)]).toEqual(["1 min", "1 h 0 min", "22 h 43 min"])
  })
})
