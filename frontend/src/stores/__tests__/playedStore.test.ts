import { beforeEach, expect, it, vi } from "vitest"
import type { Addon, Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const api = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u }))

const { followPlayed, keepPlayed, usePlayed } = await import("@/stores/playedStore")
const { useAddonStore } = await import("@/stores/addonStore")
const { usePlayerStore } = await import("@/stores/playerStore")

const YT = "aurora.youtube"
const source = (more: Partial<Addon>) => useAddonStore.setState({ addons: [{ id: YT, built_in: true, enabled: true, ready: false, ...more } as Addon] })
const says = (ids: number[], on = true) => ({ data: { on, songs: ids.length, bytes: ids.length, limit: null, here: ids, folder: "", reachable: true } })
const settle = () => new Promise((r) => setTimeout(r))

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(says([1]))
  usePlayed.setState({ status: null, here: new Set() })
  useAddonStore.setState({ addons: [] })
})

it("knows which songs are kept once YouTube is there, also without yt-dlp", async () => {
  const stop = followPlayed()
  expect(api.get).not.toHaveBeenCalled()
  source({})
  await settle()
  expect([...usePlayed.getState().here]).toEqual([1])
  stop()
})

it("looks again after a song from YouTube, and after no other", async () => {
  source({})
  const stop = followPlayed()
  await settle()
  const song = (id: number, of: string) => usePlayerStore.setState({ currentSong: { id, source: of } as Song })
  song(-1, `addon:${YT}`)
  song(2, "local_scan")
  await settle()
  expect(api.get).toHaveBeenCalledTimes(2)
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
