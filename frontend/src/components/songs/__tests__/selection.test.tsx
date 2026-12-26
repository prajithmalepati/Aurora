import { describe, expect, it, vi } from "vitest"
import { draw, act } from "@/test/miniDom"
import { SongTable } from "../SongTable"
import type { RowActions } from "../SongRow"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} })
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))

// a row is its tick, and every row is drawn
vi.mock("../SongRow", () => ({
  SongRow: ({ song, actions }: { song: Song; actions: RowActions }) => (
    <tr><td><button onClick={(e) => actions.toggleSelect(song.id, e.shiftKey)}>{song.title}</button></td></tr>
  ),
}))
vi.mock("@/lib/listWindow", () => ({
  useListWindow: ({ count }: { count: number }) => ({
    items: Array.from({ length: count }, (_, index) => ({ index })), before: 0, after: 0, virtualizer: {},
  }),
}))
vi.mock("../useListWidth", () => ({ useListWidth: () => [() => {}, null] }))
vi.mock("../useShownRow", () => ({ useShownRow: () => {} }))
vi.mock("../ColumnPicker", () => ({ ColumnPicker: () => null }))
vi.mock("@/components/menu/MoreButton", () => ({ MoreButton: () => null }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const songs = [1, 2, 3, 4, 5, 6].map((id) => ({ id, title: `Song ${id}`, tags: [], playlists: [] }) as unknown as Song)

async function ticking() {
  const table = await draw(<SongTable songs={songs} disableInfiniteScroll />)
  await table.press("Select")
  return table
}

describe("ticking songs", () => {
  it("ticks everything between the last tick and a Shift-tick", async () => {
    const table = await ticking()
    await table.press("Song 2")
    await table.press("Song 5", { shiftKey: true })
    expect(table.text()).toContain("4 selected")
  })

  it("forgets songs that left the list, and ticks one when the last tick is among them", async () => {
    const table = await ticking()
    await table.press("Song 1")
    await table.press("Song 6")
    await table.again(<SongTable songs={songs.slice(0, 4)} disableInfiniteScroll />)
    expect(table.text()).toContain("1 selected")
    await act(async () => {})
    await table.press("Song 2", { shiftKey: true })
    expect(table.text()).toContain("2 selected")
  })
})

describe("the box in the head", () => {
  const box = async (table: Awaited<ReturnType<typeof ticking>>) =>
    table.all((props) => props.role === "checkbox")[0]

  it("says that it ticks the loaded songs when there are more", async () => {
    useSongStore.setState({ hasMore: true, totalCount: 352 })
    const table = await draw(<SongTable songs={songs} />)
    await table.press("Select")
    expect(await box(table)).toMatchObject({ "aria-label": "Select the 6 loaded songs", title: "Select the 6 loaded songs" })
  })

  it("says all songs when they are all there", async () => {
    expect(await box(await ticking())).toMatchObject({ "aria-label": "Select all songs" })
  })
})
