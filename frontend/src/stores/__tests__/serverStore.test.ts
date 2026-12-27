import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"

const stored: string[] = []
beforeAll(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: (_: string, v: string) => stored.push(v) })
  vi.stubGlobal("window", globalThis)
})

const server = { id: 1, kind: "navidrome", name: "Home", base_url: "http://nas", second_url: null as string | null, username: "demo", added_at: "", last_sync_at: null, last_error: null, song_count: 2, present_count: 2, look_every: null, held_back: 0, syncing: false, sign_in_again: false }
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

describe("a second address", () => {
  it("is kept once the server has said yes, and what went wrong is told", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    useServerStore.setState({ servers: [server] })
    const second = () => useServerStore.getState().servers[0].second_url
    fetching(() => answer(400, { detail: "The server you added does not answer at this address", code: "bad_address" }))
    expect((await useServerStore.getState().setSecondAddress(1, { url: "https://a.test", password: "hunter2" }))?.message).toBe("The server you added does not answer at this address")
    expect(second()).toBeNull()
    fetching(() => answer(200, { data: { ...server, second_url: "https://b.test" } }))
    expect(await useServerStore.getState().setSecondAddress(1, { url: "https://b.test/", password: "hunter2" })).toBeNull()
    expect(second()).toBe("https://b.test")
    expect(calls).toContainEqual({ url: "/servers/1/second-address", method: "PUT" })
    expect(JSON.stringify(useServerStore.getState())).not.toContain("hunter2")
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
    const none = { added: 0, updated: 0, restored: 0, missing: 0, held_back: 0, complete: true }
    expect(passMessage({ ...none, added: 1 }, "Home")).toBe("1 song added from Home")
    expect(passMessage({ ...none, updated: 2, missing: 1 }, "Home")).toBe("2 songs changed, 1 song no longer there")
    expect(passMessage(none, "Home")).toBe("Nothing new on Home")
  })

  it("of cloud storage with no music in it, that the sign-in worked", async () => {
    const { passMessage } = await import("@/stores/serverStore")
    const none = { added: 0, updated: 0, restored: 0, missing: 0, held_back: 0, complete: true }
    expect(passMessage(none, "TorBox", true)).toBe("Signed in, but there are no music files yet.")
    expect(passMessage({ ...none, added: 2 }, "TorBox", true)).toBe("2 songs added from TorBox")
  })

  it("about removing", async () => {
    const { removalText } = await import("@/stores/serverStore")
    expect(removalText({ songs: 1200, tags: 1, playlist_entries: 3, plays: 5 })).toBe(
      "This takes 1,200 songs and 1 tag on them out of your library. Tags and plays come back when the same songs do. 3 places in playlists stay as gray rows until the songs are back. Nothing changes on the server.",
    )
    expect(removalText({ songs: 1, tags: 2, playlist_entries: 1, plays: 5 })).toBe(
      "This takes 1 song and 2 tags on them out of your library. Tags and plays come back when the same songs do. 1 place in playlists stays as a gray row until the song is back. Nothing changes on the server.",
    )
    expect(removalText({ songs: 0, tags: 0, playlist_entries: 0, plays: 5 })).toBe(
      "It has no songs in your library. Nothing changes on the server.",
    )
  })
})

describe("looking by itself", () => {
  const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString()
  const events = (...steps: unknown[]) => new Response(steps.map((s) => `data: ${JSON.stringify(s)}\n\n`).join(""))
  const done = { type: "done", added: 0, updated: 0, restored: 0, missing: 0, held_back: 0, complete: true }
  const looks = () => calls.filter((c) => c.url.includes("/sync")).map((c) => c.url)

  /** Looks once at `servers`, of which the store knows what the server says. */
  async function look(servers: unknown[], sync: () => Response, run: "readStale" | "lookAtDue" = "readStale") {
    const { useServerStore } = await import("@/stores/serverStore")
    const { toast } = await import("@/lib/toast")
    const said: string[] = []
    const heard = (["success", "error", "warning"] as const).map((k) => vi.spyOn(toast, k).mockImplementation((m) => { said.push(String(m)); return 0 }))
    if (run === "readStale") useServerStore.setState({ servers: [], tried: {} })
    fetching((url) => (url.includes("/sync") ? sync() : url.endsWith("/servers") ? answer(200, { data: servers }) : answer(200, { data: [], meta: { total: 0 } })))
    await useServerStore.getState()[run]()
    heard.forEach((s) => s.mockRestore())
    return { said, looked: looks(), store: useServerStore.getState() }
  }

  it("knows which server is due", async () => {
    const { isDue } = await import("@/stores/serverStore")
    const now = Date.now()
    const due = (over: object, tried?: { at: number; failures: number }) => isDue({ ...server, last_sync_at: minutesAgo(70), ...over }, tried, now)
    expect(due({})).toBe(true)
    expect(due({ last_sync_at: null })).toBe(true)
    expect(due({ last_sync_at: minutesAgo(50) })).toBe(false)
    expect(due({ last_sync_at: minutesAgo(20), look_every: 15 })).toBe(true)
    expect(due({ look_every: 0 })).toBe(false)
    expect(due({ last_sync_at: null, look_every: 0 })).toBe(false)
    expect(due({ sign_in_again: true })).toBe(false)
    expect(due({ syncing: true })).toBe(false)
  })

  it("waits twice as long after each failure, up to six hours", async () => {
    const { isDue } = await import("@/stores/serverStore")
    const now = Date.now()
    const pause = (look_every: number, failures: number) => {
      const old = { ...server, look_every, last_sync_at: null }
      let minutes = 1
      while (!isDue(old, { at: now - minutes * 60_000, failures }, now)) minutes++
      return minutes
    }
    expect([0, 1, 2, 3, 9].map((n) => pause(60, n))).toEqual([60, 120, 240, 360, 360])
    expect([1, 2, 5].map((n) => pause(15, n))).toEqual([30, 60, 360])
  })

  it("looks at the servers one after the other", async () => {
    const all = [1, 2].map((id) => ({ ...server, id }))
    const { useServerStore } = await import("@/stores/serverStore")
    const most: number[] = []
    const stop = useServerStore.subscribe((s) => most.push(Object.keys(s.reading).length))
    const { looked, said } = await look(all, () => events(done))
    stop()
    expect(looked).toEqual(["/servers/1/sync", "/servers/2/sync"])
    expect(Math.max(...most)).toBe(1)
    expect(said).toEqual([])
  })

  it("does not ask again right after a failure, and says nothing about it", async () => {
    for (const code of ["unreachable", "server_error", "wrong_credentials"]) {
      calls.length = 0
      const refused = () => events({ type: "error", message: "No", code })
      const { said, store } = await look([server], refused)
      expect(said).toEqual([])
      expect(store.tried[1].failures).toBe(1)
      expect((await look([server], refused, "lookAtDue")).looked).toHaveLength(1)
    }
  })

  it("waits its time before it asks a server again that could be read only in part", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    useServerStore.setState({ tried: {} })
    const inPart = () => events({ ...done, complete: false })
    expect((await look([server], inPart)).store.tried[1].failures).toBe(0)
    expect((await look([server], inPart, "lookAtDue")).looked).toHaveLength(1)
  })

  it("forgets the failures once it has worked", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    useServerStore.setState({ servers: [server], tried: { 1: { at: 0, failures: 4 } } })
    expect((await look([server], () => events(done), "lookAtDue")).store.tried).toEqual({})
  })

  it("tells of new songs and leaves the list where it is", async () => {
    const { useSongStore } = await import("@/stores/songStore")
    const again = vi.spyOn(useSongStore.getState(), "refetchSongs")
    const { said } = await look([server], () => events({ ...done, added: 2 }))
    expect(said).toEqual(["2 songs added from Home"])
    expect(again).not.toHaveBeenCalled()
    again.mockRestore()
  })

  it("tells once of songs that were held back", async () => {
    const held = () => events({ ...done, held_back: 312 })
    expect((await look([server], held)).said).toEqual(["312 songs on Home were not there. Aurora has kept them. You can decide in Settings."])
    expect((await look([{ ...server, held_back: 312 }], held)).said).toEqual([])
  })

  it("sends the user's yes only when it was given", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    await look([{ ...server, look_every: 0 }], () => events(done))
    await useServerStore.getState().lookNow(1)
    await useServerStore.getState().lookNow(1, { markGone: true })
    expect(looks()).toEqual(["/servers/1/sync", "/servers/1/sync?mark_gone=true"])
  })

  it("keeps how often, or goes back when it cannot be saved", async () => {
    const { useServerStore } = await import("@/stores/serverStore")
    useServerStore.setState({ servers: [server] })
    fetching(() => answer(200, { data: {} }))
    await useServerStore.getState().setLookEvery(1, 15)
    expect(calls).toEqual([{ url: "/servers/1/look-every", method: "PUT" }])
    expect(useServerStore.getState().servers[0].look_every).toBe(15)
    fetching(() => answer(500, { detail: "no" }))
    await useServerStore.getState().setLookEvery(1, 0)
    expect(useServerStore.getState().servers[0].look_every).toBe(15)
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
      { type: "done", added: 2, updated: 0, restored: 0, missing: 0, held_back: 0, complete: true },
    ]
    const seen: unknown[] = []
    const stop = useServerStore.subscribe((s) => seen.push(s.tags[1]))
    fetching((url) =>
      url.endsWith("/sync") ? new Response(steps.map((x) => `data: ${JSON.stringify(x)}\n\n`).join(""))
      : url.endsWith("/servers") ? answer(200, { data: [storage] }) : answer(200, { data: [], meta: { total: 0 } }))
    await useServerStore.getState().lookNow(1, { quiet: true })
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
