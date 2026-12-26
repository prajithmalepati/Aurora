import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { draw, takeDown } from "@/test/miniDom"
import { SongTable } from "../SongTable"
import { useColumnStore, type ColumnContext } from "@/stores/columnStore"
import type { Song, WaitingSong } from "@/types"

const kept = vi.hoisted(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  })
  return kept
})
const list = vi.hoisted(() => ({ width: 1400 }))
vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} })
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
vi.stubGlobal("requestAnimationFrame", (draw: () => void) => (draw(), 0))
vi.stubGlobal("cancelAnimationFrame", () => {})

vi.mock("@/lib/listWindow", () => ({
  useListWindow: ({ count }: { count: number }) => ({ items: Array.from({ length: count }, (_, index) => ({ index, start: 0, end: 0 })), before: 0, after: 0, virtualizer: {} }),
}))
vi.mock("../useListWidth", () => ({ useListWidth: () => [() => {}, list.width] }))
vi.mock("../useShownRow", () => ({ useShownRow: () => {} }))
vi.mock("../ColumnPicker", () => ({ ColumnPicker: () => null }))
vi.mock("../AlbumArt", () => ({ AlbumArt: () => null }))
vi.mock("@/components/menu/MoreButton", () => ({ MoreButton: () => null }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const songs = [{ id: 1, title: "Song", artist: "Singer", album: "Record", tags: [], playlists: [] }] as unknown as Song[]
const waiting: WaitingSong = { id: 7, position: 1, title: "Gone", artist: "Other singer", album: "Old", duration: null, maybe: null }
const store = () => useColumnStore.getState()

beforeEach(() => {
  list.width = 1400
  for (const ctx of ["all-songs", "playlist", "folder", "tags", "album"] as ColumnContext[]) store().reset(ctx)
  kept.clear()
})
afterEach(takeDown)

/** The cells of each row, as text, with their width in columns. */
async function rows(more: Partial<React.ComponentProps<typeof SongTable>> = {}) {
  const page = await draw(<SongTable songs={songs} disableInfiniteScroll {...more} />)
  let found: { text: string; spans: number }[][] = []
  page.all((_, el) => {
    if (el.tagName === "TBODY") {
      found = el.childNodes.map((tr) => tr.childNodes.map((td) => ({
        text: td.textContent,
        spans: Number((td as unknown as { getAttribute: (n: string) => string | null }).getAttribute("colSpan") ?? 1),
      })))
    }
    return false
  })
  return found
}
const times = (row: { text: string }[], word: string) => row.map((c) => c.text).join("|").split(word).length - 1
const withWaiting = { columnContext: "playlist" as const, waiting: [{ row: 1, song: waiting }], waitingActions: { answer: () => {}, remove: () => {} } }

describe("a row says the artist once", () => {
  it("has no Artist column to begin with", () => {
    for (const ctx of ["all-songs", "playlist", "folder", "tags", "album"] as ColumnContext[]) {
      expect(store().getConfig(ctx).hidden, ctx).toContain("artist")
    }
  })

  it("keeps the columns of whoever has chosen them", async () => {
    kept.set("aurora-cols-all-songs", JSON.stringify({ order: ["index", "title", "duration", "artist"], hidden: [], widths: {} }))
    vi.resetModules()
    const fresh = await import("@/stores/columnStore")
    expect(fresh.useColumnStore.getState().getConfig("all-songs").hidden).not.toContain("artist")
  })

  it("under the title while there is no Artist column", async () => {
    const [row] = await rows()
    expect(row.map((c) => c.text)).toContain("SongSinger")
    expect(times(row, "Singer")).toBe(1)
  })

  it("in the column while that is shown", async () => {
    store().toggleVisible("all-songs", "artist")
    const [row] = await rows()
    expect(row.map((c) => c.text)).toContain("Song")
    expect(times(row, "Singer")).toBe(1)
  })

  it("under the title again when the column has no room", async () => {
    store().toggleVisible("all-songs", "artist")
    list.width = 500
    const [row] = await rows()
    expect(row.map((c) => c.text)).toContain("SongSinger")
  })

  it("in a waiting row too: the artist moves into the column, and the row stays as wide", async () => {
    let [, row] = await rows(withWaiting)
    expect(row.map((c) => c.text).join("|")).toContain("GoneOther singer · Old")
    const wide = row.reduce((sum, c) => sum + c.spans, 0)
    await takeDown()

    store().toggleVisible("playlist", "artist")
    ;[, row] = await rows(withWaiting)
    expect(row.map((c) => c.text)).toContain("Other singer")
    expect(times(row, "Other singer")).toBe(1)
    expect(row.reduce((sum, c) => sum + c.spans, 0)).toBe(wide + 1)
  })

  it("in a waiting row also where Artist stands before Title", async () => {
    store().toggleVisible("playlist", "artist")
    store().setOrder("playlist", ["index", "artist", "title", "duration", "type", "album", "year", "genre", "plays", "last_played", "tags"])
    const [song, row] = await rows(withWaiting)
    const at = song.findIndex((c) => c.text === "Singer")
    const start = (n: number) => row.slice(0, n).reduce((sum, c) => sum + c.spans, 0)
    expect(row.findIndex((c, i) => c.text === "Other singer" && start(i) === at)).toBeGreaterThan(-1)
    expect(row.reduce((sum, c) => sum + c.spans, 0)).toBe(song.length)
  })
})
