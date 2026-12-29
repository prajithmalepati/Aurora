import { beforeEach, describe, expect, it, vi } from "vitest"
import { changesLibrary } from "@/mix/stale"
import { bringInFile, bringInLists, cutSaid, isFromSpotify, type FoundList } from "../moveIn"

const h = vi.hoisted(() => ({
  upload: vi.fn(),
  fetchPlaylists: vi.fn(async () => {}),
  takeBack: vi.fn(async (): Promise<string[]> => []),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}))
vi.mock("@/lib/api", () => ({ api: { postUpload: h.upload } }))
vi.mock("@/lib/toast", () => ({ toast: h.toast }))
vi.mock("@/stores/playlistStore", () => ({ usePlaylistStore: { getState: () => ({ fetchPlaylists: h.fetchPlaylists, takeBack: h.takeBack }) } }))

const list = (name: string): FoundList => ({
  name, here: 1, name_taken: false, cut: null,
  songs: [{ title: "Low Tide", artist: "Mira Vale", album: null, duration: 235, isrc: null }],
})
const made = (playlist_id: number, name: string, unmatched_paths: string[] = []) =>
  ({ data: { playlist_id, name, matched_count: 1, unmatched_paths, stamp: `s${playlist_id}` } })

beforeEach(() => vi.clearAllMocks())

describe("bringing in what was found", () => {
  it("sends each list as Aurora's own file, and Undo takes all of them away", async () => {
    h.upload.mockResolvedValueOnce(made(7, "A")).mockResolvedValueOnce(made(8, "B", ["x", "y"]))
    const steps: number[] = []
    await bringInLists([list("A"), list("B")], (n) => steps.push(n))
    expect(steps).toEqual([1, 2])
    const [path, form] = h.upload.mock.calls[0] as [string, FormData]
    expect(path).toBe("/playlists/import")
    expect(JSON.parse(await (form.get("file") as File).text())).toEqual({ playlist: { name: "A" }, songs: list("A").songs })
    const [said, { action }] = h.toast.success.mock.calls[0]
    expect(said).toBe("2 playlists came in, with 2 songs of yours. 2 songs wait as gray rows until they are in your library.")
    action.onClick()
    expect(h.takeBack).toHaveBeenCalledExactlyOnceWith([{ id: 7, stamp: "s7" }, { id: 8, stamp: "s8" }])
  })

  it("says how far it came when one fails, with Undo for those", async () => {
    h.upload.mockResolvedValueOnce(made(7, "A")).mockRejectedValueOnce(new Error("The disk is full"))
    await bringInLists([list("A"), list("B"), list("C")])
    expect(h.upload).toHaveBeenCalledTimes(2)
    const [said, { action }] = h.toast.error.mock.calls[0]
    expect(said).toBe("The disk is full. 1 of 3 playlists came in.")
    action.onClick()
    expect(h.takeBack).toHaveBeenCalledWith([{ id: 7, stamp: "s7" }])
  })

  it("a file has Undo too", async () => {
    h.upload.mockResolvedValueOnce(made(9, "Road"))
    await bringInFile(new File(["x"], "Road.m3u"))
    const [said, { action }] = h.toast.success.mock.calls[0]
    expect(said).toBe("“Road” is there, with 1 song")
    action.onClick()
    expect(h.takeBack).toHaveBeenCalledWith([{ id: 9, stamp: "s9" }])
  })

  it("says in one message what is missing, so that nothing covers Undo", async () => {
    h.upload.mockResolvedValueOnce(made(9, "Road", ["x"]))
    await bringInFile(new File(["x"], "Road.m3u"))
    expect(h.toast).not.toHaveBeenCalled()
    expect(h.toast.success.mock.calls[0][0]).toBe(
      "“Road” is there, with 1 song. 1 song is not in your library yet. Its row is gray, and fills in when the song arrives.",
    )
  })

  it("Undo says which playlist stays because it was changed since", async () => {
    h.upload.mockResolvedValueOnce(made(9, "Road"))
    await bringInFile(new File(["x"], "Road.m3u"))
    h.takeBack.mockResolvedValueOnce(["Road trip"])
    h.toast.success.mock.calls[0][1].action.onClick()
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledWith("“Road trip” was changed since, so it stays"))
  })

  it("songs it is not sure about are not counted as missing", async () => {
    h.upload.mockResolvedValueOnce(made(7, "A")).mockResolvedValueOnce({ data: { ...made(8, "B", ["x", "y"]).data, unsure_count: 1 } })
    await bringInLists([list("A"), list("B")])
    expect(h.toast.success.mock.calls[0][0]).toBe(
      "2 playlists came in, with 2 songs of yours. 1 song waits as a gray row until it is in your library. Aurora is not sure about 1 song. Open the playlists to answer.",
    )
  })
})

it("tells Spotify's files from others by their names", () => {
  const names = ["my_spotify_data.zip", "Playlist1.json", "Playlist12 (1).json", "YourLibrary.json", "playlist.json", "Road.aurora.json", "Playlist1.csv"]
  expect(names.map(isFromSpotify)).toEqual([true, true, true, true, false, false, false])
})

it("says that a list is longer than what its service shows", () => {
  expect(cutSaid("Spotify", { first: 100, of: null })).toBe(
    "Spotify shows only the first 100 songs of a list. This one may be longer. To get all of them, bring in Spotify's download or a CSV file.",
  )
  expect(cutSaid("Apple Music", { first: 300, of: 412 })).toBe(
    "Apple Music shows only the first 300 of the 412 songs in this list. To get all of them, bring in a CSV file.",
  )
})

it("looking at a list changes nothing in the library", () => {
  expect(changesLibrary("POST", "/playlists/look/link")).toBe(false)
  expect(changesLibrary("POST", "/playlists/import")).toBe(true)
})
