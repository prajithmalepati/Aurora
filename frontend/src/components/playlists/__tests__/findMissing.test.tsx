import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Addon, PlaylistDetail, PlaylistSong } from "@/types"
import type { Finding } from "@/stores/findingStore"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("Element", class {})
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), undo: vi.fn() }))
vi.mock("@/lib/toast", () => ({ toast }))

const { FindMissing } = await import("../FindMissing")
const { useAddonStore } = await import("@/stores/addonStore")
const { usePlaylistStore } = await import("@/stores/playlistStore")

const YT = "aurora.youtube"
const song = (id: number, more: Partial<PlaylistSong> = {}) =>
  ({ id, position: id, title: `Song ${id}`, artist: "Mira Vale", source: `addon:${YT}`, file_path: null, artwork_url: null, tags: [], ...more }) as PlaylistSong
let run = 0
const finding = (more: Partial<Finding>): Finding =>
  ({ run, playlist_id: 3, total: 3, done: 0, found: 0, stage: "running", until: null, said: null, news: [], next: 0, ...more })
/** What the server says from now on. */
const says = (now: Finding | null) => api.get.mockResolvedValue({ data: now })
const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const songs = () => usePlaylistStore.getState().activePlaylist!.songs

const Page = () => <FindMissing playlistId={3} songs={usePlaylistStore((s) => s.activePlaylist!.songs)} source={YT} />

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  run++
  useAddonStore.setState({ addons: [{ id: YT, built_in: true, enabled: true, ready: true } as Addon] })
  usePlaylistStore.setState({ activePlaylist: { id: 3, songs: [song(1), song(2), song(3), song(4, { source: "local" })] } as unknown as PlaylistDetail })
})
afterEach(async () => {
  says(null)
  await vi.advanceTimersByTimeAsync(60_000)
  await takeDown()
  vi.useRealTimers()
})

describe("looking up all songs of a playlist that play from YouTube", () => {
  it("says how far it is, gives the songs their covers as they are found, and asks only for what is new", async () => {
    says(null)
    const page = await draw(<Page />)
    await wait()
    expect(page.text()).toContain("3 songs play from YouTube. Covers come when they are looked up.")
    api.post.mockResolvedValue({ data: finding({}) })
    await page.press("Look all up")
    expect(api.post).toHaveBeenCalledWith("/playlists/3/finding", { addon_id: YT })
    expect(page.text()).toContain("Looking on YouTube: 0 of 3")

    const cover = "https://c.example/1.jpg"
    says(finding({ done: 2, found: 1, news: [{ song: 1, there: { cover } }, { song: 2, there: null }], next: 2 }))
    await wait(2_000)
    expect(songs().map((s) => [s.artwork_url, !!s.missing])).toEqual([[cover, false], [null, true], [null, false], [null, false]])
    expect(page.text()).toContain("2 of 3")
    says(finding({ done: 3, found: 1, stage: "ended", news: [], next: 3 }))
    await wait(2_000)
    expect(api.get).toHaveBeenLastCalledWith("/playlists/finding?since=2")
    expect(page.text()).toContain("3 songs play from YouTube. 1 was not looked up yet.")
    expect(toast.success).toHaveBeenCalledTimes(1)
    const asked = api.get.mock.calls.length
    await wait(60_000)
    expect(api.get.mock.calls.length).toBe(asked)
    expect(page.button("Look all up")).toBeDefined()
  })

  it("can be stopped, and says when YouTube refuses", async () => {
    says(finding({ stage: "resting", done: 1, until: 1_800_000_000 }))
    const page = await draw(<Page />)
    await wait()
    expect(page.text()).toMatch(/YouTube refuses more searches for now, after 1 of 3\. Aurora goes on at \d/)
    api.delete.mockResolvedValue({ data: finding({ stage: "stopped", done: 1 }) })
    await page.press("Stop")
    expect(page.button("Look all up")).toBeDefined()
    expect(toast.success).not.toHaveBeenCalled()
  })

  it("says why it ended early, and is silent about another playlist", async () => {
    says(finding({}))
    const page = await draw(<Page />)
    await wait()
    says(finding({ stage: "ended", said: "YouTube cannot be reached." }))
    await wait(2_000)
    expect(toast.error).toHaveBeenCalledWith("YouTube cannot be reached.")
    run++
    says(finding({ playlist_id: 4 }))
    api.post.mockRejectedValue(new Error("Stop that first."))
    await page.press("Look all up")
    await wait()
    expect(toast.error).toHaveBeenLastCalledWith("Stop that first.")
    expect(page.text()).toContain("3 songs play from YouTube.")
  })
})
