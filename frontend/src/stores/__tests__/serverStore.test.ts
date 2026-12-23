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
    const data = { songs: 2, tags: 1, playlist_entries: 0 }
    fetching((url) => (url.endsWith("/servers/1") ? answer(409, { detail: "needs confirm", data }) : answer(200, { data })))
    expect(await useServerStore.getState().footprint(1)).toEqual(data)
    expect(useServerStore.getState().servers).toHaveLength(1)
    await useServerStore.getState().remove(1)
    expect(useServerStore.getState().servers).toHaveLength(0)
    expect(calls).toContainEqual({ url: "/servers/1?confirm=true", method: "DELETE" })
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

  it("about removing", async () => {
    const { removalText } = await import("@/stores/serverStore")
    expect(removalText({ songs: 1200, tags: 1, playlist_entries: 3 })).toBe(
      "This takes 1,200 songs, 1 tag on them and 3 places in playlists out of your library. This cannot be undone. Nothing changes on the server.",
    )
    expect(removalText({ songs: 0, tags: 0, playlist_entries: 0 })).toBe(
      "It has no songs in your library. This cannot be undone. Nothing changes on the server.",
    )
  })
})
