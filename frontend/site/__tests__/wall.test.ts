import { describe, expect, it } from "vitest"
import { SONGS } from "../songs"
import { fitWall, picked } from "../wall"

const room = { x: 40, y: 200, width: 1200, height: 500 }

describe("the wall of the web page", () => {
  it("shows every cover inside its room, however many there are", () => {
    for (const count of [1, 3, 14, 46]) {
      const places = fitWall(count, room)
      expect(places).toHaveLength(count)
      for (const { x, y, size } of places) {
        expect(x).toBeGreaterThanOrEqual(room.x - 0.01)
        expect(x + size).toBeLessThanOrEqual(room.x + room.width + 0.01)
        expect(y).toBeGreaterThanOrEqual(room.y - 0.01)
        expect(y + size).toBeLessThanOrEqual(room.y + room.height + 0.01)
      }
    }
    expect(fitWall(0, room)).toEqual([])
  })

  it("puts every song into exactly one kind and one time", () => {
    const parts = ["piano", "strings", "orchestra"].flatMap((kind) =>
      ["0-1799", "1800-1850", "1851-1999"].flatMap((time) => picked(SONGS, { kind, time })))
    expect(parts).toHaveLength(SONGS.length)
    expect(new Set(parts).size).toBe(SONGS.length)
  })
})
