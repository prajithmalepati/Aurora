import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import { SongTable } from "../SongTable"
import { useColumnStore } from "@/stores/columnStore"
import type { Song } from "@/types"

const setItem = vi.hoisted(() => {
  const setItem = vi.fn()
  vi.stubGlobal("localStorage", { getItem: () => null, setItem, removeItem: () => {} })
  return setItem
})
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} })
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
vi.stubGlobal("requestAnimationFrame", (draw: () => void) => (draw(), 0))
vi.stubGlobal("cancelAnimationFrame", () => {})

vi.mock("../SongRow", () => ({ SongRow: () => null }))
vi.mock("@/lib/listWindow", () => ({
  useListWindow: () => ({ items: [], before: 0, after: 0, virtualizer: {} }),
}))
// 1000 px: the columns of All Songs need 968, so the title can give 32
vi.mock("../useListWidth", () => ({ useListWidth: () => [() => {}, 1000] }))
vi.mock("../useShownRow", () => ({ useShownRow: () => {} }))
vi.mock("../ColumnPicker", () => ({ ColumnPicker: () => null }))
vi.mock("@/components/menu/MoreButton", () => ({ MoreButton: () => null }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const songs = [{ id: 1, title: "Song", tags: [], playlists: [] }] as unknown as Song[]
const kept = () => useColumnStore.getState().getConfig("all-songs").widths
const writes = () => setItem.mock.calls.filter(([key]) => key === "aurora-cols-all-songs").length

beforeEach(() => {
  useColumnStore.getState().reset("all-songs")
  useColumnStore.getState().toggleVisible("all-songs", "artist")
  setItem.mockClear()
})
afterEach(takeDown)

async function lines() {
  const table = await draw(<SongTable songs={songs} disableInfiniteScroll />)
  const line = (label: string) => table.all((props) => props["aria-label"] === `Width of ${label}`)[0]
  const call = (label: string, handler: string, event: object) => act(async () => (line(label)[handler] as (e: unknown) => void)({
    preventDefault() {}, stopPropagation() {}, currentTarget: { setPointerCapture() {} }, button: 0, isPrimary: true, pointerId: 1, ...event,
  }))
  const width = (label: string) => line(label)["aria-valuenow"]
  return { line, call, width }
}

describe("the line between two columns", () => {
  it("moves the room between them, and is written once, at release", async () => {
    const { line, call, width } = await lines()
    await call("Artist", "onPointerDown", { clientX: 500 })
    for (const clientX of [510, 530, 540]) await call("Artist", "onPointerMove", { clientX })
    expect([width("Type"), width("Duration"), width("Artist"), width("Album")]).toEqual([64, 136, 120, 160])
    expect(writes()).toBe(0)
    await call("Artist", "onPointerUp", { clientX: 540 })
    expect(kept()).toEqual({ duration: 136, artist: 120 })
    expect(writes()).toBe(1)
    // 40 of Duration, 16 of Type and 32 of the title
    expect(line("Artist")["aria-valuemax"]).toBe(120 + 40 + 16 + 32)
  })

  it("keeps nothing of a pull that is called off", async () => {
    const { call, width } = await lines()
    await call("Artist", "onPointerDown", { clientX: 500 })
    await call("Artist", "onPointerMove", { clientX: 460 })
    expect([width("Type"), width("Duration"), width("Artist")]).toEqual([48, 96, 184 + 16])
    await call("Artist", "onPointerUp", { clientX: 500 })
    expect([width("Type"), width("Duration"), width("Artist")]).toEqual([64, 96, 160])
    expect(writes()).toBe(0)
  })

  it("moves with the arrows, and a double click gives the right column its usual width", async () => {
    const { call } = await lines()
    await call("Artist", "onKeyDown", { key: "ArrowRight" })
    expect(kept()).toEqual({ duration: 112, artist: 144 })
    await call("Artist", "onDoubleClick", {})
    expect(kept()).toEqual({ duration: 96, artist: 160 })
  })
})
