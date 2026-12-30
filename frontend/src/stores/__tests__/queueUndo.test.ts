/* What a press throws away of the queue can be brought back. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

const undos: { message: string; undo: () => void }[] = []
vi.mock("@/lib/toast", () => ({
  toast: { undo: (message: string, undo: () => void) => undos.push({ message, undo }) },
}))

let saved: Record<string, string> = {}
beforeEach(() => {
  vi.resetModules()
  undos.length = 0
  saved = {}
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => saved[k] ?? null,
    setItem: (k: string, v: string) => void (saved[k] = v),
    removeItem: (k: string) => void delete saved[k],
  })
})
afterEach(() => vi.unstubAllGlobals())

const [a, b, c, d, x, y] = [1, 2, 3, 4, 8, 9].map((id) => ({ id, duration: id * 10, file_path: `/${id}`, source: "local" }) as Song)

async function store() {
  const { usePlayerStore } = await import("../playerStore")
  return usePlayerStore
}
const ids = (songs: Song[]) => songs.map((s) => s.id)

describe("a press that replaces the queue", () => {
  it("says nothing about a queue nobody touched", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b, c])
    s.getState().playSong(x, [x, y])
    expect(undos).toEqual([])
  })

  it.each([
    ["added at the end", (s: Awaited<ReturnType<typeof store>>) => s.getState().addToQueue(d)],
    ["put next", (s: Awaited<ReturnType<typeof store>>) => s.getState().playNext(d)],
    ["moved", (s: Awaited<ReturnType<typeof store>>) => s.getState().reorderQueue(2, 1)],
  ])("offers Undo when a song was %s", async (_, touch) => {
    const s = await store()
    s.getState().playSong(a, [a, b, c])
    touch(s)
    s.getState().playSong(x, [x, y])
    expect(undos.map((u) => u.message)).toEqual(["Queue replaced"])
  })

  it("brings the queue back around the song that plays", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b, c], 7)
    s.getState().next()
    s.getState().playNext(d)
    s.getState().playSong(x, [x, y])
    const starts = s.getState().songStarts
    const playing = s.getState().currentSong
    undos[0].undo()
    expect(ids(s.getState().queue)).toEqual([1, 2, 8, 4, 3])
    expect(s.getState()).toMatchObject({ queueIndex: 2, queuePlaylistId: 7, songStarts: starts, isPlaying: true })
    expect(s.getState().currentSong).toBe(playing)
    // the marks are back too
    s.getState().playSong(y, [y])
    expect(undos).toHaveLength(2)
  })

  it("does not put a song in twice that the old queue has next", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b])
    s.getState().addToQueue(c)
    s.getState().playSong(b, [b, x])
    undos[0].undo()
    expect(ids(s.getState().queue)).toEqual([1, 2, 3])
    expect(s.getState().queueIndex).toBe(1)
  })

  it("is quiet when the same queue is pressed again, and keeps the marks", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b])
    s.getState().addToQueue(c)
    s.getState().playSong(b, s.getState().queue)
    expect(undos).toEqual([])
    s.getState().playSong(x, [x])
    expect(undos).toHaveLength(1)
  })

  it("remembers the marks over a restart", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b])
    s.getState().addToQueue(c)
    s.setState({ currentSong: null, queue: [], queueByHand: [] })
    s.getState().restoreQueue([a, b, c])
    s.getState().playSong(x, [x])
    expect(undos).toHaveLength(1)
  })
})

describe("clearing the queue", () => {
  it("can be undone, with the song that plays still in its place", async () => {
    const s = await store()
    s.getState().playSong(b, [a, b, c])
    s.getState().toggleShuffle()
    const before = s.getState()
    s.getState().clearQueue()
    expect(undos.map((u) => u.message)).toEqual(["Queue cleared"])
    undos[0].undo()
    expect(s.getState().queue).toEqual(before.queue)
    expect(s.getState().originalQueue).toEqual(before.originalQueue)
    expect(s.getState()).toMatchObject({ queueIndex: before.queueIndex, isShuffled: true })
    expect(s.getState().currentSong).toBe(before.currentSong)
  })

  it("says nothing when there was nothing to clear", async () => {
    const s = await store()
    s.getState().playSong(a, [a])
    s.getState().clearQueue()
    expect(undos).toEqual([])
  })
})

describe("taking one song out of the queue", () => {
  it("puts it back where it was", async () => {
    const s = await store()
    s.getState().playSong(b, [a, b, c, d])
    s.getState().removeFromQueue(2)
    s.getState().removeFromQueue(0)
    expect(undos.map((u) => u.message)).toEqual(["Removed from the queue", "Removed from the queue"])
    undos[0].undo()
    undos[1].undo()
    expect(ids(s.getState().queue)).toEqual([1, 2, 3, 4])
    expect(s.getState().queueIndex).toBe(1)
  })

  it("keeps the place of the song that plays when a queue holds a song twice", async () => {
    const s = await store()
    s.getState().playSong(b, [a, b, a, c])
    s.getState().removeFromQueue(2)
    undos[0].undo()
    expect(ids(s.getState().queue)).toEqual([1, 2, 1, 3])
    expect(s.getState().queueIndex).toBe(1)
  })

  it("keeps it for good when shuffle was switched on before Undo", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b, c, d])
    s.getState().removeFromQueue(2)
    s.getState().toggleShuffle()
    const playing = s.getState().currentSong
    undos[0].undo()
    expect(ids(s.getState().queue).sort()).toEqual([1, 2, 3, 4])
    expect(s.getState().queue[s.getState().queueIndex]).toBe(playing)
    s.getState().toggleShuffle()
    expect(ids(s.getState().queue)).toEqual([1, 2, 3, 4])
  })

  it("puts it back in the list's order when shuffle was switched off before Undo", async () => {
    const s = await store()
    s.setState({ currentSong: d, queue: [d, b, c, a], queueIndex: 0, isShuffled: true, originalQueue: [a, b, c, d] })
    s.getState().removeFromQueue(1)
    s.getState().toggleShuffle()
    undos[0].undo()
    expect(ids(s.getState().queue)).toEqual([1, 2, 3, 4])
    expect(s.getState()).toMatchObject({ queueIndex: 3, originalQueue: [] })
  })

  it("leaves a queue that came after alone", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b, c])
    s.getState().removeFromQueue(2)
    s.getState().playSong(x, [x, y])
    undos[0].undo()
    expect(ids(s.getState().queue)).toEqual([8, 9])
  })

  it("says nothing when the app takes out a deleted song", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b])
    s.getState().removeFromQueue(1, { quiet: true })
    expect(undos).toEqual([])
  })
})
