import { beforeEach, describe, expect, it, vi } from "vitest"
import { useSongStore } from "../songStore"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { Song } from "@/types"

vi.mock("@/lib/api", () => ({ api: { get: vi.fn(), delete: vi.fn() } }))
vi.mock("@/stores/tagStore", () => ({ useTagStore: { getState: () => ({ tags: [], fetchTags: vi.fn() }) } }))
vi.mock("@/stores/filterStore", () => ({ useFilterStore: { getState: () => ({ query: "" }) } }))
vi.mock("@/stores/playerStore", () => ({ usePlayerStore: { getState: () => ({}) } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const song = (id: number) => ({ id }) as Song
const page = (ids: number[], total: number) => ({ data: ids.map(song), meta: { total } })

/** the lists asked for, waiting for their answer */
let waiting: { url: URL; answer: (ids: number[], total: number) => Promise<void>; fail: () => Promise<void> }[] = []
const settle = () => new Promise((done) => setTimeout(done))

beforeEach(() => {
  waiting = []
  useSongStore.setState({
    songs: [song(1), song(2)], totalCount: 4, hasMore: true, loading: false, error: null, offset: 0, asked: null,
    lastSearch: undefined, lastSourceFilter: undefined,
  })
  vi.mocked(api.get).mockImplementation((path: string) => new Promise((resolve, reject) => {
    waiting.push({
      url: new URL(path, "http://here"),
      answer: (ids, total) => (resolve(page(ids, total)), settle() as Promise<void>),
      fail: () => (reject(new Error("no")), settle() as Promise<void>),
    })
  }) as never)
})

const store = () => useSongStore.getState()
const ids = () => store().songs.map((s) => s.id)
const offsets = () => waiting.map((w) => w.url.searchParams.get("offset"))

describe("songs added while the list loads", () => {
  it("are asked for once the page under way is here", async () => {
    void store().fetchMore()
    void store().takeInNewSongs()
    await waiting[0].answer([3], 4)
    expect(offsets()).toEqual(["2", "0"])
    await waiting[1].answer([0, 1, 2, 3], 5)
    expect(ids()).toEqual([0, 1, 2, 3])
    expect(waiting).toHaveLength(2)
  })

  it("are asked for when a next page took the place of their asking", async () => {
    void store().takeInNewSongs(250)
    void store().fetchMore()
    await waiting[1].answer([3], 4)
    expect(offsets()).toEqual(["0", "2", "0"])
    expect(waiting[2].url.searchParams.get("limit")).toBe("250")
    await waiting[2].answer([1, 2, 3, 4], 4)
  })

  it("are asked for when the load under way fails", async () => {
    void store().fetchSongs()
    void store().takeInNewSongs()
    await waiting[0].fail()
    expect(waiting).toHaveLength(2)
    await waiting[1].answer([1, 2], 4)
  })

  it("do not put a song into the list twice", async () => {
    void store().fetchMore()
    await waiting[0].answer([2, 3], 5)
    expect(ids()).toEqual([1, 2, 3])
  })
})

describe("a next page that cannot be read", () => {
  it("leaves the list as it is, says so, and can be asked for again", async () => {
    void store().fetchMore()
    await waiting[0].fail()
    expect(ids()).toEqual([1, 2])
    expect(store().error).toBeNull()
    expect(toast.error).toHaveBeenCalledWith("no")
    void store().fetchMore()
    expect(offsets()).toEqual(["2", "2"])
  })

  it("is not what a failed delete looks like either", async () => {
    vi.mocked(api.delete).mockRejectedValueOnce(new Error("no"))
    await expect(store().deleteSong(1)).rejects.toThrow()
    expect(store().error).toBeNull()
  })
})

describe("songs that arrive after a failed load", () => {
  it("take the error down with them", async () => {
    void store().fetchSongs("x")
    await waiting[0].fail()
    expect(store().error).toBe("no")
    void store().takeInNewSongs()
    await waiting[1].answer([7], 1)
    expect(store().error).toBeNull()
  })
})
