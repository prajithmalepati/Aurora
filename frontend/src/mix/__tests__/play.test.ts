import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

const post = vi.fn()
const error = vi.fn()
vi.mock("@/lib/api", () => ({ api: { post: (...args: unknown[]) => post(...args), get: vi.fn() } }))
vi.mock("@/lib/toast", () => ({ toast: { error: (m: string) => error(m), success: vi.fn() } }))

beforeEach(() => {
  vi.resetModules()
  post.mockReset()
  error.mockReset()
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

const song = (id: number, extra: Partial<Song> = {}) =>
  ({ id, duration: 10, file_path: `/${id}`, source: "local", ...extra }) as Song
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
/** answers in an order of its own, as a database may */
const serve = (make: (id: number) => Song = song) =>
  post.mockImplementation(async (_path: string, { ids }: { ids: number[] }) => ({ data: [...ids].reverse().map(make) }))

async function load() {
  const { playMix, BATCH, FIRST_BATCH } = await import("../play")
  const { usePlayerStore } = await import("@/stores/playerStore")
  const queue = () => usePlayerStore.getState().queue.map((s) => s.id)
  return { playMix, BATCH, FIRST_BATCH, store: usePlayerStore, queue }
}

describe("playMix", () => {
  it("starts with the pressed song and ends with the whole mix in order", async () => {
    const { playMix, store, queue, BATCH } = await load()
    serve()
    const ids = range(12_000)
    await playMix(ids, 7000)
    expect(store.getState().currentSong?.id).toBe(7001)
    expect(store.getState().queueIndex).toBe(7000)
    expect(queue()).toEqual(ids)
    expect(Math.max(...post.mock.calls.map((c) => (c[1] as { ids: number[] }).ids.length))).toBeLessThanOrEqual(BATCH)
  })

  it("does not wait for the rest before it plays", async () => {
    const { playMix, store, FIRST_BATCH } = await load()
    serve()
    const answer = post.getMockImplementation()!
    post.mockImplementationOnce(answer).mockImplementation(() => new Promise(() => {}))
    void playMix(range(1000), 0)
    await vi.waitFor(() => expect(store.getState().isPlaying).toBe(true))
    expect(store.getState().queue).toHaveLength(FIRST_BATCH)
  })

  it("leaves out songs that cannot play, wherever the first one that can is", async () => {
    const { playMix, store, queue } = await load()
    serve((id) => song(id, id === 3 ? {} : { file_path: undefined }))
    await playMix(range(400), 250)
    expect(store.getState().currentSong?.id).toBe(3)
    expect(queue()).toEqual([3])
  })

  it("says so when nothing can play", async () => {
    const { playMix, store } = await load()
    serve((id) => song(id, { file_path: undefined }))
    await playMix(range(5))
    expect(store.getState().currentSong).toBeNull()
    expect(error).toHaveBeenCalledWith("No playable songs in this mix")
  })

  it("drops an older load when a mix is started again", async () => {
    const { playMix, queue } = await load()
    serve()
    const older = playMix(range(9000), 0)
    const newer = playMix([9001, 9002], 0)
    await Promise.all([older, newer])
    expect(queue()).toEqual([9001, 9002])
  })

  it("adds nothing to a queue that something else has replaced", async () => {
    const { playMix, store, queue } = await load()
    serve()
    const answer = post.getMockImplementation()!
    post.mockImplementationOnce(answer).mockImplementation(async (path: string, body: { ids: number[] }) => {
      store.getState().playSong(song(50_000))
      return answer(path, body)
    })
    await playMix(range(1000), 0)
    expect(queue()).toEqual([50_000])
  })
})

describe("extendQueue", () => {
  it("keeps the current song current", async () => {
    const { store, queue } = await load()
    store.getState().playSong(song(2), [song(2), song(3)])
    store.getState().extendQueue([song(1)], [song(4)])
    expect(queue()).toEqual([1, 2, 3, 4])
    expect(store.getState().queueIndex).toBe(1)
  })

  it("mixes late songs in behind a shuffled queue, and keeps their order for later", async () => {
    const { store, queue } = await load()
    store.getState().playSong(song(3), [song(3), song(4)])
    store.getState().toggleShuffle()
    const before = queue()
    store.getState().extendQueue([song(1), song(2)], [song(5)])
    expect(queue().slice(0, 2)).toEqual(before)
    expect(queue().slice(2).sort()).toEqual([1, 2, 5])
    expect(store.getState().originalQueue.map((s) => s.id)).toEqual([1, 2, 3, 4, 5])
  })

  it("has a new queueSeq only when the queue is replaced or emptied", async () => {
    const { store } = await load()
    const seq = () => store.getState().queueSeq
    store.getState().playSong(song(1), [song(1), song(2)])
    const first = seq()
    store.getState().next()
    store.getState().addToQueue(song(3))
    expect(seq()).toBe(first)
    store.getState().clearQueue()
    expect(seq()).toBeGreaterThan(first)
  })
})
