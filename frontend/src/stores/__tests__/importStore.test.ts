import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  post: vi.fn(),
  get: vi.fn(),
  songs: vi.fn(),
  playlists: vi.fn(),
  library: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))

vi.mock("@/lib/api", () => ({
  api: { post: h.post, get: h.get },
  askServer: (path: string, init: RequestInit) => fetch(`http://sidecar/api${path}`, init),
}))
vi.mock("@/lib/toast", () => ({ toast: h.toast }))
vi.mock("@/mix/stale", () => ({ libraryChanged: h.library }))
vi.mock("@/stores/songStore", () => ({ useSongStore: { getState: () => ({ takeInNewSongs: h.songs }) } }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ fetchPlaylists: h.playlists }) } }))

import { followWatchedFolders, useImportStore } from "@/stores/importStore"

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

  it("does not call a song new that only moved or was read again", async () => {
    const s = server()
    void useImportStore.getState().start(REQUEST, false)
    await s.send({ ...DONE, imported: 6, new_songs: 0, moved: 2, playlists_created: 0 })
    await s.end()
    expect(h.toast.success).toHaveBeenCalledWith("Imported: 2 found again, 4 updated")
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
    // a long file is written later still
    await vi.advanceTimersByTimeAsync(6000)
    expect(h.songs).toHaveBeenCalledTimes(2)
  })

  it("lets an import begin while the folder of the last one goes on the watch list", async () => {
    const first = server()
    let added = () => {}
    h.post.mockReturnValue(new Promise<void>((done) => (added = done)))
    void useImportStore.getState().start(REQUEST, true)
    await first.send(DONE)
    expect(useImportStore.getState().running).toBe(false)

    const second = server()
    void useImportStore.getState().start({ folder_path: "/other" }, false)
    await second.send(progress(1))
    added()
    await first.end()

    expect(useImportStore.getState()).toMatchObject({ running: true, folderPath: "/other", error: null })
    expect(h.toast.error).not.toHaveBeenCalled()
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

describe("songs that come into a watched folder by themselves", () => {
  it("show up when the number has changed, while the window is seen and nothing is selected", async () => {
    let changes = 5
    let selecting = false
    let seen = () => {}
    const page = {
      visibilityState: "visible",
      querySelector: () => (selecting ? {} : null),
      addEventListener: (_: string, f: () => void) => void (seen = f),
    }
    vi.stubGlobal("document", page)
    let focused = () => {}
    vi.stubGlobal("window", { addEventListener: (name: string, f: () => void) => void (name === "focus" && (focused = f)) })
    h.get.mockImplementation(async () => ({ data: { changes } }))
    const wait = () => vi.advanceTimersByTimeAsync(5_000)

    followWatchedFolders()
    await wait()
    expect(h.get).toHaveBeenCalledWith("/watch/changes")
    expect(h.songs).not.toHaveBeenCalled()

    changes = 6
    await wait()
    await wait()
    expect(h.songs).toHaveBeenCalledOnce()
    expect(h.library).toHaveBeenCalledOnce()
    expect(h.playlists).toHaveBeenCalledOnce()

    // a selection is not taken away; the songs come once it is let go
    selecting = true
    changes = 7
    await wait()
    expect(h.songs).toHaveBeenCalledOnce()
    selecting = false
    await wait()
    expect(h.songs).toHaveBeenCalledTimes(2)

    // out of sight nobody asks; back in sight at once
    page.visibilityState = "hidden"
    changes = 8
    h.get.mockClear()
    await wait()
    expect(h.get).not.toHaveBeenCalled()
    page.visibilityState = "visible"
    seen()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.songs).toHaveBeenCalledTimes(3)

    // a window that was seen all along asks when somebody turns to it
    changes = 9
    focused()
    await vi.advanceTimersByTimeAsync(0)
    expect(h.songs).toHaveBeenCalledTimes(4)

    // a server that does not answer is asked again
    h.get.mockRejectedValueOnce(new Error("gone"))
    changes = 10
    await wait()
    await wait()
    expect(h.songs).toHaveBeenCalledTimes(5)
  })
})
