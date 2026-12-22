import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

const songs = [1, 2, 3].map((id) => ({ id, duration: id * 10, file_path: `/${id}`, source: "local" }) as Song)

describe("jumpTo", () => {
  it("plays that entry and leaves the queue and shuffle as they are", async () => {
    const { usePlayerStore } = await import("../playerStore")
    usePlayerStore.getState().playSong(songs[0], songs)
    usePlayerStore.setState({ isShuffled: true, originalQueue: [...songs].reverse(), seek: 5, isPlaying: false })
    usePlayerStore.getState().jumpTo(2)
    const s = usePlayerStore.getState()
    expect(s.currentSong?.id).toBe(3)
    expect([s.queueIndex, s.seek, s.duration, s.isPlaying]).toEqual([2, 0, 30, true])
    expect(s.isShuffled).toBe(true)
    expect(s.originalQueue).toHaveLength(3)
    expect(s.queueHistory.map((x) => x.id)).toEqual([1])
  })

  it("starts the song again when the entry is another copy of the current one", async () => {
    const { usePlayerStore } = await import("../playerStore")
    usePlayerStore.getState().playSong(songs[0], [songs[0], songs[0], songs[1]])
    const before = usePlayerStore.getState().songStarts
    usePlayerStore.getState().jumpTo(1)
    expect(usePlayerStore.getState().queueIndex).toBe(1)
    expect(usePlayerStore.getState().songStarts).toBe(before + 1)
    usePlayerStore.getState().jumpTo(2)
    expect(usePlayerStore.getState().songStarts).toBe(before + 1)
  })

  it("ignores an entry that is not there", async () => {
    const { usePlayerStore } = await import("../playerStore")
    usePlayerStore.getState().playSong(songs[0], songs)
    usePlayerStore.getState().jumpTo(9)
    expect(usePlayerStore.getState().currentSong?.id).toBe(1)
  })
})
