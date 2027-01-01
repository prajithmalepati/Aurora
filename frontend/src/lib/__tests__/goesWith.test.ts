import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Addon, PlaylistSong } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("navigator", { onLine: true, userAgent: "", platform: "" })
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))

const { goesWithOnYouTube, whyWords } = await import("../goesWith")
const { useAddonStore } = await import("@/stores/addonStore")

const ID = "aurora.youtube"
const song = (id: number, title: string) => ({ id, title, artist: "A Maker", file_path: `/${id}.flac`, source: "local", tags: [] }) as unknown as PlaylistSong

/** What YouTube lets follow each song; for any other it does not answer. */
let after: Record<number, string[]>
beforeEach(() => {
  vi.clearAllMocks()
  useAddonStore.setState({ addons: [{ id: ID, name: "YouTube", enabled: true, built_in: true, ready: true } as Addon] })
  api.get.mockImplementation(async (path: string) => {
    const titles = after[Number(path.split("song=")[1])]
    if (!titles) throw new Error("no answer")
    return { data: { tracks: titles.map((title) => ({ id: title, title, artist: "Another" })) } }
  })
})

describe("what YouTube has for a playlist", () => {
  it("is what goes with some of its songs, and nothing that is in it", async () => {
    after = { 1: ["Boats (Lyrics)", "Rain", "Tide"], 2: ["Rain [Live]", "Harbor", "Lamp"] }
    const titles = (await goesWithOnYouTube(ID, [song(1, "Boats"), song(2, "Dust")])).map((one) => one.song.title)
    expect(titles.filter((t) => t.startsWith("Rain"))).toHaveLength(1)
    expect(titles.map((t) => t.replace(" [Live]", "")).sort()).toEqual(["Harbor", "Lamp", "Rain", "Tide"])
  })

  it("asks about three songs at most, and one answer is enough", async () => {
    after = { 4: ["Rain"] }
    const songs = [1, 2, 3, 4, 5].map((id) => song(id, `Song ${id}`))
    await goesWithOnYouTube(ID, songs).catch(() => {})
    expect(api.get).toHaveBeenCalledTimes(3)
    expect((await goesWithOnYouTube(ID, [songs[3], songs[4]])).map((one) => one.song.title)).toEqual(["Rain"])
    await expect(goesWithOnYouTube(ID, [songs[4]])).rejects.toThrow()
  })
})

it("says why in words", () => {
  const said = [
    whyWords({ kind: "list", name: "Rain" }), whyWords({ kind: "next", name: "Boats" }), whyWords({ kind: "tag", name: "calm" }),
    whyWords({ kind: "genre", name: "Folk" }), whyWords({ kind: "album", name: "North" }),
    whyWords({ kind: "artist", name: "Ash", count: 1 }), whyWords({ kind: "artist", name: "Ash", count: 4 }),
  ]
  expect(said).toEqual(["Also in Rain", "Heard together with Boats", "Also tagged calm", "Same genre: Folk", "Also on North", "Also by Ash", "4 others here by Ash"])
})
