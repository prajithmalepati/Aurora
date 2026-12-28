import { describe, expect, it } from "vitest"
import { columnsWithoutRoom } from "../columnFit"
import type { ColumnId } from "@/lib/columns"

const WIDTHS: Record<ColumnId, number> = {
  index: 48, title: 240, type: 64, duration: 96, artist: 160, album: 160,
  year: 64, genre: 120, plays: 64, last_played: 104, tags: 200,
}
const columns = (...ids: ColumnId[]) => ids.map((id) => ({ id, width: WIDTHS[id] }))
const usual = columns("index", "title", "type", "duration", "artist", "album", "tags") // 968

describe("columnsWithoutRoom", () => {
  it("keeps every column while there is room, to the pixel", () => {
    expect(columnsWithoutRoom(usual, 968)).toEqual([])
    expect(columnsWithoutRoom(usual, 967)).toEqual(["tags"])
  })
  it("keeps them when pulled widths add up to a hair more than the room", () => {
    const pulled = usual.map((c) => (c.id === "artist" ? { ...c, width: c.width + 1e-10 } : c))
    expect(columnsWithoutRoom(pulled, 968)).toEqual([])
  })
  it("lets Tags, Type, Album and Artist step back in that order", () => {
    expect(columnsWithoutRoom(usual, 768)).toEqual(["tags"])
    expect(columnsWithoutRoom(usual, 767)).toEqual(["tags", "type"])
    expect(columnsWithoutRoom(usual, 703)).toEqual(["tags", "type", "album"])
    expect(columnsWithoutRoom(usual, 543)).toEqual(["tags", "type", "album", "artist"])
  })
  it("then takes the others from the right, in the user's order", () => {
    const chosen = columns("index", "title", "plays", "duration", "year", "genre", "tags")
    expect(columnsWithoutRoom(chosen, 384 + 64 + 64)).toEqual(["tags", "genre"])
    expect(columnsWithoutRoom(chosen, 384 + 64)).toEqual(["tags", "genre", "year"])
  })
  it("never takes the number, the title or the duration", () => {
    expect(columnsWithoutRoom(usual, 100)).toEqual(["tags", "type", "album", "artist"])
  })
})
