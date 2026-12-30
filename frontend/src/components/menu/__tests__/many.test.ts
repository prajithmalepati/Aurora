import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import { toast } from "@/lib/toast"
import { libraryVersion } from "@/mix/stale"
import { useTagStore } from "@/stores/tagStore"
import type { Song } from "@/types"
import { addToPlaylist, newPlaylist, setTag } from "../actions"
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

  it("make a new playlist and say so once", async () => {
    answer = (path) => (path === "/playlists" ? { id: 7, name: "Walk" } : { added: 3, already_there: [], not_found: [] })
    await newPlaylist(some(many(3)), "Walk")
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('3 songs added to "Walk"')
  })

  it("say how many were not added, and why", async () => {
    answer = () => ({ added: 2, already_there: [3], not_found: [] })
    await addToPlaylist(some(many(3)), walk)
    expect(toast.success).toHaveBeenLastCalledWith('2 songs added to "Evening, walk", 1 not: Song already in playlist')
    answer = () => ({ added: 1, already_there: [2], not_found: [3] })
    await addToPlaylist(some(many(3)), walk)
    expect(toast.success).toHaveBeenLastCalledWith(
      '1 song added to "Evening, walk", 2 not: Song already in playlist, Song not found',
    )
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

describe("a tag on many songs", () => {
  const change = (song_ids: number[]) => ({ id: 4, name: "calm", created_at: "then", song_ids, made: false })

  it("is one request, for those that do not have it", async () => {
    const list = many(500).map((s) => (s.id % 2 ? s : song(s.id, ["calm"])))
    const without = list.filter((s) => s.id % 2).map((s) => s.id)
    answer = () => [change(without)]
    const before = libraryVersion()
    await setTag(list, "calm", true)
    expect(sent).toEqual([["/tags/songs", { song_ids: without, tag_names: ["calm"] }]])
    expect(libraryVersion()).toBe(before + 1)
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Tag "calm" added to 250 songs')
  })

  it("names each of the tags a comma made", async () => {
    answer = () => [change([1, 2]), { ...change([2]), name: "rock" }]
    await setTag(many(2), "calm, rock", true)
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Tags "calm", "rock" added to 2 songs')
  })

  it("is taken off in one request", async () => {
    useTagStore.setState({ tags: [{ id: 4, name: "calm", song_count: 2, created_at: "then" }] })
    answer = () => [change([1, 2])]
    await setTag([song(1, ["calm"]), song(2, ["calm"]), song(3)], "calm", false)
    expect(sent).toEqual([["/tags/songs/remove", { song_ids: [1, 2], tag_ids: [4] }]])
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Tag "calm" removed from 2 songs')
  })

  it("says when it did not work, and shows the songs as they are", async () => {
    answer = () => new ApiError("disk", 500)
    expect(await setTag(many(2), "calm", true)).toHaveLength(2)
    expect(toast.error).toHaveBeenCalledExactlyOnceWith("Failed to add tag")
    expect(toast.success).not.toHaveBeenCalled()
  })
})
