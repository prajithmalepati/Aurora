import { beforeEach, expect, it, vi } from "vitest"
import type { Addon, Song, WaitingSong } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u }))

const { followPlayed, keepPlayed, usePlayed } = await import("@/stores/playedStore")
const { useAddonStore } = await import("@/stores/addonStore")
const { usePlayerStore } = await import("@/stores/playerStore")
const { buildPlaylistQueue } = await import("@/lib/playlistQueue")

const YT = "aurora.youtube"
const source = (more: Partial<Addon>) => useAddonStore.setState({ addons: [{ id: YT, built_in: true, enabled: true, ready: false, ...more } as Addon] })
const row = (id: number, video: string): WaitingSong =>
  ({ id, position: id, title: `Gone ${id}`, artist: "Mira Vale", album: null, duration: 200, maybe: null, outside: { id: video, cover: null } })
const says = (ids: string[], on = true) => ({ data: { on, songs: ids.length, bytes: ids.length, limit: null, here: { [YT]: ids }, folder: "", reachable: true } })
const settle = () => new Promise((r) => setTimeout(r))
const played = () => buildPlaylistQueue([row(1, "one"), row(2, "two")], null).map((s) => [s.title, s.source])

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(says(["one"]))
  usePlayed.setState({ status: null, from: new Map() })
  useAddonStore.setState({ addons: [] })
})

it("without yt-dlp the kept rows of a playlist still play, and none while YouTube is switched off", async () => {
  const stop = followPlayed()
  expect(api.get).not.toHaveBeenCalled()
  source({})
  await settle()
  expect(played()).toEqual([["Gone 1", `addon:${YT}`]])
  source({ enabled: false })
  expect(played()).toEqual([])
  stop()
})

it("looks again after a song from YouTube, and the same songs are the same map", async () => {
  source({})
  const stop = followPlayed()
  await settle()
  const { from } = usePlayed.getState()
  const song = (id: number, of: string) => usePlayerStore.setState({ currentSong: { id, source: of } as Song })
  song(-1, `addon:${YT}`)
  song(2, "local_scan")
  await settle()
  expect(api.get).toHaveBeenCalledTimes(2)
  expect(usePlayed.getState().from).toBe(from)
  song(3, "local_scan")
  expect(api.get).toHaveBeenCalledTimes(2)
  stop()
})

it("shows what is there when it could not be switched off", async () => {
  source({})
  api.put.mockRejectedValue(new Error("no"))
  await expect(keepPlayed(false)).rejects.toThrow("no")
  expect(usePlayed.getState().status?.songs).toBe(1)
})
