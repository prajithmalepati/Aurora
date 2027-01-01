import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useEffect } from "react"
import { act, draw, takeDown } from "@/test/miniDom"
import { useFolders } from "../groups/useFolders"
import { findSettings, type Setting } from "../setting"
import { SettingRow } from "../SettingRow"

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  newSongs: vi.fn(),
  playlists: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))
vi.mock("@/lib/api", () => ({
  api: { get: h.get, post: h.post, delete: async () => ({}) },
  ApiError: class extends Error {},
  askServer: (path: string, init: RequestInit) => fetch(`http://sidecar/api${path}`, init),
}))
vi.mock("@/lib/toast", () => ({ toast: h.toast }))
vi.mock("@/mix/stale", () => ({ libraryChanged: vi.fn() }))
vi.mock("@/stores/importStore", () => ({ showNewSongs: h.newSongs, showNewSongsLater: vi.fn(), useImportStore: {} }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ fetchPlaylists: h.playlists }) } }))
vi.mock("@/stores/songStore", () => ({ useSongStore: {} }))
vi.mock("@/components/songs/AddSongDialog", () => ({ AddSongDialog: () => null }))
vi.mock("@/components/menu/menuProps", () => ({ menuProps: () => ({}) }))
vi.mock("../useLibraryFile", () => ({ useLibraryFile: () => ({ settings: [], dialogs: null }) }))
vi.mock("../useTagFile", () => ({ useTagFile: () => ({ settings: [], dialogs: null }) }))
vi.mock("../useTidyTags", () => ({ useTidyTags: () => ({ settings: [], dialogs: null }) }))

const music = { id: 1, folder_path: "/m/Music", is_active: true, last_scan_at: null, created_at: "2026-01-01 00:00:00", exists: true, song_count: 2, folder_playlists: false }
/** what the server says about the watched folders */
let watched: (typeof music)[] = []

function Rows() {
  return useFolders().settings.map((s) => <SettingRow key={s.id} setting={s} />)
}

beforeEach(() => {
  vi.clearAllMocks()
  watched = [music]
  h.get.mockImplementation(async (url: string) => (url === "/watch" ? { data: watched.map((f) => ({ ...f })) } : { data: { folders: [] } }))
})
afterEach(async () => {
  await takeDown()
  vi.unstubAllGlobals()
})

describe("Look now", () => {
  const nothing = { type: "done", imported: 0, new_songs: 0, moved: 0, replaced: 0, skipped_exact: 6, playlists_created: 0 }
  /** Presses Look now; by its end the folder has `count` songs. */
  const look = async (count: number, done: object) => {
    const view = await draw(<Rows />)
    vi.stubGlobal("fetch", async () => {
      watched = [{ ...music, song_count: count }]
      return new Response(`data: ${JSON.stringify({ ...nothing, ...done })}\n\n`)
    })
    await view.press("Look now")
    await act(() => vi.waitFor(() => expect(h.newSongs).toHaveBeenCalled()))
    return h.toast.success.mock.calls
  }

  it("counts the songs the watcher took in a moment before", async () => {
    expect(await look(6, {})).toEqual([["4 songs added from Music"]])
  })

  it("does not count its own songs twice", async () => {
    expect(await look(6, { imported: 3, new_songs: 3 })).toEqual([["4 songs added from Music"]])
  })

  it("says that nothing is new when nothing came", async () => {
    expect(await look(2, {})).toEqual([["Nothing new in Music"]])
  })
})

describe("Playlists from a watched folder", () => {
  const NAME = "Playlists from Music"
  type View = Awaited<ReturnType<typeof draw>>
  const at = (view: View) => ({ on: view.button(NAME)!["aria-checked"], waits: view.button(NAME)!.disabled })

  it("stands right under every folder that is there, and is found by the search", async () => {
    watched = [music, { ...music, id: 2, folder_path: "/m/Old", exists: false }, { ...music, id: 3, folder_path: "/m/Pop" }]
    let settings: Setting[] = []
    function Probe() {
      const now = useFolders().settings
      useEffect(() => void (settings = now))
      return null
    }
    await draw(<Probe />)
    expect(settings.map((s) => s.name).slice(0, 5)).toEqual(["Music", NAME, "Old", "Pop", "Playlists from Pop"])
    expect(new Set(settings.map((s) => s.id)).size).toBe(settings.length)
    expect(findSettings(settings, "playlists music", () => "Music folders")[0].name).toBe(NAME)
  })

  it("makes the missing ones when it is turned on, and waits until they are there", async () => {
    let made = () => {}
    h.post.mockReturnValue(new Promise((done) => (made = () => done({ data: { created: 2 } }))))
    const view = await draw(<Rows />)
    expect(at(view)).toEqual({ on: false, waits: false })

    await view.press(NAME)
    expect(h.post).toHaveBeenCalledExactlyOnceWith("/folders/playlists", { path: "/m/Music" })
    expect(at(view).waits).toBe(true)

    watched = [{ ...music, folder_playlists: true }]
    await act(async () => made())
    expect(at(view)).toEqual({ on: true, waits: false })
    expect(h.playlists).toHaveBeenCalledOnce()
    expect(h.toast.success).toHaveBeenCalledWith("Made 2 playlists")
  })

  it("only forgets the wish when it is turned off", async () => {
    watched = [{ ...music, folder_playlists: true }]
    h.post.mockImplementation(async () => void (watched = [music]))
    const view = await draw(<Rows />)
    await view.press(NAME)
    expect(h.post).toHaveBeenCalledExactlyOnceWith("/watch", { path: "/m/Music", folder_playlists: false })
    expect(at(view)).toEqual({ on: false, waits: false })
  })

  it("is still on when a folder is removed and brought back", async () => {
    watched = [{ ...music, folder_playlists: true }]
    h.post.mockResolvedValue({ data: {} })
    const view = await draw(<Rows />)
    await view.press("Remove Music")
    const [, { action }] = h.toast.mock.calls[0]
    await act(async () => action.onClick())
    expect(h.post).toHaveBeenCalledExactlyOnceWith("/watch", { path: "/m/Music", folder_playlists: true })
  })

  it.each([true, false])("shows what the server holds after a failure (it was %s)", async (was) => {
    watched = [{ ...music, folder_playlists: was }]
    h.post.mockRejectedValue(new Error("disk full"))
    const view = await draw(<Rows />)
    await view.press(NAME)
    expect(at(view)).toEqual({ on: was, waits: false })
    expect(h.toast.error).toHaveBeenCalledOnce()
    expect(h.get.mock.calls.filter(([url]) => url === "/watch")).toHaveLength(2)
  })
})
