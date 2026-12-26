/* A song taken off a playlist comes back to its place. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import type { PlaylistDetail, PlaylistSong } from "@/types"

const undos: { message: string; undo: () => Promise<void> }[] = []
vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn(), undo: (message: string, undo: () => Promise<void>) => undos.push({ message, undo }) },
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
  vi.mocked(api.delete).mockImplementation(async (path) => void (songs = songs.filter((s) => s.id !== idOf(path))))
  vi.mocked(api.post).mockImplementation(async (_, body) => void songs.push(song((body as { song_id: number }).song_id)))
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
