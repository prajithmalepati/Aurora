/* A song taken off a playlist comes back to its place. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { PlaylistDetail, PlaylistSong } from "@/types"

const undos: { message: string; undo: () => Promise<void> }[] = []
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/toast", () => ({
  toast: Object.assign(vi.fn(), {
    error: vi.fn(), success: vi.fn(), undo: (message: string, undo: () => Promise<void>) => undos.push({ message, undo }),
  }),
}))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() } }))

/** the server's side of one playlist */
let songs: PlaylistSong[] = []
const song = (id: number, start = 0) => ({ id, start_time_ms: start, end_time_ms: 0 }) as PlaylistSong
const idOf = (path: string) => Number(path.split("/songs/")[1]?.split("/")[0])

beforeEach(async () => {
  undos.length = 0
  songs = [song(1), song(2, 1500), song(3), song(4)]
  vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/playlists" ? [] : { id: 5, songs: [...songs] } }))
  vi.mocked(api.post).mockImplementation(async (path, body) => {
    const { song_ids } = body as { song_ids: number[] }
    if (path === "/playlists/5/songs/batch") return void songs.push(...song_ids.map((id) => song(id)))
    expect(path).toBe("/playlists/5/songs/remove")
    songs = songs.filter((s) => !song_ids.includes(s.id))
    return { data: { removed: song_ids } }
  })
  vi.mocked(api.put).mockImplementation(async (_, body) => {
    songs = (body as { song_ids: number[] }).song_ids.map((id) => songs.find((s) => s.id === id)!)
  })
  vi.mocked(api.patch).mockImplementation(async (path, body) => {
    Object.assign(songs.find((s) => s.id === idOf(path))!, body)
  })
  await usePlaylistStore.getState().fetchPlaylistDetail(5)
})

const ids = () => (usePlaylistStore.getState().activePlaylist as PlaylistDetail).songs.map((s) => s.id)

describe("removing from a playlist", () => {
  it("puts the song back where it was, with its trim", async () => {
    await usePlaylistStore.getState().removeSongsFromPlaylist(5, [2])
    expect(ids()).toEqual([1, 3, 4])
    expect(undos.map((u) => u.message)).toEqual(["Song removed from playlist"])
    await undos[0].undo()
    expect(ids()).toEqual([1, 2, 3, 4])
    expect(songs[1].start_time_ms).toBe(1500)
  })

  it("says it once for several songs and brings them all back", async () => {
    await usePlaylistStore.getState().removeSongsFromPlaylist(5, [4, 2, 3])
    expect(undos.map((u) => u.message)).toEqual(["3 songs removed from playlist"])
    await undos[0].undo()
    expect(ids()).toEqual([1, 2, 3, 4])
  })

  it("brings all of them back when a trim is refused", async () => {
    const patch = vi.mocked(api.patch).getMockImplementation()!
    songs[2].start_time_ms = 900
    await usePlaylistStore.getState().fetchPlaylistDetail(5)
    await usePlaylistStore.getState().removeSongsFromPlaylist(5, [2, 3, 4])
    vi.mocked(api.patch).mockImplementation(async (path, body) => {
      if (idOf(path) === 2) throw new Error("start_time_ms must be less than end_time_ms")
      return patch(path, body)
    })
    await undos[0].undo()
    expect(ids()).toEqual([1, 2, 3, 4])
    expect(songs.map((s) => s.start_time_ms)).toEqual([0, 0, 900, 0])
    expect(toast.error).toHaveBeenCalledWith("A trim could not be put back")
  })
})

describe("waiting rows", () => {
  const row = (id: number, position: number) => ({ id, position, title: `w${id}`, artist: "", album: null, duration: null, maybe: null })

  it("stay where they are when a song beside them comes back", async () => {
    songs = [1, 2, 3].map((id) => ({ ...song(id), position: id === 1 ? 0 : id }))
    const waiting = [row(7, 1)]
    vi.mocked(api.get).mockImplementation(async (path) => ({
      data: path === "/playlists" ? [] : { id: 5, songs: songs.map((s, i) => ({ ...s, position: s.position ?? 10 + i })), waiting },
    }))
    await usePlaylistStore.getState().fetchPlaylistDetail(5)
    await usePlaylistStore.getState().removeSongsFromPlaylist(5, [2])
    await undos[0].undo()
    expect(vi.mocked(api.put).mock.lastCall?.[1]).toEqual({ song_ids: [1, 2, 3], waiting: [[7, 1]] })
  })

  it("come back to their place with Undo, once", async () => {
    songs = [{ ...song(1), position: 0 }, { ...song(2), position: 2 }]
    const removed = { ...row(7, 1), refused: [9], added_at: "x" }
    const list = (waiting: ReturnType<typeof row>[]) => ({ id: 5, songs, waiting })
    vi.mocked(api.get).mockImplementation(async (path) => ({ data: path === "/playlists" ? [] : list([row(7, 1)]) }))
    vi.mocked(api.delete).mockResolvedValue({ data: list([]), meta: { removed } })
    vi.mocked(api.post).mockClear().mockResolvedValue({ data: list([row(8, 1)]), meta: { id: 8 } })
    const waiting = () => usePlaylistStore.getState().activePlaylist?.waiting?.map((w) => [w.id, w.position])
    await usePlaylistStore.getState().fetchPlaylistDetail(5)
    await usePlaylistStore.getState().removeWaiting(5, 7)
    expect(waiting()).toEqual([])
    expect(undos.map((u) => u.message)).toEqual(["Song removed from playlist"])
    await Promise.all([undos[0].undo(), undos[0].undo()])
    expect(api.post).toHaveBeenCalledExactlyOnceWith("/playlists/5/waiting", removed)
    expect(waiting()).toEqual([[8, 1]])
  })

  it("offer no Undo when the removal failed", async () => {
    vi.mocked(api.delete).mockRejectedValue(new Error("gone"))
    await usePlaylistStore.getState().removeWaiting(5, 7)
    expect(undos).toEqual([])
    expect(toast.error).toHaveBeenCalledWith("gone")
  })

  it("tell once that songs found their place, and the open list is read again", async () => {
    vi.mocked(api.get).mockImplementation(async (path) =>
      path === "/playlists" ? { data: [], meta: { placed: 2 } } : { data: { id: 5, songs: [song(9)] } })
    await usePlaylistStore.getState().fetchPlaylists()
    expect(toast).toHaveBeenCalledExactlyOnceWith("2 songs found their place in your playlists")
    await vi.waitFor(() => expect(ids()).toEqual([9]))
  })
})
