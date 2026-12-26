import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

const post = vi.fn()
const error = vi.fn()
const get = vi.fn()
vi.mock("@/lib/api", () => ({ api: { post: (...args: unknown[]) => post(...args), get: (...args: unknown[]) => get(...args) } }))
vi.mock("@/lib/toast", () => ({ toast: { error: (m: string) => error(m), success: vi.fn(), undo: vi.fn() } }))

beforeEach(() => {
  vi.resetModules()
  post.mockReset()
  error.mockReset()
  get.mockReset()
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
  const { playMix, playAlbums, playAllSongs, playHistory, BATCH, FIRST_BATCH } = await import("../play")
  const { usePlayerStore } = await import("@/stores/playerStore")
  const queue = () => usePlayerStore.getState().queue.map((s) => s.id)
  return { playMix, playAlbums, playAllSongs, playHistory, BATCH, FIRST_BATCH, store: usePlayerStore, queue }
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

describe("playAllSongs", () => {
  const params = { search: "a & b", source: "addon:x", sort: "artist", order: "desc" } as const
  const list = (ids: number[]) => get.mockResolvedValue({ data: ids })
  const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b)

  it("asks for the ids of the list the screen shows", async () => {
    const { playAllSongs } = await load()
    serve()
    list([1])
    await playAllSongs(params)
    const [path, query] = (get.mock.calls[0][0] as string).split("?")
    expect(path).toBe("/songs")
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ ...params, ids_only: "true" })
  })

  it("plays the pressed song before anything has been fetched, then the whole list is the queue", async () => {
    const { playAllSongs, store, queue } = await load()
    serve()
    const ids = range(12_000).reverse()
    list(ids)
    const done = playAllSongs(params, { from: song(7000) })
    expect(store.getState().currentSong?.id).toBe(7000)
    expect(store.getState().isPlaying).toBe(true)
    await done
    expect(queue()).toEqual(ids)
    expect(store.getState().queueIndex).toBe(5000)
  })

  it("without a pressed song plays the list from its top", async () => {
    const { playAllSongs, store, queue } = await load()
    serve()
    list([3, 1, 2])
    await playAllSongs(params)
    expect(store.getState().currentSong?.id).toBe(3)
    expect(queue()).toEqual([3, 1, 2])
  })

  it("shuffles the whole list, not its first page", async () => {
    const { playAllSongs, store, queue, FIRST_BATCH } = await load()
    serve()
    list(range(12_000))
    vi.spyOn(Math, "random").mockReturnValue(0)
    await playAllSongs(params, { shuffle: true })
    expect(queue().slice(0, FIRST_BATCH)).not.toEqual(range(FIRST_BATCH))
    expect(sorted(queue())).toEqual(range(12_000))
    expect(store.getState().currentSong?.id).toBe(queue()[0])
    vi.restoreAllMocks()
  })

  it("shuffled from a song keeps that song first", async () => {
    const { playAllSongs, store, queue } = await load()
    serve()
    list(range(500))
    await playAllSongs(params, { from: song(300), shuffle: true })
    expect(queue()[0]).toBe(300)
    expect(store.getState().queueIndex).toBe(0)
    expect(sorted(queue())).toEqual(range(500))
  })

  it("adds nothing once something else has been started", async () => {
    const { playAllSongs, store, queue } = await load()
    serve()
    get.mockImplementation(async () => {
      store.getState().playSong(song(50_000))
      return { data: range(100) }
    })
    await playAllSongs(params, { from: song(5) })
    expect(queue()).toEqual([50_000])
    expect(post).not.toHaveBeenCalled()
  })

  it("is dropped by a mix started meanwhile, and drops an older mix", async () => {
    const { playMix, playAllSongs, queue } = await load()
    serve()
    list(range(100))
    await Promise.all([playAllSongs(params, { from: song(5) }), playMix([9001, 9002])])
    expect(queue()).toEqual([9001, 9002])
    await Promise.all([playMix([9001, 9002]), playAllSongs(params)])
    expect(queue()).toEqual(range(100))
  })

  it("keeps the pressed song playing and says so when the list cannot be fetched", async () => {
    const { playAllSongs, queue } = await load()
    get.mockRejectedValue(new Error("no server"))
    await playAllSongs(params, { from: song(5) })
    expect(queue()).toEqual([5])
    expect(error).toHaveBeenCalledWith("no server")
  })

  it("says there is nothing to play without calling the list a mix", async () => {
    const { playAllSongs } = await load()
    serve((id) => song(id, { file_path: undefined }))
    list(range(5))
    await playAllSongs(params)
    expect(error).toHaveBeenCalledWith("No playable songs here")
  })
})

describe("playHistory", () => {
  const plays = (ids: number[]) => ids.map((id) => ({ play_event_id: id, started_at: id, listened_ms: 1, song: song(id) }))
  /** two more pages behind the loaded one, the last of them short */
  const servePages = () =>
    get.mockImplementation(async (path: string) =>
      path.includes("before=100")
        ? { data: plays(range(200).map((i) => i + 2)), meta: { next_before: 50 } }
        : { data: plays([1, 900]), meta: { next_before: 7 } })

  it("plays from the pressed play and takes the older ones too", async () => {
    const { playHistory, store, queue } = await load()
    servePages()
    await playHistory([song(1), song(2)], 100, { at: 1 })
    expect(store.getState().currentSong?.id).toBe(2)
    expect(queue()).toEqual([1, 2, ...range(200).map((i) => i + 2), 1, 900])
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/history?limit=200&before=100", "/history?limit=200&before=50"])
  })

  it("stands at the pressed play when the song was heard more than once", async () => {
    const { playHistory, store, queue } = await load()
    await playHistory([song(1), song(2), song(1), song(3)], null, { at: 2 })
    expect(queue()).toEqual([1, 2, 1, 3])
    expect(store.getState().queueIndex).toBe(2)
  })

  it.each([
    ["the page's Play", undefined, 2],
    ["a play of it", 2, 4],
  ])("goes on with the next play when the song is gone: %s", async (_name, at, first) => {
    const { playHistory, store, queue } = await load()
    store.getState().playSong(song(9))
    await playHistory([song(1, { missing: true }), song(2), song(3, { missing: true }), song(4)], null, { at })
    expect(store.getState().currentSong?.id).toBe(first)
    expect(queue()).toEqual([2, 4])
  })

  it("starts with an older play when all the loaded ones are gone", async () => {
    const { playHistory, store, queue } = await load()
    store.getState().playSong(song(9))
    get.mockResolvedValue({ data: plays([7, 8]), meta: { next_before: null } })
    await playHistory([song(1, { missing: true })], 100)
    expect(store.getState().currentSong?.id).toBe(7)
    expect(queue()).toEqual([7, 8])
  })

  it("says so when none of them is left, and what plays goes on", async () => {
    const { playHistory, queue } = await load()
    await playHistory([song(1, { missing: true })], null)
    expect(error).toHaveBeenCalledWith("No playable songs here")
    expect(queue()).toEqual([])
  })

  it("leaves the song that sounds alone when the page's Play is pressed", async () => {
    const { playHistory, store } = await load()
    store.getState().playSong(song(1))
    await playHistory([song(1), song(2)], null)
    expect(store.getState()).toMatchObject({ queueIndex: 0, songStarts: 0 })
  })

  it("shuffles every song ever played, each once", async () => {
    const { playHistory, queue } = await load()
    servePages()
    await playHistory([song(1), song(2)], 100, { shuffle: true })
    expect(queue().sort((a, b) => a - b)).toEqual([...range(202), 900])
  })

  it("asks for nothing more when all plays are loaded", async () => {
    const { playHistory, queue } = await load()
    await playHistory([song(4), song(5)], null)
    expect(queue()).toEqual([4, 5])
    expect(get).not.toHaveBeenCalled()
  })
})

describe("playAlbums", () => {
  const album = (album_name: string, album_artist = "A") => ({ album_name, album_artist })
  const answer = { data: [{ ...album("One"), song_ids: [3, 1] }, { ...album("Two"), song_ids: [2, 9, 4] }, { ...album("Two", "B"), song_ids: [7] }] }

  it("plays them one after another, each in its own order", async () => {
    const { playAlbums, queue } = await load()
    serve()
    get.mockResolvedValue(answer)
    await playAlbums([album("Two"), album("One")])
    expect(queue()).toEqual([2, 9, 4, 3, 1])
  })

  it("mixes the albums, and leaves each whole", async () => {
    const { playAlbums, queue } = await load()
    serve()
    const many = Array.from({ length: 5000 }, (_, i) => ({ ...album(`Album ${i}`), song_ids: [2 * i + 2, 2 * i + 1] }))
    get.mockResolvedValue({ data: many })
    await playAlbums(many, { shuffle: true })
    const played = queue()
    expect(played).toHaveLength(10_000)
    expect(played.every((id, i) => i % 2 === 1 || (id % 2 === 0 && played[i + 1] === id - 1))).toBe(true)
    expect(played[0] === 2 && played[2] === 4 && played[4] === 6).toBe(false)
    expect(get).toHaveBeenCalledTimes(1)
    expect(post.mock.calls.length).toBeLessThan(5)
  })

  it("leaves alone what was started since", async () => {
    const { playAlbums, store } = await load()
    serve()
    let come: (all: unknown) => void = () => {}
    get.mockReturnValue(new Promise((resolve) => (come = resolve)))
    const asked = playAlbums([album("One")])
    store.getState().playSong(song(5), [song(5)])
    come(answer)
    await asked
    expect(store.getState().currentSong?.id).toBe(5)
  })
})
