import { describe, expect, it } from "vitest"
import { exampleQueries } from "../exampleQueries"

const songs = [
  { artist: "Bach", year: 1721 },
  { artist: "Frédéric Chopin", year: 1839 },
  { artist: "Frédéric Chopin", year: 1836 },
  { artist: "Satie", year: 1888 },
]

describe("exampleQueries", () => {
  it("makes one from a tag, one from the most heard artist and one from a decade of the library", () => {
    expect(exampleQueries(["long drive", "calm"], songs)).toEqual([
      '"long drive" OR calm',
      'artist:"Frédéric Chopin"',
      "year:1830..1839",
    ])
  })

  it("takes further artists where there are no tags or years", () => {
    expect(exampleQueries([], [{ artist: "Bach" }, { artist: "Bach" }, { artist: "Satie" }])).toEqual(["artist:Bach", "artist:Satie"])
  })

  it("leaves out what a query cannot say, and says nothing for an empty library", () => {
    expect(exampleQueries(['12" mixes'], [{ artist: "" }])).toEqual([])
  })
})
