import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.mock("@/lib/api", () => ({ api: { delete: vi.fn().mockResolvedValue(null) } }))

const { usePlayerStore } = await import("../playerStore")
const { useSongStore } = await import("../songStore")

const [a, b, c] = [1, 2, 3].map((id) => ({ id, duration: 10, file_path: `/${id}`, source: "local" }) as Song)
const remove = (id: number) => useSongStore.getState().deleteSong(id, { quiet: true })
const player = () => usePlayerStore.getState()

describe("deleting a song from the library", () => {
  beforeEach(() => usePlayerStore.setState({ currentSong: null, queue: [], queueHistory: [], queueIndex: 0 }))

  it("takes it out of what comes next", async () => {
    player().playSong(a, [a, b, c])
    await remove(2)
    expect(player()).toMatchObject({ currentSong: { id: 1 }, isPlaying: true })
    expect(player().queue).toEqual([a, c])
  })

  it("does not play on in its second copy, nor come back with Previous", async () => {
    player().playSong(a, [a, b, a, c], null, 2)
    usePlayerStore.setState({ queueHistory: [a, b] })
    await remove(1)
    expect(player()).toMatchObject({ currentSong: { id: 3 }, queueIndex: 1 })
    expect(player().queue).toEqual([b, c])
    expect(player().queueHistory).toEqual([b])
  })
})
