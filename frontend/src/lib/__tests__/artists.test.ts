import { describe, expect, it } from "vitest"
import { artistKeys, artistsOf } from "../artists"

describe("the artists of a credit", () => {
  it.each([
    ["S. P. Balasubrahmanyam, K. S. Chithra", ["S. P. Balasubrahmanyam", "K. S. Chithra"]],
    ["Ava; Ben / Cleo", ["Ava", "Ben", "Cleo"]],
    ["Ava feat. Ben, Cleo", ["Ava", "Ben", "Cleo"]],
    ["Ava (ft. Ben)", ["Ava", "Ben"]],
    ["AC/DC", ["AC/DC"]],
    ["Ava, Tyler, The Creator", ["Ava", "Tyler, The Creator"]],
    ["Earth, Wind & Fire", ["Earth, Wind & Fire"]],
    ["Simon & Garfunkel", ["Simon & Garfunkel"]],
    ["10,000 Maniacs; Ava", ["10,000 Maniacs", "Ava"]],
    ["Axwell /\\ Ingrosso", ["Axwell /\\ Ingrosso"]],
  ])("%s", (credit, names) => expect(artistsOf([credit])).toEqual([names]))

  it("takes two people apart once one of them is heard alone", () => {
    expect(artistsOf(["Ava & Ben", "Ava", "Cleo & Dan", "Ava & The Waves", null])).toEqual([["Ava", "Ben"], ["Ava"], ["Cleo & Dan"], ["Ava & The Waves"], []])
  })

  it("is asked for by every name it may have in Mix", () => {
    expect(artistKeys("A. R. Rahman & Ben")).toEqual(["arrahman&ben", "arrahman", "ben"])
  })
})
