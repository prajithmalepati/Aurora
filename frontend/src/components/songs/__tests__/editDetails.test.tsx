import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.hoisted(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} })
})
vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), put: vi.fn(), post: vi.fn() } }))
vi.mock("@/components/menu/actions", () => ({ refresh: vi.fn() }))
vi.mock("@/lib/toast", () => ({ toast: { undo: vi.fn(), error: vi.fn() } }))
// the dialog's frame draws in a portal, which a render to text does not have
vi.mock("@/components/ui/dialog", () => {
  const Plain = ({ children }: { children: React.ReactNode }) => <div>{children}</div>
  return { Dialog: Plain, DialogContent: Plain, DialogDescription: Plain, DialogFooter: Plain, DialogHeader: Plain, DialogTitle: Plain }
})

import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { usePlayerStore } from "@/stores/playerStore"
import { saveDetails } from "../editDetails"
import { EditSongDialog } from "../EditSongDialog"

const song = (id: number, more: Partial<Song> = {}) =>
  ({ id, title: `T${id}`, artist: "A", album: "Al", year: 2000, genre: null, source: "local_scan", file_path: "/m/a.flac", tags: [], playlists: [], ...more }) as Song

const draw = (songs: Song[]) => {
  const box = renderToStaticMarkup(<EditSongDialog songs={songs} onClose={() => {}} />)
  const labels = [...box.matchAll(/<label for="edit-([a-z_]+)"/g)].map((m) => m[1])
  return { box, labels }
}

describe("Edit details", () => {
  it("has the eight fields of one song, each with its label", () => {
    const { box, labels } = draw([song(1, { edited: true })])
    expect(labels).toEqual(["title", "artist", "album", "album_artist", "year", "genre", "track_number", "disc_number"])
    for (const id of labels) expect(box).toContain(`id="edit-${id}"`)
    expect(box).toContain("Changed in Aurora only. Your files stay as they are.")
    expect(box).toContain("Use the file&#x27;s details")
  })

  it("is about the song's details only: playlists are in its menu", () => {
    expect(draw([song(1)]).box).not.toMatch(/playlist/i)
  })

  it("offers several songs what they can share, and says where they differ", () => {
    const { box, labels } = draw([song(1), song(2, { album: "Other" })])
    expect(labels).toEqual(["artist", "album", "album_artist", "year", "genre"])
    expect(box.match(/Different in these songs/g)).toHaveLength(1)
    expect(box).toContain("Edit details of 2 songs")
    expect(box).not.toContain("Use the file")
  })

  it("goes back only where something was typed, and to where the words came from", () => {
    expect(draw([song(1)]).box).not.toContain("Use the")
    expect(draw([song(1, { source: "addon:x", file_path: null, edited: true })]).box).not.toContain("Use the")
    expect(draw([song(1, { source: "server:1", file_path: null, edited: true })]).box).toContain("Use the server&#x27;s details")
  })
})

describe("saving", () => {
  const changed = song(1, { title: "New", artists: null })

  beforeEach(() => {
    vi.clearAllMocks()
    usePlayerStore.setState({ currentSong: song(1, { start_time_ms: 5 }), queue: [song(1), song(2)], originalQueue: [song(1)], queueHistory: [] })
    vi.mocked(api.put).mockResolvedValue({ data: { songs: [changed], before: [{ id: 1 }] } })
    vi.mocked(api.post).mockResolvedValue({ data: { songs: [song(1)], before: [] } })
  })

  it("renames the playing song and its places in the queue, and Undo names them back", async () => {
    await saveDetails([1], { title: "New" })
    let state = usePlayerStore.getState()
    expect(state.currentSong).toMatchObject({ id: 1, title: "New", start_time_ms: 5 })
    expect(state.queue.map((s) => s.title)).toEqual(["New", "T2"])
    expect(state.originalQueue[0].title).toBe("New")

    vi.mocked(toast.undo).mock.calls[0][1]()
    await vi.waitFor(() => expect(usePlayerStore.getState().currentSong?.title).toBe("T1"))
    state = usePlayerStore.getState()
    expect(api.post).toHaveBeenCalledWith("/songs/details/restore", { before: [{ id: 1 }] })
    expect(state.queue.map((s) => s.title)).toEqual(["T1", "T2"])
  })

  it("says nothing when nothing changed", async () => {
    vi.mocked(api.put).mockResolvedValue({ data: { songs: [song(1)], before: [] } })
    await saveDetails([1], { title: "T1" })
    expect(toast.undo).not.toHaveBeenCalled()
  })
})
