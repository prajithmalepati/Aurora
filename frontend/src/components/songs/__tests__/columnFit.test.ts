import { describe, expect, it } from "vitest"
import { columnsWithoutRoom } from "../columnFit"
import type { ColumnId } from "../columns"

const WIDTHS: Record<ColumnId, number> = {
  index: 48, title: 200, type: 64, duration: 96, artist: 160, album: 160,
  year: 64, genre: 120, plays: 64, last_played: 104, tags: 200,
}
const columns = (...ids: ColumnId[]) => ids.map((id) => ({ id, width: WIDTHS[id] }))
const usual = columns("index", "title", "type", "duration", "artist", "album", "tags") // 928

describe("columnsWithoutRoom", () => {
  it("keeps every column while there is room, to the pixel", () => {
    expect(columnsWithoutRoom(usual, 928)).toEqual([])
    expect(columnsWithoutRoom(usual, 927)).toEqual(["type"])
  })
  it("lets Type, Album, Artist and Tags step back in that order", () => {
    expect(columnsWithoutRoom(usual, 864)).toEqual(["type"])
    expect(columnsWithoutRoom(usual, 863)).toEqual(["type", "album"])
    expect(columnsWithoutRoom(usual, 703)).toEqual(["type", "album", "artist"])
    expect(columnsWithoutRoom(usual, 543)).toEqual(["type", "album", "artist", "tags"])
  })
  it("then takes the others from the right, in the user's order", () => {
    const chosen = columns("index", "title", "plays", "duration", "year", "genre", "tags")
    expect(columnsWithoutRoom(chosen, 344 + 64 + 64)).toEqual(["tags", "genre"])
    expect(columnsWithoutRoom(chosen, 344 + 64)).toEqual(["tags", "genre", "year"])
  })
  it("never takes the number, the title or the duration", () => {
    expect(columnsWithoutRoom(usual, 100)).toEqual(["type", "album", "artist", "tags"])
  })
})
