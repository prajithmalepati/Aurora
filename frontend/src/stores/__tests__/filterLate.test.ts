import { beforeEach, describe, expect, it, vi } from "vitest"
import { useFilterStore } from "../filterStore"
import { usePlayerStore } from "@/stores/playerStore"
import { api } from "@/lib/api"
import type { Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.mock("@/lib/api", () => ({ api: { post: vi.fn() } }))
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), undo: vi.fn() } }))

const row = (title: string) => ({ id: title.charCodeAt(0), title, file_path: `/m/${title}.flac`, source: "local_scan", tags: [] })

/** the mixes asked for, waiting for their answer */
let waiting: { answer: (title: string) => Promise<void>; fail: () => Promise<void> }[] = []
const settle = () => new Promise<void>((done) => setTimeout(done))

beforeEach(() => {
  waiting = []
  useFilterStore.getState().clearResults()
  usePlayerStore.getState().stop()
  vi.mocked(api.post).mockImplementation(() => new Promise((resolve, reject) => {
    waiting.push({
      answer: (title) => (resolve({ data: [row(title)] }), settle()),
      fail: () => (reject(new Error("no")), settle()),
    })
  }) as never)
})

const mix = () => useFilterStore.getState()
const ask = (query: string) => {
  mix().setQuery(query)
  return mix().executeFilter()
}

describe("a mix answered late", () => {
  it("does not take the place of a newer one, nor does its failure", async () => {
    void ask("a")
    void ask("b")
    await waiting[1].answer("B")
    await waiting[0].answer("A")
    expect(mix().results.map((r) => r.title)).toEqual(["B"])
    void ask("c")
    void ask("d")
    await waiting[3].answer("D")
    await waiting[2].fail()
    expect(mix().results.map((r) => r.title)).toEqual(["D"])
    expect(mix().error).toBeNull()
  })

  it.each(["answer", "fail"] as const)("leaves a cleared Mix empty (%s)", async (end) => {
    void ask("a")
    mix().clearResults()
    await waiting[0][end]("A")
    expect(mix()).toMatchObject({ results: [], error: null, loading: false })
  })

  it.each(["jamFilter", "shuffleAndJamFilter"] as const)("does not take over what was started since (%s)", async (play) => {
    mix().setQuery("a")
    void mix()[play]()
    const other = row("Z") as unknown as Song
    usePlayerStore.getState().playSong(other, [other])
    await waiting[0].answer("A")
    expect(usePlayerStore.getState().currentSong?.title).toBe("Z")
  })

  it("still plays what Play was pressed on when the same mix is asked again", async () => {
    mix().setQuery("a")
    void mix().jamFilter()
    void mix().executeFilter()
    await waiting[1].answer("A")
    await waiting[0].answer("A")
    expect(usePlayerStore.getState().currentSong?.title).toBe("A")
  })
})
