import { afterEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Song } from "@/types"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
})
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), undo: vi.fn() } }))
vi.mock("@/components/layout/SidePanel", () => ({ SidePanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/components/songs/AlbumArt", () => ({ AlbumArt: () => null }))
vi.mock("motion/react-sync", () => ({
  motion: { div: ({ children }: { children: React.ReactNode }) => <div>{children}</div>, span: () => null },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}))

import { usePlayerStore } from "@/stores/playerStore"
import { QueuePanel } from "../QueuePanel"

afterEach(takeDown)

const song = (id: number) => ({ id, title: `T${id}`, artist: "A", duration: 61, tags: [], playlists: [] }) as unknown as Song

describe("the queue's history", () => {
  it("ends its lengths where the playing song ends its own: the dots take their place", async () => {
    usePlayerStore.setState({ currentSong: song(1), queue: [song(1)], queueIndex: 0, queueHistory: [song(2)] })
    const page = await draw(<QueuePanel open onClose={() => {}} />)
    await act(async () => (page.button("History · 1")!.onClick as () => void)())

    const lengths = page.all((props) => String(props.className).includes("tabular-nums flex-shrink-0 min-w-10"))
    expect(lengths).toHaveLength(2)
    for (const length of lengths) expect(length.className).toContain("group-hover:invisible group-focus-within:invisible group-data-menu-open:invisible")
    for (const id of [1, 2]) expect(page.button(`More for T${id}`)!.className).toContain("absolute right-1")
    const row = page.all((props) => props.role === "button" && String(props.className).includes("has-more"))[0]
    expect(String(row.className).split(" ")).toEqual(expect.arrayContaining(["group", "relative"]))
  })
})
