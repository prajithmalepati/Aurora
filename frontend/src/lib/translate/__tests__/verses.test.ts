import { describe, expect, it } from "vitest"
import { englishOf, LONGEST_VERSE, textOf, versesOf } from "../verses"

describe("the verses of a song", () => {
  const all = (lines: string[]) => lines.map((l) => l !== "")
  it("end at empty lines, however many", () => {
    const lines = ["", "uno", "dos", "", "  ", "tres", ""]
    expect(versesOf(lines, all(lines).map((w, i) => w && lines[i].trim() !== ""))).toEqual([[1, 2], [5]])
  })
  it("leave out lines that stay as they are", () => {
    expect(versesOf(["uno", "la la", "dos"], [true, false, true])).toEqual([[0, 2]])
    expect(versesOf(["la la"], [false])).toEqual([])
  })
  it("are cut where nothing is between them", () => {
    const lines = Array.from({ length: LONGEST_VERSE + 2 }, (_, i) => `línea ${i}`)
    expect(versesOf(lines, all(lines)).map((v) => v.length)).toEqual([LONGEST_VERSE, 2])
  })
  it("go to the engine line by line", () => {
    expect(textOf(["紙の　舟 ", "x", "a\tb\r"], [0, 2])).toBe("紙の 舟\na b")
  })
})

describe("the English of a verse", () => {
  it("has a line for each line", () => {
    expect(englishOf("uno\ndos", "One\n two \n")).toEqual(["One", "two"])
  })
  it("is left out when the lines do not match", () => {
    expect(englishOf("uno\ndos", "One, two")).toEqual([null, null])
    expect(englishOf("uno", "One\ntwo")).toEqual([null])
  })
  it("is left out for a line that came back empty or as it was", () => {
    expect(englishOf("uno\n¡Taxi!\ndos", "One\ntaxi\n")).toEqual([null, null, null])
    expect(englishOf("uno\n¡Taxi!\ndos", "One\ntaxi\ntwo")).toEqual(["One", null, "two"])
  })
})
