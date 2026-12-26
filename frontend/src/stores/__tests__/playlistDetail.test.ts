import { beforeEach, describe, expect, it, vi } from "vitest"
import { usePlaylistStore } from "../playlistStore"
import { api } from "@/lib/api"

vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), put: vi.fn().mockResolvedValue({}) } }))
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: { getState: () => ({}) } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

/** the playlists asked for, waiting for their answer */
let waiting: { id: number; answer: () => void; fail: () => void }[] = []

beforeEach(() => {
  waiting = []
  usePlaylistStore.setState({ activePlaylist: null, detailLoading: false, error: null })
  vi.mocked(api.get).mockImplementation((url: string) => {
    const id = Number(url.split("/")[2])
    return new Promise((resolve, reject) => {
      waiting.push({ id, answer: () => resolve({ data: { id, songs: [] } }), fail: () => reject(new Error("no")) })
    }) as never
  })
})

const read = (id: number) => usePlaylistStore.getState().fetchPlaylistDetail(id)
const now = () => usePlaylistStore.getState()

async function opened(id: number) {
  const done = read(id)
  waiting.at(-1)!.answer()
  await done
}

describe("opening a playlist", () => {
  it("keeps the one asked for last when an earlier answer comes late", async () => {
    const a = read(1)
    const b = read(2)
    waiting[1].answer()
    waiting[0].answer()
    await Promise.all([a, b])
    expect(now().activePlaylist?.id).toBe(2)
    expect(now().detailLoading).toBe(false)
  })

  it("says so when another playlist cannot be read, and drops the one before", async () => {
    await opened(1)
    const b = read(2)
    waiting.at(-1)!.fail()
    await b
    expect(now().activePlaylist).toBeNull()
    expect(now().error).toBe("no")
  })

  it("keeps the list in place while the same playlist is read again, as after a drag", async () => {
    await opened(1)
    const again = usePlaylistStore.getState().reorderSongs(1, [])
    await Promise.resolve()
    expect(now().detailLoading).toBe(false)
    waiting.at(-1)!.answer()
    await again
    void read(2)
    expect(now().detailLoading).toBe(true)
  })

  it("is not undone by a change to the playlist left behind", async () => {
    await opened(1)
    const b = read(2)
    const reorder = usePlaylistStore.getState().reorderSongs(1, [])
    await Promise.resolve()
    await Promise.resolve()
    waiting.forEach((w) => w.answer())
    await Promise.all([b, reorder])
    expect(now().activePlaylist?.id).toBe(2)
  })
})
