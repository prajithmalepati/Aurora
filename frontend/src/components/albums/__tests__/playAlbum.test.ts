import { beforeEach, describe, expect, it, vi } from "vitest"
import { playAlbum } from "../playAlbum"
import { run } from "@/components/menu/actions"
import { albumTarget } from "@/components/menu/targets"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), post: vi.fn() } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), undo: vi.fn() } }))

const song = (id: number) => ({ id, title: `Song ${id}`, album: "Harbor", file_path: `/m/${id}.flac`, source: "local_scan" }) as Song
const settle = () => new Promise<void>((done) => setTimeout(done))
const album = { album_name: "Harbor", album_artist: "A", song_count: 1 } as never

let answer: (songs: Song[]) => Promise<void>

beforeEach(() => {
  vi.mocked(toast.error).mockClear()
  usePlayerStore.getState().stop()
  vi.mocked(api.get).mockImplementation(() => new Promise((resolve) => {
    answer = (songs) => (resolve({ data: { songs } }), settle())
  }) as never)
})

const playing = () => usePlayerStore.getState().currentSong?.id
const playX = () => usePlayerStore.getState().playSong(song(9), [song(9)])

const ways = {
  cover: () => void playAlbum(album),
  menu: () => run("play", albumTarget({ name: "Harbor", artist: "A" })),
}

describe.each(Object.entries(ways))("Play on an album (%s)", (_, press) => {
  it("plays it and remembers where from", async () => {
    press()
    await answer([song(1)])
    expect(playing()).toBe(1)
    expect(usePlayerStore.getState().queueFrom).toEqual({ kind: "album", name: "Harbor", by: "A" })
  })

  it("leaves alone what was started since", async () => {
    press()
    playX()
    await answer([song(1)])
    expect(playing()).toBe(9)
  })

  it("says when nothing can play", async () => {
    press()
    await answer([])
    expect(toast.error).toHaveBeenCalledWith("No playable files")
  })
})

describe("an album that cannot be read", () => {
  it.each(Object.entries(ways))("is said (%s)", async (_, press) => {
    vi.mocked(api.get).mockRejectedValueOnce(new Error("no"))
    press()
    await settle()
    expect(toast.error).toHaveBeenCalledWith("no")
  })
})
