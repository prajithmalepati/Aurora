import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown, type Drawn } from "@/test/miniDom"
import type { Addon, AddonSearchTrack, Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
vi.stubGlobal("Element", class {})
const online = { onLine: true, userAgent: "", platform: "" }
vi.stubGlobal("navigator", online)
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), undo: vi.fn() }) }))
vi.mock("@/night/appStage", () => ({ stage: { expect: () => {} } }))
vi.mock("@/components/shelf/CoverShelf", () => ({ CoverShelf: () => null }))
vi.mock("@/components/shelf/FlatOver", () => ({ FlatOver: () => null }))

const { DiscoverView } = await import("../DiscoverView")
const { useAddonStore } = await import("@/stores/addonStore")
const { useDiscoverStore } = await import("@/stores/discoverStore")
const { usePlayerStore } = await import("@/stores/playerStore")
const { Sidebar } = await import("@/components/layout/Sidebar")
const { useMenu } = await import("@/stores/menuStore")
const { libraryChanged } = await import("@/mix/stale")

const shelf: Addon = {
  id: "aurora.shelf", name: "Shelf", version: "1", base_url: "builtin:aurora.shelf", enabled: true, fail_count: 0,
  last_ok_at: null, built_in: true,
}
const track = (id: string, more: Partial<AddonSearchTrack> = {}): AddonSearchTrack => ({ id, title: `Song ${id}`, artist: "A Maker", duration: 60, ...more })
const saved = (id: number, title: string) => ({ id, title, artist: "A Maker", file_path: null, source: "addon:aurora.shelf", tags: [], playlists: [] }) as unknown as Song

/** What the source answers, by a part of the question. */
let answers: Record<string, () => Promise<AddonSearchTrack[]> | AddonSearchTrack[]>
const asked = () => api.get.mock.calls.map(([path]) => path as string).filter((p) => p.startsWith("/addons/"))
const wait = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const type = (page: Drawn, value: string) =>
  act(async () => (page.all((props) => props.type === "search")[0].onChange as (e: unknown) => void)({ target: { value } }))
const pressRow = (page: Drawn, name: string) =>
  act(async () => (page.all((props) => props.role === "button" && props["aria-label"] === name)[0].onClick as () => void)())

/** The page as it opens, and with `words` typed into it. */
async function open(words = "songs") {
  const page = await draw(<DiscoverView />)
  if (words) await type(page, words)
  await wait(500)
  return page
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  online.onLine = true
  libraryChanged()
  answers = { "q=songs": () => [track("one"), track("two"), track("three")] }
  api.get.mockImplementation(async (path: string) => {
    if (!path.startsWith("/addons/")) return { data: [], meta: { total: 0 } }
    const answer = Object.entries(answers).filter(([part]) => path.endsWith(part)).at(-1)
    if (!answer) throw new Error("no answer")
    return { data: { tracks: await answer[1]() } }
  })
  useAddonStore.setState({ addons: [shelf] })
  useDiscoverStore.getState().setQuery("")
  usePlayerStore.setState({ currentSong: null, queue: [], queueIndex: 0 })
})
afterEach(async () => {
  await takeDown()
  vi.useRealTimers()
})

describe("the search in a source that comes with Aurora", () => {
  it("plays the pressed song at once with the others in the queue, and saves nothing", async () => {
    const page = await open()
    await pressRow(page, "Play Song two by A Maker")
    const { currentSong, queue, queueIndex, isPlaying } = usePlayerStore.getState()
    expect([currentSong?.title, queueIndex, isPlaying]).toEqual(["Song two", 1, true])
    expect(queue.map((s) => s.title)).toEqual(["Song one", "Song two", "Song three"])
    expect(api.post).not.toHaveBeenCalled()
  })

  it("asks nobody before something is typed, and then once after a pause", async () => {
    answers["q=boats"] = () => [track("boat")]
    const page = await open("")
    expect(page.text()).toContain("Search Shelf for a song or an artist.")
    await type(page, "b")
    await wait(500)
    expect(asked()).toEqual([])
    await type(page, "bo")
    await wait(100)
    await type(page, "boats")
    await wait(500)
    expect(page.text()).toContain("Song boat")
    expect(asked()).toEqual(["/addons/aurora.shelf/search?limit=20&q=boats"])
  })

  it("says that nothing was found of the words it looked for only", async () => {
    answers["q=zz"] = () => []
    const page = await open("zz")
    expect(page.text()).toContain("Nothing matches “zz”.")
    await type(page, "songs")
    expect(page.all((props) => props.className === "nothing ")).toHaveLength(0)
    await wait(500)
    expect(page.text()).toContain("Song one")
    await type(page, "")
    expect(page.text()).toContain("Search Shelf for")
    expect(page.text()).not.toContain("Song one")
  })

  it("drops a late answer to an older question", async () => {
    let late: (tracks: AddonSearchTrack[]) => void = () => {}
    answers["q=jazz"] = () => new Promise((done) => (late = done))
    const page = await open("jazz")
    await type(page, "songs")
    await wait(500)
    late([track("jazz")])
    await wait()
    expect(page.text()).toContain("Song one")
    expect(page.text()).not.toContain("Song jazz")
  })

  it("shows nothing any more of a question whose words were taken away", async () => {
    let late: (tracks: AddonSearchTrack[]) => void = () => {}
    answers["q=jazz"] = () => new Promise((done) => (late = done))
    const page = await open("jazz")
    await type(page, "")
    late([track("jazz")])
    await wait()
    expect(page.text()).not.toContain("Song jazz")
  })

  it("says so without a connection, asks nobody, and asks again by itself on a press", async () => {
    online.onLine = false
    const page = await open()
    expect(page.text()).toContain("Shelf cannot be reached.")
    expect(asked()).toEqual([])
    online.onLine = true
    await page.press("Try again")
    await wait()
    expect(page.text()).toContain("Song one")
  })

  it("gives up on a source that never answers", async () => {
    answers["q=songs"] = () => new Promise(() => {})
    const page = await open()
    await wait(14_000)
    expect(page.text()).not.toContain("cannot be reached")
    await wait(2_000)
    expect(page.text()).toContain("Shelf cannot be reached.")
  })

  it("adds a song to the library, here and in the queue, but leaves the one that plays alone", async () => {
    api.post.mockImplementation(async (_: string, body: { title: string }) => ({ data: saved(body.title === "Song one" ? 1 : 3, body.title) }))
    const page = await open()
    await pressRow(page, "Play Song one by A Maker")
    const playing = usePlayerStore.getState().currentSong!.id
    await page.press("Add Song three to library")
    await page.press("Add Song one to library")
    expect(api.post.mock.calls[0]).toEqual(["/addons/aurora.shelf/save", expect.objectContaining({ external_id: "three", title: "Song three" })])
    expect(page.button("Song three is in your library")).toMatchObject({ disabled: true })
    expect(useDiscoverStore.getState().songs.map((s) => s.id > 0)).toEqual([true, false, true])
    const { queue, currentSong } = usePlayerStore.getState()
    expect([currentSong!.id, queue[0].id, queue[2].id]).toEqual([playing, playing, 3])
  })

  it("shows a song that is in the library already as the library's own", async () => {
    answers["q=songs"] = () => [track("one", { song_id: 9 }), track("two")]
    api.post.mockResolvedValue({ data: [saved(9, "My name for it")] })
    const page = await open()
    expect(page.text()).toContain("My name for it")
    // and as a guest again once it was deleted there
    answers["q=songs"] = () => [track("one"), track("two")]
    libraryChanged()
    await act(async () => useMenu.setState((s) => ({ revision: s.revision + 1 })))
    await wait(500)
    expect(page.button("Add Song one to library")).toBeDefined()
  })

  it("does not ask again when the page is opened anew soon after", async () => {
    await (await open()).leave()
    await open()
    expect(asked()).toHaveLength(1)
    await takeDown()
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    await open()
    expect(asked()).toHaveLength(2)
  })

  it("is off when its source is", async () => {
    useAddonStore.setState({ addons: [{ ...shelf, enabled: false }] })
    const page = await open("")
    expect(page.text()).toContain("This source is switched off.")
    expect(asked()).toEqual([])
  })

  it("is in the side bar while its source is on; the source is not listed with the add-ons", async () => {
    const bar = await draw(<Sidebar currentView={{ kind: "all-songs" }} onViewChange={() => {}} />)
    expect(bar.button("Shelf")).toBeDefined()
    expect(bar.text()).not.toContain("Online")
    await act(async () => useAddonStore.setState({ addons: [{ ...shelf, enabled: false }] }))
    expect(bar.button("Shelf")).toBeUndefined()
  })
})
