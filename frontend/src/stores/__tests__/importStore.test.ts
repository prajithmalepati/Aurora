import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  post: vi.fn(),
  songs: vi.fn(),
  playlists: vi.fn(),
  library: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))

vi.mock("@/lib/api", () => ({
  api: { post: h.post },
  getAuroraToken: () => undefined,
  getBaseUrl: () => "http://sidecar",
}))
vi.mock("@/lib/toast", () => ({ toast: h.toast }))
vi.mock("@/mix/stale", () => ({ libraryChanged: h.library }))
vi.mock("@/stores/songStore", () => ({ useSongStore: { getState: () => ({ takeInNewSongs: h.songs }) } }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ fetchPlaylists: h.playlists }) } }))

import { useImportStore } from "@/stores/importStore"

/** The scan stream, fed by hand. */
function server() {
  let feed!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (feed = c) })
  const fetched = vi.fn((_url: string, init: RequestInit) => {
    init.signal!.addEventListener("abort", () => feed.error(new DOMException("stopped", "AbortError")))
    return Promise.resolve(new Response(body))
  })
  vi.stubGlobal("fetch", fetched)
  const send = async (event: object) => {
    feed.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`))
    await vi.advanceTimersByTimeAsync(0)
  }
  const end = async () => {
    feed.close()
    await vi.advanceTimersByTimeAsync(0)
  }
  return { fetched, send, end }
}

const DONE = { type: "done", imported: 3, replaced: 0, playlists_created: 2, errors: [] }
const REQUEST = { folder_path: "/m", folder_playlists: true }
const progress = (done: number) => ({ type: "progress", done, total: 800, current: `${done}.mp3` })

beforeEach(() => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  useImportStore.getState().clear()
})
afterEach(async () => {
  useImportStore.getState().stop()
  await vi.advanceTimersByTimeAsync(5000)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe("importStore", () => {
  it("follows the scan and keeps its result", async () => {
    const s = server()
    void useImportStore.getState().start(REQUEST, false)
    await s.send({ type: "total", total: 800 })
    await s.send(progress(120))
    expect(useImportStore.getState()).toMatchObject({
      running: true,
      folderPath: "/m",
      progress: { done: 120, total: 800, current: "120.mp3" },
    })
    expect(JSON.parse(s.fetched.mock.calls[0][1].body as string)).toEqual(REQUEST)

    await s.send(DONE)
    await s.end()

    const state = useImportStore.getState()
    expect(state).toMatchObject({ running: false, progress: null, error: null })
    expect(state.result?.imported).toBe(3)
    expect(h.toast.success).toHaveBeenCalledWith("Imported: 3 new, 2 playlists")
    expect(h.post).not.toHaveBeenCalled()
  })

  it("takes new songs into the lists at most every two seconds", async () => {
    const s = server()
    void useImportStore.getState().start(REQUEST, false)
    for (let i = 0; i < 50; i++) {
      await s.send(progress(i))
      await vi.advanceTimersByTimeAsync(100)
    }
    // five seconds of events
    expect(h.songs).toHaveBeenCalledTimes(2)
    await s.send(DONE)
    await s.end()
    expect(h.songs).toHaveBeenCalledTimes(3)
    expect(h.playlists).toHaveBeenCalledTimes(3)
    expect(h.library).toHaveBeenCalledTimes(3)
  })

  it("watches the folder once everything is in", async () => {
    const s = server()
    h.post.mockResolvedValue({})
    void useImportStore.getState().start(REQUEST, true)
    await s.send(progress(1))
    expect(h.post).not.toHaveBeenCalled()
    await s.send(DONE)
    await s.end()
    expect(h.post).toHaveBeenCalledWith("/watch", { path: "/m", folder_playlists: true })
  })

  it("stops, and shows what was taken in once the backend has written it", async () => {
    const s = server()
    void useImportStore.getState().start(REQUEST, true)
    await s.send(progress(1))

    useImportStore.getState().stop()
    await vi.advanceTimersByTimeAsync(0)

    expect(useImportStore.getState()).toMatchObject({ running: false, progress: null, error: "Scan cancelled." })
    h.songs.mockClear()
    await vi.advanceTimersByTimeAsync(2000)
    expect(h.songs).toHaveBeenCalledOnce()
    expect(h.post).not.toHaveBeenCalled()
  })

  it("does not start a second scan beside a running one", async () => {
    const s = server()
    void useImportStore.getState().start(REQUEST, false)
    void useImportStore.getState().start({ folder_path: "/other" }, false)
    await s.send(progress(1))
    expect(s.fetched).toHaveBeenCalledOnce()
  })

  it("reports an error from the backend", async () => {
    const s = server()
    void useImportStore.getState().start(REQUEST, false)
    await s.send({ type: "error", message: "disk full" })
    expect(useImportStore.getState()).toMatchObject({ running: false, error: "disk full" })
    expect(h.toast.error).toHaveBeenCalledWith("disk full")
  })
})
