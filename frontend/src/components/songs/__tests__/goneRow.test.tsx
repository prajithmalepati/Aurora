import { afterEach, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import { SongRow } from "../SongRow"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
afterEach(takeDown)

it("a song that is gone does not play, but can be ticked to take it out", async () => {
  const actions = { play: vi.fn(() => true), toggleSelect: vi.fn() }
  const gone = { id: 7, title: "Gone", artist: "A", file_path: "/7", source: "local", missing: true, tags: [], playlists: [] } as unknown as Song
  const row = async (selectMode: boolean) => {
    const table = await draw(<SongRow song={gone} index={0} visibleColumns={[]} selectMode={selectMode} actions={actions as never} />)
    const tr = table.all((props) => props["data-song-id"] === 7)[0] as Record<string, (e: unknown) => void>
    await act(async () => tr.onClick({}))
  }
  await row(false)
  expect(actions.play).not.toHaveBeenCalled()
  expect(actions.toggleSelect).not.toHaveBeenCalled()
  await row(true)
  expect(actions.play).not.toHaveBeenCalled()
  expect(actions.toggleSelect).toHaveBeenCalledOnce()
})
