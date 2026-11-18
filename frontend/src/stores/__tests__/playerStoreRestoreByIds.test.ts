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

  it("sends exactly 5000 unique ids when more are saved", async () => {
    save(range(6000), { originalQueueIds: range(6000) })
    serverKnows(() => true)
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    const body = post.mock.calls[0][1] as { ids: number[] }
    expect(body.ids).toHaveLength(5000)
    expect(new Set(body.ids).size).toBe(5000)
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

  it("puts the current song first so truncation never drops it", async () => {
    save(range(6000), { originalQueueIds: range(6000), currentSongId: 5500, currentIndex: 5499 })
    serverKnows(() => true)
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    const body = post.mock.calls[0][1] as { ids: number[] }
    expect(body.ids).toHaveLength(5000)
    expect(body.ids[0]).toBe(5500)
    expect(new Set(body.ids).size).toBe(5000)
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

  it("does nothing without saved data", async () => {
    const { usePlayerStore } = await import("@/stores/playerStore")
    await usePlayerStore.getState().restoreQueueFromServer()
    expect(post).not.toHaveBeenCalled()
  })
})
