import { describe, expect, it } from "vitest"
import { emptyPlace, type Place } from "../emptyPlace"

const ALL: Place[] = [
  { kind: "search", query: "zz" },
  { kind: "source" },
  { kind: "library" },
  { kind: "recent" },
  { kind: "playlist" },
  { kind: "smart" },
  { kind: "folder", inside: true },
  { kind: "folder", inside: false },
  { kind: "no-folders" },
  { kind: "history" },
  { kind: "albums" },
  { kind: "queue" },
  { kind: "mix" },
  { kind: "query" },
  { kind: "genre" },
  { kind: "offline", name: "Audius" },
  { kind: "discover-off" },
  { kind: "unreadable", what: "history" },
]

describe("emptyPlace", () => {
  it("says what it is and what to do, in two sentences", () => {
    for (const place of ALL) {
      const { title, hint } = emptyPlace(place)
      expect(title, place.kind).toMatch(/\.$/)
      expect(hint, place.kind).toMatch(/\.$/)
    }
  })

  it("names what was searched for", () => {
    expect(emptyPlace({ kind: "search", query: " zz " }).title).toBe("Nothing matches “zz”.")
  })

  it("offers the subfolders only where songs lie further down", () => {
    expect(emptyPlace({ kind: "folder", inside: true }).action).toBe("Show subfolders")
    expect(emptyPlace({ kind: "folder", inside: false }).action).toBeUndefined()
  })
})
