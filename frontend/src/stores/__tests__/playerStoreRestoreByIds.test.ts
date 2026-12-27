import { describe, it, expect, vi, beforeEach } from "vitest"

const store: Record<string, string> = {}
const localStorageMock = {
  getItem: vi.fn((key: string) => store[key] ?? null),
  setItem: vi.fn((key: string, value: string) => { store[key] = value }),
  removeItem: vi.fn((key: string) => { delete store[key] }),
  clear: vi.fn(() => { for (const k in store) delete store[k] }),
  get length() { return Object.keys(store).length },
  key: vi.fn((i: number) => Object.keys(store)[i] ?? null),
}
Object.defineProperty(globalThis, "localStorage", { value: localStorageMock })

const post = vi.fn()
vi.mock("@/lib/api", () => ({ api: { post: (...a: unknown[]) => post(...a) } }))

function makeSong(id: number) {
  return {
    id, title: `Song ${id}`, artist: `Artist ${id}`, album: null, duration: 180,
    file_path: `/music/song${id}.mp3`, source: "local", tags: [], playlists: [],
    created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  }
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

function save(ids: number[], extra: Record<string, unknown> = {}) {
  store["aurora-queue-v1"] = JSON.stringify({
    queueIds: ids, originalQueueIds: [], currentSongId: ids[0], currentIndex: 0,
    seek: 0, repeatMode: "none", shuffle: false, queuePlaylistId: null, ...extra,
  })
}

/** Server stub: songs in requested order, unknown ids skipped. */
function serverKnows(known: (id: number) => boolean) {
  post.mockImplementation(async (_path: string, body: { ids: number[] }) => ({
    data: body.ids.filter(known).map(makeSong), message: "ok",
  }))
}

describe("restoreQueueFromServer", () => {
  beforeEach(() => {
    localStorageMock.clear()
    vi.clearAllMocks()
    vi.resetModules()
    post.mockReset()
  })

  it("brings back songs that are not in the library without asking the server for them", async () => {
    const { guestOf } = await import("@/lib/guestSongs")
    const guest = guestOf("aurora.audius", { id: "aB1", title: "First", artist: "A Maker", duration: 190 })
    serverKnows(() => true)
    const { usePlayerStore } = await import("@/stores/playerStore")
    usePlayerStore.getState().playSong(guest, [guest, makeSong(7) as never])
    usePlayerStore.setState({ currentSong: null, queue: [] })
    await usePlayerStore.getState().restoreQueueFromServer()
    expect(post.mock.calls[0][1]).toEqual({ ids: [7] })
    expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual([guest.id, 7])
    expect(usePlayerStore.getState().currentSong).toEqual(guest)

    save([guest.id], { guests: [guest, null, { title: 1 }, { ...guest, source: "local_scan" }] })
    usePlayerStore.setState({ currentSong: null, queue: [] })
    await usePlayerStore.getState().restoreQueueFromServer()
    expect(post).toHaveBeenCalledTimes(1)
    expect(usePlayerStore.getState().queue).toEqual([guest])
  })

  it("restores a 250-song queue fully with index and seek", async () => {
    save(range(250), { currentSongId: 181, currentIndex: 180, seek: 42 })
    serverKnows(() => true)
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    const s = usePlayerStore.getState()
    expect(post).toHaveBeenCalledTimes(1)
    expect(post.mock.calls[0][0]).toBe("/songs/by-ids")
    expect(s.queue.map((x) => x.id)).toEqual(range(250))
    expect(s.queueIndex).toBe(180)
    expect(s.currentSong?.id).toBe(181)
    expect(s.seek).toBe(42)
  })

  it("restores the rest when the server does not return 3 ids", async () => {
    save(range(20), { currentSongId: 10, currentIndex: 9 })
    serverKnows((id) => ![3, 7, 15].includes(id))
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    const s = usePlayerStore.getState()
    expect(s.queue.map((x) => x.id)).toEqual(range(20).filter((i) => ![3, 7, 15].includes(i)))
    expect(s.currentSong?.id).toBe(10)
  })

  it("leaves the queue empty and logs once when the request fails", async () => {
    save(range(5))
    post.mockRejectedValue(new Error("down"))
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    expect(usePlayerStore.getState().queue).toEqual([])
    expect(usePlayerStore.getState().currentSong).toBeNull()
    expect(err).toHaveBeenCalledTimes(1)
    err.mockRestore()
  })

  it("does not overwrite a song started while the restore was in flight", async () => {
    save(range(5), { repeatMode: "one" })
    let resolve!: (v: unknown) => void
    post.mockImplementation(() => new Promise((r) => { resolve = r }))
    const { usePlayerStore } = await import("@/stores/playerStore")
    const saved = store["aurora-queue-v1"]
    const pending = usePlayerStore.getState().restoreQueueFromServer()
    const other = makeSong(99)
    usePlayerStore.getState().playSong(other as never, [other as never])
    store["aurora-queue-v1"] = saved
    resolve({ data: range(5).map(makeSong), message: "ok" })
    await pending
    const s = usePlayerStore.getState()
    expect(s.currentSong?.id).toBe(99)
    expect(s.queue.map((x) => x.id)).toEqual([99])
    expect(s.repeatMode).toBe("none")
    expect(s.isPlaying).toBe(true)
  })

  it.each([
    ["addToQueue", [1, 2, 3, 99]],
    ["playNext", [1, 2, 99, 3]],
  ] as const)("%s while the queue is on its way joins it", async (add, expected) => {
    save(range(3), { currentSongId: 2, currentIndex: 1, seek: 42 })
    let resolve!: (v: unknown) => void
    post.mockImplementation(() => new Promise((r) => { resolve = r }))
    const { usePlayerStore } = await import("@/stores/playerStore")
    const pending = usePlayerStore.getState().restoreQueueFromServer()
    usePlayerStore.getState()[add](makeSong(99) as never)
    resolve({ data: range(3).map(makeSong), message: "ok" })
    await pending
    await Promise.resolve()
    const s = usePlayerStore.getState()
    expect(s.queue.map((x) => x.id)).toEqual(expected)
    expect(s).toMatchObject({ currentSong: { id: 2 }, queueIndex: 1, seek: 42 })
    expect(JSON.parse(store["aurora-queue-v1"]).queueIds).toEqual(expected)
  })

  it("does nothing without saved data", async () => {
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    expect(post).not.toHaveBeenCalled()
  })

  const restore = async () => {
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    return usePlayerStore.getState()
  }
  const sent = () => post.mock.calls.map((c) => (c[1] as { ids: number[] }).ids)

  it("restores a whole library in batches of 5000, at the saved place", async () => {
    save(range(12_000), { originalQueueIds: range(12_000), currentSongId: 9001, currentIndex: 9000, seek: 42 })
    serverKnows(() => true)
    const s = await restore()
    expect(sent().map((ids) => ids.length)).toEqual([5000, 5000, 2000])
    expect(new Set(sent().flat()).size).toBe(12_000)
    expect(s.queue.map((x) => x.id)).toEqual(range(12_000))
    expect(s.originalQueue).toHaveLength(12_000)
    expect([s.queueIndex, s.currentSong?.id, s.seek]).toEqual([9000, 9001, 42])
  })

  it("moves the place back by the songs before it that are gone, keeping the right copy", async () => {
    save([1, 2, 3, 4, 2, 5], { currentSongId: 2, currentIndex: 4 })
    serverKnows((id) => id !== 3)
    const s = await restore()
    expect(s.queue.map((x) => x.id)).toEqual([1, 2, 4, 2, 5])
    expect(s.queueIndex).toBe(3)
  })

  it("keeps the second copy current", async () => {
    save([7, 1, 7, 2], { currentSongId: 7, currentIndex: 2 })
    serverKnows(() => true)
    expect((await restore()).queueIndex).toBe(2)
  })

  it.each([
    ["missing", undefined, 1],
    ["negative", -3, 1],
    ["a fraction", 3.5, 1],
    ["text", "3", 1],
    ["too large", 99, 3],
    ["another song's, after the copy", 2, 1],
  ])("takes the nearest copy when the saved place is %s", async (_name, currentIndex, expected) => {
    save([1, 7, 2, 7, 3], { currentSongId: 7, currentIndex })
    serverKnows(() => true)
    expect((await restore()).queueIndex).toBe(expected)
  })

  it.each([
    ["in order", {}, [1, 9, 2, 3]],
    ["shuffled", { shuffle: true, originalQueueIds: [3, 2, 1] }, [3, 9, 2, 1]],
  ])("gives a song that was saved outside its queue a place in front of the one that comes next (%s)", async (_name, extra, listed) => {
    save([1, 2, 3], { currentSongId: 9, currentIndex: 1, seek: 42, ...extra })
    serverKnows(() => true)
    const s = await restore()
    expect(s.queue.map((x) => x.id)).toEqual([1, 9, 2, 3])
    expect([s.queueIndex, s.currentSong?.id, s.seek]).toEqual([1, 9, 42])
    if (s.isShuffled) s.toggleShuffle()
    const { usePlayerStore } = await import("@/stores/playerStore")
    expect(usePlayerStore.getState().queue.map((x) => x.id)).toEqual(listed)
  })

  describe("songs that are gone", () => {
    const gone = (...ids: number[]) =>
      post.mockImplementation(async (_path: string, body: { ids: number[] }) => ({
        data: body.ids.map((id) => ({ ...makeSong(id), ...(ids.includes(id) && { missing: true }) })),
      }))

    it("are left out, and the place is counted over the rest", async () => {
      save([1, 2, 3, 4, 5], { currentSongId: 4, currentIndex: 3, seek: 42, shuffle: true, originalQueueIds: [5, 4, 3, 2, 1] })
      gone(1, 3)
      const s = await restore()
      expect(s.queue.map((x) => x.id)).toEqual([2, 4, 5])
      expect(s.originalQueue.map((x) => x.id)).toEqual([5, 4, 2])
      expect([s.queueIndex, s.currentSong?.id, s.seek]).toEqual([1, 4, 42])
    })

    it.each([
      ["the next one that can play", [2, 3], [1, 4, 1, 5], 1, 4],
      ["the copy after it and not the one before", [2, 3, 4], [1, 1, 5], 1, 1],
    ])("were one of them playing: %s waits at its start", async (_name, ids, queue, index, current) => {
      save([1, 2, 3, 4, 1, 5], { currentSongId: 2, currentIndex: 1, seek: 42 })
      gone(...ids)
      const s = await restore()
      expect(s.queue.map((x) => x.id)).toEqual(queue)
      expect([s.queueIndex, s.currentSong?.id, s.seek, s.isPlaying]).toEqual([index, current, 0, false])
    })

    it("leave the last one that can play when none comes after", async () => {
      save(range(3), { currentSongId: 3, currentIndex: 2, seek: 42 })
      gone(3)
      const s = await restore()
      expect([s.queueIndex, s.currentSong?.id, s.seek]).toEqual([1, 2, 0])
    })

    it("are the same as songs the library no longer knows", async () => {
      save(range(5), { currentSongId: 4, currentIndex: 3 })
      serverKnows((id) => id !== 4)
      const s = await restore()
      expect([s.queueIndex, s.currentSong?.id]).toEqual([3, 5])
    })

    it("bring nothing back when no other is left", async () => {
      save([1, 2])
      gone(1, 2)
      expect((await restore()).currentSong).toBeNull()
      expect(store["aurora-queue-v1"]).toBeDefined()
    })
  })

  it("restores nothing and keeps the saved data when a later batch fails", async () => {
    save(range(12_000))
    serverKnows(() => true)
    post.mockImplementationOnce(post.getMockImplementation()!).mockRejectedValue(new Error("down"))
    const err = vi.spyOn(console, "error").mockImplementation(() => {})
    const saved = store["aurora-queue-v1"]
    const s = await restore()
    expect(s.queue).toEqual([])
    expect(s.currentSong).toBeNull()
    expect(store["aurora-queue-v1"]).toBe(saved)
    expect(err).toHaveBeenCalledTimes(1)
    err.mockRestore()
  })

  it.each(["a song is started", "the saved data changes"])("stops between batches when %s", async (what) => {
    save(range(12_000))
    serverKnows(() => true)
    const answer = post.getMockImplementation()!
    const { usePlayerStore } = await import("@/stores/playerStore")
    post.mockImplementationOnce(async (path, body) => {
      if (what === "a song is started") usePlayerStore.setState({ currentSong: makeSong(99) as never })
      else store["aurora-queue-v1"] += " "
      return answer(path, body)
    })
    await usePlayerStore.getState().restoreQueueFromServer()
    expect(post).toHaveBeenCalledTimes(1)
    expect(usePlayerStore.getState().queue).toEqual([])
  })
})
