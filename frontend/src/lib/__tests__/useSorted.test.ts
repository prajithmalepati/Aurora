import { describe, expect, it } from "vitest"
import { sortPlaylistSongs } from "../playlistSort"
import { pressed, type Order } from "../useSorted"

const given = [
  { title: "Bee", artist: "Z", album: null, duration: 3, created_at: "2026-01-02" },
  { title: "ant", artist: "Y", album: null, duration: 1, created_at: "2026-01-03" },
  { title: "Cat", artist: "X", album: null, duration: 2, created_at: "2026-01-01" },
]
const BY_TITLE: Order = { field: "title", order: "asc" }
const titles = (list: { title: string }[]) => list.map((s) => s.title).join()

describe("a press on a heading", () => {
  const first: Order = { field: "position", order: "asc" }
  it("goes up, down, and back to how the page came", () => {
    const up = pressed(first, "artist", first)
    const down = pressed(up, "artist", first)
    expect([up, down, pressed(down, "artist", first)]).toEqual([{ field: "artist", order: "asc" }, { field: "artist", order: "desc" }, first])
  })
  it("turns a page around that came in this order", () => {
    const down = pressed(BY_TITLE, "title", BY_TITLE)
    expect(down.order).toBe("desc")
    expect(pressed(down, "title", BY_TITLE)).toEqual(BY_TITLE)
  })
})

describe("the songs in an order", () => {
  const by = (field: "position" | "title" | "created_at" | "duration", order: "asc" | "desc") => titles(sortPlaylistSongs(given, field, order))
  it("knows when each was added", () => {
    expect(by("created_at", "desc")).toBe("ant,Bee,Cat")
    expect(by("created_at", "asc")).toBe("Cat,Bee,ant")
  })
  it("leaves the list it was given alone", () => {
    expect(by("title", "asc")).toBe("ant,Bee,Cat")
    expect(by("position", "asc")).toBe("Bee,ant,Cat")
  })
})
