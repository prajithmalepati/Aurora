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
  post.mockReset().mockResolvedValue({})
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
