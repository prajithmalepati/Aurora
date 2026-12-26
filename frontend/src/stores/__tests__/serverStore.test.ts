import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"

const stored: string[] = []
beforeAll(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: (_: string, v: string) => stored.push(v) })
  vi.stubGlobal("window", globalThis)
})

const server = { id: 1, kind: "navidrome", name: "Home", base_url: "http://nas", username: "demo", added_at: "", last_sync_at: null, last_error: null, song_count: 2, syncing: false, sign_in_again: false }
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const calls: { url: string; method: string }[] = []

beforeEach(() => {
  calls.length = 0
  stored.length = 0
})

function fetching(route: (url: string, method: string) => Response) {
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET"
    calls.push({ url: String(url).replace(/^.*\/api/, ""), method })
    return route(String(url), method)
  })
}

describe("problemOf", () => {
  it("puts a refused sign-in under the password, everything else under the address", async () => {
    const { problemOf } = await import("@/stores/serverStore")
    expect(problemOf(new ApiError("Wrong user name or password", 400, { code: "wrong_credentials" }))).toEqual({
      field: "secret", message: "Wrong user name or password",
    })
    expect(problemOf(new ApiError("Cannot reach the server: the connection failed", 502, { code: "unreachable" })).field).toBe("url")
    expect(problemOf(new ApiError("This server is already added", 409)).field).toBe("url")
  })
})

describe("connect", () => {
  it("says what was refused, and keeps the password nowhere", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    fetching(() => answer(400, { detail: "Wrong user name or password", code: "wrong_credentials" }))
    const wrong = await useServerStore.getState().connect({ url: "http://nas", username: "demo", password: "hunter2" })
    expect(wrong).toEqual({ field: "secret", message: "Wrong user name or password" })
    expect(JSON.stringify(useServerStore.getState())).not.toContain("hunter2")
    expect(stored.join()).not.toContain("hunter2")
  })
})

describe("footprint and remove", () => {
  it("asks without confirm, then removes with it", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    useServerStore.setState({ servers: [server] })
    const data = { songs: 2, tags: 1, playlist_entries: 0, plays: 0 }
    fetching((url) => (url.endsWith("/servers/1") ? answer(409, { detail: "needs confirm", data }) : answer(200, { data })))
    expect(await useServerStore.getState().footprint(1)).toEqual(data)
    expect(useServerStore.getState().servers).toHaveLength(1)
    await useServerStore.getState().remove(1)
    expect(useServerStore.getState().servers).toHaveLength(0)
    expect(calls).toContainEqual({ url: "/servers/1?confirm=true", method: "DELETE" })
  })
})

describe("a removal that is refused", () => {
  it("leaves the server and the queue, and gives the reason", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    const { usePlayerStore } = await import("@/stores/playerStore")
    const queue = [{ id: 1, title: "1", artist: "A", duration: 60, file_path: null, source: "server:1" }] as never[]
    useServerStore.setState({ servers: [server] })
    usePlayerStore.setState({ queue, queueIndex: 0, currentSong: queue[0], isPlaying: false })
    fetching(() => answer(500, { detail: "The sign-in could not be erased" }))
    await expect(useServerStore.getState().remove(1)).rejects.toThrow("The sign-in could not be erased")
    expect(useServerStore.getState().servers).toHaveLength(1)
    expect(usePlayerStore.getState().queue).toHaveLength(1)
  })
})

describe("what is said", () => {
  it("about a pass", async () => {
    const { passMessage } = await import("@/stores/serverStore")
    const none = { added: 0, updated: 0, restored: 0, missing: 0, complete: true }
    expect(passMessage({ ...none, added: 1 }, "Home")).toBe("1 song added from Home")
    expect(passMessage({ ...none, updated: 2, missing: 1 }, "Home")).toBe("2 songs changed, 1 song no longer there")
    expect(passMessage(none, "Home")).toBe("Nothing new on Home")
  })

  it("of cloud storage with no music in it, that the sign-in worked", async () => {
    const { passMessage } = await import("@/stores/serverStore")
    const none = { added: 0, updated: 0, restored: 0, missing: 0, complete: true }
    expect(passMessage(none, "TorBox", true)).toBe("Signed in, but there are no music files yet.")
    expect(passMessage({ ...none, added: 2 }, "TorBox", true)).toBe("2 songs added from TorBox")
  })

  it("about removing", async () => {
    const { removalText } = await import("@/stores/serverStore")
    expect(removalText({ songs: 1200, tags: 1, playlist_entries: 3, plays: 40 })).toBe(
      "This takes 1,200 songs, 1 tag on them, 3 places in playlists and 40 plays in your history out of your library. This cannot be undone. Nothing changes on the server.",
    )
    expect(removalText({ songs: 0, tags: 0, playlist_entries: 0, plays: 0 })).toBe(
      "It has no songs in your library. This cannot be undone. Nothing changes on the server.",
    )
  })
})

describe("reading again at start", () => {
  const hoursAgo = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString()
  const events = (...steps: unknown[]) => new Response(steps.map((s) => `data: ${JSON.stringify(s)}\n\n`).join(""))
  const done = { type: "done", added: 1, updated: 0, restored: 0, missing: 0, complete: true }

  async function start(servers: unknown[], sync: () => Response) {
    const { useServerStore } = await import("@/stores/serverStore")
    const { toast } = await import("@/lib/toast")
    const said = [vi.spyOn(toast, "success"), vi.spyOn(toast, "error")]
    useServerStore.setState({ servers: [] })
    fetching((url) => (url.endsWith("/sync") ? sync() : url.endsWith("/servers") ? answer(200, { data: servers }) : answer(200, { data: [], meta: { total: 0 } })))
    await useServerStore.getState().readStale()
    const texts = said.flatMap((s) => s.mock.calls.map((c) => String(c[0])))
    said.forEach((s) => s.mockRestore())
    return { texts, read: calls.filter((c) => c.url.endsWith("/sync")).map((c) => c.url) }
  }

  it("reads those read over an hour ago or never, without a word", async () => {
    const all = [
      { ...server, id: 1, last_sync_at: hoursAgo(2) },
      { ...server, id: 2, last_sync_at: hoursAgo(0.5) },
      { ...server, id: 3, last_sync_at: null },
      { ...server, id: 4, last_sync_at: hoursAgo(2), sign_in_again: true },
      { ...server, id: 5, last_sync_at: hoursAgo(2), syncing: true },
    ]
    const { texts, read } = await start(all, () => events(done))
    expect(read.sort()).toEqual(["/servers/1/sync", "/servers/3/sync"])
    expect(texts).toEqual([])
  })

  it("says nothing when the server cannot be reached", async () => {
    const stale = [{ ...server, last_sync_at: hoursAgo(2) }]
    const { texts } = await start(stale, () => events({ type: "error", message: "Cannot reach the server", code: "unreachable" }))
    expect(texts).toEqual([])
  })

  it("says what else went wrong", async () => {
    const stale = [{ ...server, last_sync_at: hoursAgo(2) }]
    const { texts } = await start(stale, () => events({ type: "error", message: "Wrong user name or password", code: "wrong_credentials" }))
    expect(texts).toEqual(["Home: Wrong user name or password"])
  })
})

describe("removing the server whose songs are being shown", () => {
  it("shows all songs again", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    const { useSongStore } = await import("@/stores/songStore")
    useServerStore.setState({ servers: [server] })
    fetching(() => answer(200, { data: [], meta: { total: 0 } }))
    useSongStore.setState({ sourceFilter: "server:1" })
    await useServerStore.getState().remove(1)
    expect(useSongStore.getState().sourceFilter).toBeNull()
  })
})

describe("cloud storage", () => {
  const form = { kind: "webdav", url: "https://dav.example.test", username: "demo", password: "hunter2" } as const

  it("signs in first and gives the folders to choose from", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    const folders = [{ path: "Music", name: "Music" }]
    fetching(() => answer(200, { data: { folders } }))
    expect(await useServerStore.getState().testStorage(form)).toEqual({ folders })
    expect(calls).toEqual([{ url: "/servers/test", method: "POST" }])
    fetching(() => answer(400, { detail: "Wrong user name or password", code: "wrong_credentials" }))
    expect(await useServerStore.getState().testStorage(form)).toEqual({ field: "secret", message: "Wrong user name or password" })
  })

  it("shows the files once they are listed, and then how many tags are read", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    const storage = { ...server, kind: "webdav" }
    useServerStore.setState({ servers: [storage] })
    const steps = [
      { type: "progress", done: 2 },
      { type: "listed", done: 2 },
      { type: "progress", done: 2, read: 1, of: 2 },
      { type: "done", added: 2, updated: 0, restored: 0, missing: 0, complete: true },
    ]
    const seen: unknown[] = []
    const stop = useServerStore.subscribe((s) => seen.push(s.tags[1]))
    fetching((url) =>
      url.endsWith("/sync") ? new Response(steps.map((x) => `data: ${JSON.stringify(x)}\n\n`).join(""))
      : url.endsWith("/servers") ? answer(200, { data: [storage] }) : answer(200, { data: [], meta: { total: 0 } }))
    await useServerStore.getState().lookNow(1, true)
    stop()
    expect(seen).toContainEqual({ read: 1, of: 2 })
    expect(useServerStore.getState().tags).toEqual({})
    // once when the files are listed, once at the end
    expect(calls.filter((c) => c.url.startsWith("/songs")).length).toBeGreaterThanOrEqual(2)
  })
})

describe("removing the server a queue comes from", () => {
  it("takes its songs out without starting the music or offering them back", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    const { usePlayerStore } = await import("@/stores/playerStore")
    const { toast } = await import("@/lib/toast")
    const undo = vi.spyOn(toast, "undo")
    const song = (id: number, source: string) => ({ id, title: `${id}`, artist: "A", duration: 60, file_path: source === "local" ? "/a.mp3" : null, source }) as never
    const queue = [song(1, "server:1"), song(2, "local"), song(3, "server:1"), song(4, "server:1")]
    useServerStore.setState({ servers: [server] })
    usePlayerStore.setState({ queue, queueIndex: 2, queueHistory: [queue[0]], currentSong: queue[2], isPlaying: false, isShuffled: false, originalQueue: [] })
    fetching(() => answer(200, { data: [] }))
    await useServerStore.getState().remove(1)
    expect(usePlayerStore.getState()).toMatchObject({ queue: [{ id: 2 }], currentSong: { id: 2 }, isPlaying: false })
    expect(usePlayerStore.getState().queueHistory).toEqual([])
    expect(undo).not.toHaveBeenCalled()
  })
})
