import { describe, expect, it } from "vitest"
import { pulledWidths, type PullColumn } from "../columnPull"

// the title has 60 px to give
const columns: PullColumn[] = [
  { id: "index", width: 48, min: 40 },
  { id: "title", width: 300, min: 240 },
  { id: "type", width: 64, min: 48 },
  { id: "duration", width: 120, min: 96 },
  { id: "artist", width: 160, min: 100 },
  { id: "tags", width: 200, min: 100 },
]

describe("the line between two columns", () => {
  it("pulled left, gives the right one what the left one loses", () => {
    expect(pulledWidths(columns, "artist", -20)).toEqual({ duration: 100, artist: 180 })
  })
  it("goes on with the next one to the left when that one is at its smallest", () => {
    expect(pulledWidths(columns, "artist", -30)).toEqual({ duration: 96, type: 58, artist: 190 })
  })
  it("takes from the title last, and stops when nothing is left to give", () => {
    expect(pulledWidths(columns, "artist", -50)).toEqual({ duration: 96, type: 48, artist: 210 })
    expect(pulledWidths(columns, "artist", -900)).toEqual({ duration: 96, type: 48, artist: 160 + 24 + 16 + 60 })
  })
  it("pulled right, grows the left one by what those at its right give, the nearest first", () => {
    expect(pulledWidths(columns, "artist", 40)).toEqual({ duration: 160, artist: 120 })
    expect(pulledWidths(columns, "artist", 90)).toEqual({ duration: 210, artist: 100, tags: 170 })
    expect(pulledWidths(columns, "artist", 900)).toEqual({ duration: 280, artist: 100, tags: 100 })
  })
  it("moves right beside a column at its smallest when one further right has room", () => {
    const tight = columns.map((c) => (c.id === "artist" ? { ...c, width: c.min } : c))
    expect(pulledWidths(tight, "artist", 30)).toEqual({ duration: 150, tags: 170 })
  })
  it("beside the title changes only the right one", () => {
    expect(pulledWidths(columns, "type", 10)).toEqual({ type: 54 })
    expect(pulledWidths(columns, "type", -10)).toEqual({ type: 74 })
    expect(pulledWidths(columns, "type", -900)).toEqual({ type: 124 })
  })
  it("changes nothing where it stands, at its end, or without such a column", () => {
    expect(pulledWidths(columns, "artist", 0)).toEqual({})
    expect(pulledWidths([{ id: "title", width: 240, min: 240 }, { id: "type", width: 48, min: 48 }], "type", -9)).toEqual({})
    expect(pulledWidths(columns, "album", -9)).toEqual({})
  })
  it("never touches the number column, makes none too small, and asks the title for no more than it has", () => {
    for (const { id } of columns.slice(2)) {
      for (let moved = -300; moved <= 300; moved += 7) {
        const now = pulledWidths(columns, id, moved)
        expect(now.index).toBeUndefined()
        for (const c of columns) expect(now[c.id] ?? c.width).toBeGreaterThanOrEqual(c.min)
        // what the others gained the title lost: it has never to go under its smallest
        const grown = columns.reduce((sum, c) => sum + (now[c.id] ?? c.width) - c.width, 0)
        expect(grown).toBeLessThanOrEqual(60)
      }
    }
  })
})
