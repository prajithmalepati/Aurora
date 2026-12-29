import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown } from "@/test/miniDom"
import type { Addon, PlaylistDetail, WaitingSong } from "@/types"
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
const row = (id: number): WaitingSong => ({ id, position: id, title: `Gone ${id}`, artist: "Mira Vale", album: null, duration: 200, maybe: null })
let run = 0
const finding = (more: Partial<Finding>): Finding =>
  ({ run, playlist_id: 3, total: 3, done: 0, found: 0, stage: "running", until: null, said: null, news: [], next: 0, ...more })
/** What the server says from now on. */
const says = (now: Finding | null) => api.get.mockResolvedValue({ data: now })
const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const waiting = () => usePlaylistStore.getState().activePlaylist!.waiting!

const Page = () => <FindMissing playlistId={3} rows={usePlaylistStore((s) => s.activePlaylist?.waiting ?? [])} source={YT} />

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  run++
  useAddonStore.setState({ addons: [{ id: YT, built_in: true, enabled: true, ready: true } as Addon] })
  usePlaylistStore.setState({ activePlaylist: { id: 3, songs: [], waiting: [row(1), row(2), row(3)] } as unknown as PlaylistDetail })
})
afterEach(async () => {
  says(null)
  await vi.advanceTimersByTimeAsync(60_000)
  await takeDown()
  vi.useRealTimers()
})

describe("finding all songs a playlist waits for", () => {
  it("says how far it is, fills the rows in as they are found, and asks only for what is new", async () => {
    says(null)
    const page = await draw(<Page />)
    await wait()
    expect(page.text()).toContain("3 songs are not in your library")
    api.post.mockResolvedValue({ data: finding({}) })
    await page.press("Find on YouTube")
    expect(api.post).toHaveBeenCalledWith("/playlists/3/finding", { addon_id: YT })
    expect(page.text()).toContain("Looking on YouTube: 0 of 3")

    const cover = "https://c.example/1.jpg"
    says(finding({ done: 2, found: 1, news: [{ row: 1, outside: { id: "aaaaaaaaaa1", cover } }, { row: 2, outside: null }], next: 2 }))
    await wait(2_000)
    expect(page.text()).toContain("2 of 3")
    expect(waiting().map((r) => [r.outside?.cover, !!r.not_found_at])).toEqual([[cover, false], [undefined, true], [undefined, false]])
    says(finding({ done: 3, found: 1, stage: "ended", news: [{ row: 3, outside: null }], next: 3 }))
    await wait(2_000)
    expect(api.get).toHaveBeenLastCalledWith("/playlists/finding?since=2")
    expect(page.text()).toContain("1 of 3 missing songs found on YouTube")
    expect(toast.success).toHaveBeenCalledTimes(1)
    const asked = api.get.mock.calls.length
    await wait(60_000)
    expect(api.get.mock.calls.length).toBe(asked)
    expect(page.button("Find on YouTube")).toBeDefined()
  })

  it("can be stopped, and says when YouTube refuses", async () => {
    says(finding({ stage: "resting", done: 1, until: 1_800_000_000 }))
    const page = await draw(<Page />)
    await wait()
    expect(page.text()).toMatch(/YouTube refuses more searches for now, after 1 of 3\. Aurora goes on at \d/)
    api.delete.mockResolvedValue({ data: finding({ stage: "stopped", done: 1 }) })
    await page.press("Stop")
    expect(page.button("Find on YouTube")).toBeDefined()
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
    await page.press("Find on YouTube")
    await wait()
    expect(toast.error).toHaveBeenLastCalledWith("Stop that first.")
    expect(page.text()).toContain("3 songs are not in your library")
  })
})
