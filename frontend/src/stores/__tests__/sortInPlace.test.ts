import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() } }))
vi.mock("@/stores/tagStore", () => ({ useTagStore: { getState: () => ({ tags: [], fetchTags: vi.fn() }) } }))
vi.mock("@/stores/filterStore", () => ({ useFilterStore: { getState: () => ({ query: "", executeFilter: vi.fn() }) } }))
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: { getState: () => ({ currentSong: null, queue: [] }) } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { Song } from "@/types"

const songs = (from: number, count: number) => Array.from({ length: count }, (_, i) => ({ id: from + i, title: `${from + i}`, tags: [] }) as unknown as Song)
const page = (data: Song[], total = data.length) => ({ data, message: "ok", meta: { total } })

/** An answer that is given when the test says so. */
function held() {
  let give!: (value: unknown) => void
  let fail!: (reason: Error) => void
  const answer = new Promise((resolve, reject) => ([give, fail] = [resolve, reject]))
  vi.mocked(api.get).mockReturnValueOnce(answer as never)
  return { give, fail }
}

const lastAsked = () => new URLSearchParams(vi.mocked(api.get).mock.lastCall![0].split("?")[1])

async function shown(count = 3) {
  const { useSongStore } = await import("@/stores/songStore")
  useSongStore.setState({ songs: songs(1, count), totalCount: count, sortField: "title", sortOrder: "asc", loading: false })
  return useSongStore
}

/** Every number of rows the list had while `change` ran. */
async function rowsDuring(store: Awaited<ReturnType<typeof shown>>, change: () => Promise<unknown>) {
  const counts: number[] = []
  const off = store.subscribe((s) => counts.push(s.songs.length))
  await change().catch(() => {})
  off()
  return counts
}

describe("the list while it is read again", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.resetModules()
    vi.mocked(api.get).mockResolvedValue(page(songs(10, 3)))
  })

  it("keeps its rows and its arrow until the new order is here, then changes both at once", async () => {
    const store = await shown()
    const answer = held()
    const sorting = store.getState().sortSongs("artist", "asc")
    expect(store.getState()).toMatchObject({ sortField: "title", loading: true })
    expect(store.getState().songs).toHaveLength(3)
    const seen: unknown[] = []
    const off = store.subscribe((s) => seen.push([s.sortField, s.songs[0]?.id]))
    answer.give(page(songs(10, 3)))
    await sorting
    off()
    expect(seen).toEqual([["artist", 10]])
  })

  it("keeps the old rows and the old arrow when the answer is an error", async () => {
    const store = await shown()
    held().fail(new Error("no"))
    await store.getState().sortSongs("artist", "asc")
    expect(store.getState()).toMatchObject({ sortField: "title", sortOrder: "asc", error: null, loading: false, asked: null })
    expect(store.getState().songs[0].id).toBe(1)
    expect(toast.error).toHaveBeenCalled()
  })

  it("ends in the order asked for last", async () => {
    const store = await shown()
    const first = held()
    const second = held()
    const one = store.getState().sortSongs("artist", "asc")
    const two = store.getState().sortSongs("artist", "desc")
    second.give(page(songs(20, 3)))
    first.give(page(songs(30, 3)))
    await Promise.all([one, two])
    expect(store.getState()).toMatchObject({ sortField: "artist", sortOrder: "desc" })
    expect(store.getState().songs[0].id).toBe(20)
  })

  it.each([
    ["adds a song", (s: Awaited<ReturnType<typeof shown>>) => s.getState().createSong({ title: "a" } as never)],
    ["deletes one", (s: Awaited<ReturnType<typeof shown>>) => s.getState().deleteSong(1)],
    ["tags one", (s: Awaited<ReturnType<typeof shown>>) => s.getState().assignTags(1, ["calm"])],
    ["takes a tag off", (s: Awaited<ReturnType<typeof shown>>) => s.getState().removeTag(1, 2)],
    ["changes the source", async (s: Awaited<ReturnType<typeof shown>>) => s.getState().setSourceFilter("offline")],
  ])("is never empty while it %s", async (_, change) => {
    const store = await shown()
    expect(await rowsDuring(store, () => change(store))).not.toContain(0)
  })

  it("is as long after a change as it was before", async () => {
    const store = await shown(250)
    vi.mocked(api.get).mockResolvedValue(page(songs(1, 250), 400))
    await store.getState().assignTags(1, ["calm"])
    expect(lastAsked().get("limit")).toBe("250")
    expect(store.getState()).toMatchObject({ hasMore: true })
  })
})
