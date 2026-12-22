import { describe, expect, it } from "vitest"
import { buildIndex } from "../index"
import { emptyState, runMix } from "../model"
import { coverSongOf, duration, labelOf } from "../wall"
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
