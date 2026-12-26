import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import { useFolders } from "../groups/useFolders"
import { SettingRow } from "../SettingRow"

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  newSongs: vi.fn(),
  playlists: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))
vi.mock("@/lib/api", () => ({
  api: { get: h.get, post: h.post },
  ApiError: class extends Error {},
  getAuroraToken: () => undefined,
  getBaseUrl: () => "http://sidecar",
}))
vi.mock("@/lib/toast", () => ({ toast: h.toast }))
vi.mock("@/mix/stale", () => ({ libraryChanged: vi.fn() }))
vi.mock("@/stores/importStore", () => ({ showNewSongs: h.newSongs, showNewSongsLater: vi.fn(), useImportStore: {} }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ fetchPlaylists: h.playlists }) } }))
vi.mock("@/stores/songStore", () => ({ useSongStore: {} }))
vi.mock("@/components/songs/AddSongDialog", () => ({ AddSongDialog: () => null }))
vi.mock("@/components/menu/menuProps", () => ({ menuProps: () => ({}) }))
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
