import { beforeEach, describe, expect, it, vi } from "vitest"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
  vi.stubGlobal("window", globalThis)
})

import { itemsFor } from "@/components/menu/items"
import { albumTarget, playlistTarget } from "@/components/menu/targets"
import { followKept, nextLook, useKept, type KeptStatus } from "@/stores/keptStore"
import { useServerStore } from "@/stores/serverStore"
import type { Server } from "@/types"

const list = { id: 4, playlist_id: 1, album: null, album_artist: "", songs: 3, kept: 1 }
const status: KeptStatus = { lists: [list], here: [], bytes: 0, limit: null, left: 2, stopped: null }
const offer = {
  playlists: [1, 2],
  albums: [
    { album: "Hits", album_artist: "A" },
    { album: "Hits", album_artist: "B" },
    { album: "Comp", album_artist: "Various Artists" },
  ],
}
const calls: { url: string; method: string; body: unknown }[] = []

beforeEach(() => {
  vi.useFakeTimers()
  calls.length = 0
  useKept.setState({ status, offer })
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url).replace(/^.*\/api/, ""), method: init?.method ?? "GET", body: init?.body && JSON.parse(String(init.body)) })
    return new Response(JSON.stringify({ data: String(url).endsWith("/offer") ? offer : status }))
  })
})

const labels = (t: Parameters<typeof itemsFor>[0]) => itemsFor(t).flat().map((i) => i.label)
const playlist = (id: number) => labels(playlistTarget({ id, name: "p", song_count: 3 }))
const album = (name: string, artist: string) => labels(albumTarget({ name, artist }))

describe("the menu", () => {
  it("offers to keep lists with songs of a server, and to stop keeping those that are kept", () => {
    expect(playlist(2)).toContain("Keep on this computer")
    expect(playlist(1)).toContain("Stop keeping")
    expect(playlist(1)).not.toContain("Keep on this computer")
    for (const words of [playlist(3), album("Own", "A")]) {
      expect(words).not.toContain("Keep on this computer")
      expect(words).not.toContain("Stop keeping")
    }
  })

  it("tells albums of one name apart, and finds one under a song's artist", () => {
    useKept.setState({ status: { ...status, lists: [{ ...list, playlist_id: null, album: "Hits", album_artist: "B" }] } })
    expect(album("Hits", "B")).toContain("Stop keeping")
    expect(album("Hits", "A")).toContain("Keep on this computer")
    expect(album("Hits", "C")).not.toContain("Keep on this computer")
    expect(album("Comp", "Somebody")).toContain("Keep on this computer")
  })

  it("offers nothing until the server has said what it keeps", () => {
    useKept.setState({ status: null })
    expect(playlist(2)).not.toContain("Keep on this computer")
  })
})

describe("the store", () => {
  it("asks for the album as the wall names it, and stops by the list's id", async () => {
    await useKept.getState().keep({ album: "Comp", artist: "Somebody" }, "Comp")
    expect(calls[0]).toEqual({ url: "/kept", method: "POST", body: { album: "Comp", album_artist: "Various Artists" } })
    await useKept.getState().stop({ playlist: 1 }, "p")
    expect(calls[1]).toMatchObject({ url: "/kept/4", method: "DELETE" })
  })

  it("reads again soon while songs come, later when it is stopped, and not when all is done", () => {
    expect(nextLook(status)).toBe(2000)
    expect(nextLook({ ...status, stopped: "unreachable" })).toBe(15000)
    expect(nextLook({ ...status, left: 0, lists: [{ ...list, kept: 3 }] })).toBeNull()
    expect(nextLook({ ...status, left: 0, lists: [] })).toBeNull()
    expect(nextLook(null)).toBeNull()
  })

  it("asks nothing without a server", async () => {
    useServerStore.setState({ servers: [] })
    const stop = followKept()
    await vi.advanceTimersByTimeAsync(5000)
    expect(calls).toEqual([])
    expect(useKept.getState().status).toBeNull()
    useServerStore.setState({ servers: [{ id: 1 } as Server] })
    await vi.advanceTimersByTimeAsync(600)
    expect(calls.map((c) => c.url)).toEqual(["/kept", "/kept/offer"])
    stop()
  })
})
