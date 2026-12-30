import { beforeEach, describe, expect, it, vi } from "vitest"
import { ALL_COLUMN_IDS, FIXED_COLUMN_IDS } from "@/components/songs/columns"

const kept = vi.hoisted(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  })
  return kept
})

import { useColumnStore, type ColumnContext } from "../columnStore"

const store = useColumnStore.getState
const CONTEXTS = Object.keys(store().configs) as ColumnContext[]
/** What SongTable draws, in its order. */
const drawn = (ctx: ColumnContext) => {
  const { order, hidden } = store().getConfig(ctx)
  return order.filter((id) => !hidden.includes(id))
}

beforeEach(() => {
  for (const ctx of CONTEXTS) store().reset(ctx)
  kept.clear()
})

describe("columns that are ticked", () => {
  for (const ctx of CONTEXTS) {
    it(`are drawn: ${ctx}`, () => {
      for (const id of ALL_COLUMN_IDS.filter((id) => !FIXED_COLUMN_IDS.includes(id))) {
        if (drawn(ctx).includes(id)) store().toggleVisible(ctx, id)
        expect(drawn(ctx), `${id} unticked`).not.toContain(id)
        store().toggleVisible(ctx, id)
        expect(drawn(ctx), `${id} ticked`).toContain(id)
      }
      expect([...drawn(ctx)].sort()).toEqual([...ALL_COLUMN_IDS].sort())
    })
  }

  it("stand in a playlist where they stand in All Songs", () => {
    for (const id of ["type", "artist", "album"] as const) store().toggleVisible("playlist", id)
    expect(drawn("playlist")).toEqual(["index", "title", "type", "duration", "artist", "album", "tags"])
  })
})
