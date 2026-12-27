import { afterEach, describe, expect, it, vi } from "vitest"
import { draw, act, takeDown } from "@/test/miniDom"
import { SongTable } from "../SongTable"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))

/** the end of the list comes into view */
let seen: () => void
vi.stubGlobal("IntersectionObserver", class {
  constructor(told: (entries: { isIntersecting: boolean }[]) => void) {
    seen = () => told([{ isIntersecting: true }])
  }
  observe() {}
  disconnect() {}
})

vi.mock("../SongRow", () => ({ SongRow: () => null }))
vi.mock("@/lib/listWindow", () => ({
  useListWindow: () => ({ items: [], before: 0, after: 0, virtualizer: {}, scroller: {} }),
}))
vi.mock("../useListWidth", () => ({ useListWidth: () => [() => {}, null] }))
vi.mock("../useShownRow", () => ({ useShownRow: () => {} }))
vi.mock("../ColumnPicker", () => ({ ColumnPicker: () => null }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

afterEach(takeDown)

const songs = (n: number) => Array.from({ length: n }, (_, id) => ({ id, tags: [], playlists: [] }) as unknown as Song)

describe("the end of a long list", () => {
  it("does not ask again by itself for a page that failed", async () => {
    const fetchMore = vi.fn()
    useSongStore.setState({ songs: songs(2), hasMore: true, totalCount: 4, loading: false, fetchMore })
    await draw(<SongTable songs={useSongStore.getState().songs} />)
    // the line that says it is loading comes and goes, and the end with it
    await act(async () => seen())
    await act(async () => seen())
    expect(fetchMore).toHaveBeenCalledTimes(1)
    await act(async () => useSongStore.setState({ songs: songs(4) }))
    await act(async () => seen())
    expect(fetchMore).toHaveBeenCalledTimes(2)
  })
})
