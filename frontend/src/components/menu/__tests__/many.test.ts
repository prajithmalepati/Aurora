import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import { libraryVersion } from "@/mix/stale"
import type { Song } from "@/types"
import { addToPlaylist } from "../actions"
import { songsTarget } from "../targets"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))

type Target = Parameters<typeof addToPlaylist>[0]
const song = (id: number, tags: string[] = []) => ({ id, title: `Song ${id}`, tags }) as unknown as Song
const many = (n: number) => Array.from({ length: n }, (_, i) => song(i + 1))
const some = (list: Song[]) => songsTarget(list) as Target
const walk = { id: 7, name: "Evening, walk" }

/** What the server says to a write; what changes the library is kept in `sent`. */
let answer: (path: string) => unknown
let sent: [string, unknown][]

beforeEach(() => {
  sent = []
  vi.restoreAllMocks()
  vi.stubGlobal("fetch", async (url: string, { method = "GET", body }: RequestInit = {}) => {
    const path = url.split("/api")[1]
    let data: unknown = []
    if (path === "/songs/by-ids") data = (JSON.parse(body as string) as { ids: number[] }).ids.map((id) => song(id))
    else if (method !== "GET") {
      sent.push([path, JSON.parse(body as string)])
      data = answer(path)
      if (data instanceof ApiError) {
        const { status, message } = data
        return { ok: false, status, json: async () => ({ detail: message }) }
      }
    }
    return { ok: true, json: async () => ({ data }) }
  })
  vi.spyOn(toast, "success").mockReturnValue(1)
  vi.spyOn(toast, "error").mockReturnValue(1)
})

describe("many songs into a playlist", () => {
  it("go in one request, in their order, and the library changes once", async () => {
    answer = () => ({ added: 500, already_there: [], not_found: [] })
    const before = libraryVersion()
    const list = many(500).reverse()
    await addToPlaylist(some(list), walk)
    expect(sent).toEqual([["/playlists/7/songs/batch", { song_ids: list.map((s) => s.id) }]])
    expect(libraryVersion()).toBe(before + 1)
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('500 songs added to "Evening, walk"')
  })

  it("say how many were not added, and why", async () => {
    answer = () => ({ added: 2, already_there: [3], not_found: [] })
    await addToPlaylist(some(many(3)), walk)
    expect(toast.success).toHaveBeenLastCalledWith('2 songs added to "Evening, walk", 1 not: Song already in playlist')
    answer = () => ({ added: 0, already_there: [], not_found: [1] })
    await addToPlaylist(some(many(1)), walk)
    expect(toast.error).toHaveBeenLastCalledWith('Failed to add to "Evening, walk": Song not found')
  })

  it("say why nothing was added", async () => {
    answer = () => new ApiError("Playlist not found", 404)
    await addToPlaylist(some(many(2)), walk)
    expect(toast.error).toHaveBeenLastCalledWith('Failed to add to "Evening, walk": Playlist not found')
    sent = []
    await addToPlaylist(some([]), walk)
    expect(sent).toEqual([])
  })
})
