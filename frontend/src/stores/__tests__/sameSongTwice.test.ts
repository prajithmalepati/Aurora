/* One song in two places of the queue. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

const [a, b, c] = [1, 2, 3].map((id) => ({ id, duration: id * 10, file_path: `/${id}`, source: "local" }) as Song)
const gone = { id: 9, source: "local" } as Song

async function store() {
  const { usePlayerStore } = await import("../playerStore")
  return usePlayerStore
}

describe("previous", () => {
  const back = async (queue: Song[], at: number) => {
    const s = await store()
    s.getState().playSong(a, queue)
    s.setState({ currentSong: queue[at], queueIndex: at, queueHistory: [a], seek: 0 })
    s.getState().previous()
    return s.getState().queueIndex
  }

  it("goes to the copy just before the current place", async () => {
    expect(await back([a, b, a, c, a], 3)).toBe(2)
  })

  it("goes to the copy just after it when none stands before", async () => {
    expect(await back([b, c, a, b, a], 1)).toBe(2)
  })
})

describe("removeFromQueue", () => {
  it("starts from the beginning when the next entry is the same song", async () => {
    const s = await store()
    s.getState().playSong(a, [b, a, a, c])
    s.setState({ seek: 8 })
    const starts = s.getState().songStarts
    s.getState().removeFromQueue(1)
    expect(s.getState().songStarts).toBe(starts + 1)
    expect([s.getState().queueIndex, s.getState().seek]).toEqual([1, 0])
  })

  it("also when that leaves one entry, or the copy stands before", async () => {
    const s = await store()
    s.getState().playSong(a, [a, a])
    s.getState().removeFromQueue(0)
    expect(s.getState().songStarts).toBe(1)
    s.getState().playSong(b, [a, a, b])
    s.getState().jumpTo(1)
    s.getState().removeFromQueue(2)
    s.getState().removeFromQueue(1)
    expect([s.getState().queueIndex, s.getState().songStarts]).toEqual([0, 2])
  })

  it("counts nothing when another song follows", async () => {
    const s = await store()
    s.getState().playSong(a, [a, b])
    s.getState().removeFromQueue(0)
    expect(s.getState().songStarts).toBe(0)
  })
})

describe("playSong with a place", () => {
  it("takes that copy, counted in the queue as it was passed", async () => {
    const s = await store()
    s.getState().playSong(a, [a, gone, b, a], null, 3)
    expect(s.getState().queueIndex).toBe(2)
  })

  it("starts the song again when the copy pressed is another of the current one", async () => {
    const s = await store()
    s.getState().playSong(a, [a, a, b])
    s.getState().playSong(a, [a, a, b], null, 1)
    expect([s.getState().queueIndex, s.getState().songStarts]).toEqual([1, 1])
  })

  it("ignores a place that holds another song", async () => {
    const s = await store()
    s.getState().playSong(a, [b, a, a], null, 0)
    expect(s.getState().queueIndex).toBe(1)
  })

  it("changes nothing without a place", async () => {
    const s = await store()
    s.getState().playSong(a, [a, a, b])
    s.getState().playSong(a, [b, a, a])
    expect([s.getState().queueIndex, s.getState().songStarts]).toEqual([1, 0])
  })
})
