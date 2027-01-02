import { beforeEach, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const post = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ api: { post }, getBaseUrl: () => "", withToken: (u: string) => u }))

let usePlayerStore: (typeof import("@/stores/playerStore"))["usePlayerStore"]
const song = (id: number, more: Partial<Song> = {}) =>
  ({ id, title: `Song ${id}`, file_path: null, source: "addon:aurora.youtube", external_id: `id${-id}`, ...more }) as Song
const queue = () => usePlayerStore.getState().queue.map((s) => s.id)
let askAhead: (typeof import("../askAhead"))["askAhead"]

beforeEach(async () => {
  vi.resetModules()
  post.mockReset().mockResolvedValue({ data: { cover: null } })
  ;({ usePlayerStore } = await import("@/stores/playerStore"))
  ;({ askAhead } = await import("../askAhead"))
  const list = [song(-1), song(-2), song(-3)]
  usePlayerStore.setState({ queue: list, queueIndex: 0, currentSong: list[0], isShuffled: false, originalQueue: [] })
})

it("asks once for a song from YouTube, and for no other", () => {
  askAhead(null)
  askAhead(song(5, { source: "local_scan", file_path: "/m/5.mp3" }))
  askAhead(song(6, { source: "addon:x" }))
  expect(post).not.toHaveBeenCalled()
  for (let i = 0; i < 3; i++) askAhead(song(-2))
  expect(post.mock.calls).toEqual([["/addons/aurora.youtube/ahead/id2", {}]])
  askAhead(song(-3))
  expect(post).toHaveBeenCalledTimes(2)
})

it("takes one that is not there out of the queue, unless only the connection is down", async () => {
  post.mockRejectedValueOnce(Object.assign(new Error("offline"), { status: 502 }))
  askAhead(song(-2))
  await new Promise((r) => setTimeout(r))
  expect(queue()).toEqual([-1, -2, -3])
  post.mockRejectedValueOnce(Object.assign(new Error("gone"), { status: 404 }))
  askAhead(song(-3))
  await new Promise((r) => setTimeout(r))
  expect(queue()).toEqual([-1, -2])
})

it("asks again a little later where there was no answer, and not with every look at the song", async () => {
  vi.useFakeTimers()
  post.mockRejectedValueOnce(Object.assign(new Error("busy"), { status: 429 })).mockResolvedValueOnce({ data: { cover: "c.jpg" } })
  const row = song(9, { external_id: null })
  usePlayerStore.setState({ queue: [row], currentSong: row })
  askAhead(row, { next: true })
  await vi.advanceTimersByTimeAsync(5000)
  askAhead(row)
  askAhead(row, { next: true })
  expect(post).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(6000)
  askAhead(row)
  await vi.advanceTimersByTimeAsync(0)
  expect(usePlayerStore.getState().currentSong?.artwork_url).toBe("c.jpg")
  vi.useRealTimers()
})

it("learns what YouTube has for a song a playlist brought in: its cover, or nothing", async () => {
  const rows = [song(7, { external_id: null }), song(8, { external_id: null })]
  const { useSongStore } = await import("@/stores/songStore")
  useSongStore.setState({ songs: rows })
  usePlayerStore.setState({ queue: rows, currentSong: rows[0] })
  post.mockResolvedValueOnce({ data: { cover: "c.jpg" } })
  askAhead(rows[0])
  await new Promise((r) => setTimeout(r))
  expect(usePlayerStore.getState().currentSong?.artwork_url).toBe("c.jpg")
  post.mockRejectedValue(Object.assign(new Error("nothing"), { status: 404 }))
  askAhead(rows[1])
  await new Promise((r) => setTimeout(r))
  expect(queue()).toEqual([7])
  expect(post.mock.calls.map(([path]) => path)).toEqual(["/songs/7/ahead", "/songs/8/ahead"])
  expect(useSongStore.getState().songs.map((s) => [s.artwork_url, !!s.missing])).toEqual([["c.jpg", false], [undefined, true]])
  askAhead(rows[1])
  expect(post).toHaveBeenCalledTimes(2)
  askAhead(rows[1], { again: true })
  expect(post).toHaveBeenCalledTimes(3)
})

it("says again what comes next when that has changed, as only the last one is fetched", async () => {
  for (const id of [-2, -2, -3, -3, -2]) askAhead(song(id), { next: true })
  await new Promise((r) => setTimeout(r))
  expect(post.mock.calls.map(([path]) => path.at(-1))).toEqual(["2", "3", "2"])
  askAhead(song(-3))
  expect(post).toHaveBeenCalledTimes(3)
})
