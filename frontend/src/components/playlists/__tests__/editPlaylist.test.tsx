import { afterEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import { EditPlaylistDialog } from "../EditPlaylistDialog"
import type { Playlist } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const updatePlaylist = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ updatePlaylist }) } }))
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
const pass = vi.hoisted(() => ({ children }: { children: React.ReactNode }) => children)
vi.mock("@/components/ui/dialog", () => ({ Dialog: pass, DialogContent: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass }))
vi.mock("@/components/ui/button", () => ({ Button: () => null }))
vi.mock("@/components/ui/input", () => ({ Input: () => null }))

afterEach(takeDown)

describe("editing a playlist that has a color from before", () => {
  it("does not ask for one and leaves the stored one alone", async () => {
    const playlist = { id: 3, name: "Road", color: "#5eead4", emoji: "🚗", image_url: null, song_count: 0 } as unknown as Playlist
    const dialog = await draw(<EditPlaylistDialog playlist={playlist} fallback={null} onClose={() => {}} />)
    expect(dialog.text()).not.toContain("Color")
    const form = dialog.all((_, el) => el.tagName === "FORM")[0]
    await act(async () => (form.onSubmit as (e: unknown) => Promise<void>)({ preventDefault() {} }))
    expect(updatePlaylist).toHaveBeenCalledTimes(1)
    expect(updatePlaylist.mock.calls[0][1]).toMatchObject({ name: "Road", emoji: "🚗" })
    expect(updatePlaylist.mock.calls[0][1]).not.toHaveProperty("color")
  })
})
