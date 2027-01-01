import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))

const { fetchContinuationSongs } = await import("../continuation")

const song = (id: number) => ({ id, title: `Song ${id}`, artist: "A", file_path: `/${id}.flac`, source: "local", tags: [], playlists: [] }) as unknown as Song
const songs = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => song(from + i))
const ids = (list: Song[]) => list.map((s) => s.id).sort((a, b) => a - b)

/** The library has songs 1 to 60; `fits` go with whatever is asked about. */
let fits: Song[] | null
beforeEach(() => {
  vi.clearAllMocks()
  api.get.mockResolvedValue({ data: songs(1, 60).map((s) => s.id) })
  api.post.mockImplementation(async (path: string, body: { ids: number[] }) => {
    if (path === "/songs/by-ids") return { data: body.ids.map(song) }
    if (!fits) throw new Error("no answer")
    return { data: fits.map((one) => ({ song: one, why: { kind: "tag", name: "calm" } })) }
  })
})

describe("what follows the last song of a queue", () => {
  it("goes with what played last, and is not in the queue", async () => {
    fits = songs(40, 59)
    const found = ids(await fetchContinuationSongs(songs(1, 30)))
    expect(found).toHaveLength(10)
    expect(found.every((id) => id >= 40 && id < 60)).toBe(true)
    const [path, body] = api.post.mock.calls[0] as [string, { ids: number[]; not: number[] }]
    expect([path, body.ids[0], body.ids.length, body.not.length]).toEqual(["/songs/goes-with", 11, 20, 30])
  })

  it("is filled up with any others, each once", async () => {
    fits = songs(40, 42)
    const found = ids(await fetchContinuationSongs(songs(1, 30)))
    expect(found).toHaveLength(10)
    expect(new Set(found).size).toBe(10)
    expect(found.filter((id) => id >= 40 && id <= 42)).toHaveLength(3)
    expect(found.some((id) => id <= 30)).toBe(false)
  })

  it("comes all the same when nothing is known of what fits", async () => {
    fits = null
    expect(await fetchContinuationSongs(songs(1, 30))).toHaveLength(10)
    fits = []
    api.get.mockResolvedValue({ data: [1, 2] })
    expect(await fetchContinuationSongs(songs(1, 2))).toEqual([])
  })
})
