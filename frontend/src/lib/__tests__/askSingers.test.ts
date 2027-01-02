import { beforeEach, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const post = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ api: { post }, getBaseUrl: () => "", withToken: (u: string) => u }))

const song = (id: number, more: Partial<Song> = {}) =>
  ({ id, title: "Boats", artist: "Tide Music", file_path: null, source: "addon:aurora.youtube", external_id: "one", artwork_url: "c.jpg", ...more }) as Song
const settle = () => new Promise((done) => setTimeout(done))

beforeEach(() => {
  vi.resetModules()
  post.mockReset()
})

it("gives a label's song to its singers wherever it stands, and asks once", async () => {
  const { usePlayerStore } = await import("@/stores/playerStore")
  const { useSongStore } = await import("@/stores/songStore")
  const { learn } = await import("@/stores/soughtStore")
  const { libraryVersion } = await import("@/mix/stale")
  const { askSingers } = await import("../askSingers")
  const row = song(7)
  usePlayerStore.setState({ currentSong: row, queue: [row] })
  useSongStore.setState({ songs: [row] })
  post.mockResolvedValue({ data: { artist: "Mira Vale, Ines" } })
  const before = libraryVersion()
  askSingers(row)
  askSingers(row)
  await settle()
  expect(post.mock.calls).toEqual([["/addons/aurora.youtube/singers/one", { artist: "Tide Music" }]])
  const { currentSong, queue } = usePlayerStore.getState()
  expect([currentSong, queue[0], useSongStore.getState().songs[0]].map((s) => [s?.artist, s?.artwork_url])).toEqual(Array(3).fill(["Mira Vale, Ines", "c.jpg"]))
  expect(libraryVersion()).toBe(before + 1)
  // a cover that is learnt later does not bring the label back
  learn(new Map([[7, { cover: "d.jpg" }]]))
  expect(usePlayerStore.getState().currentSong).toMatchObject({ artist: "Mira Vale, Ines", artwork_url: "d.jpg" })
})

it("leaves files, other add-ons and songs whose artist is right alone", async () => {
  const { askSingers } = await import("../askSingers")
  const { libraryVersion } = await import("@/mix/stale")
  askSingers(null)
  askSingers(song(1, { source: "local_scan", external_id: null }))
  askSingers(song(2, { source: "addon:x" }))
  expect(post).not.toHaveBeenCalled()
  post.mockResolvedValue({ data: null })
  const before = libraryVersion()
  askSingers(song(3))
  await settle()
  expect(libraryVersion()).toBe(before)
})
