import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, draw, takeDown, type Drawn } from "@/test/miniDom"
import type { Addon, AddonSearchTrack, Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
vi.stubGlobal("Element", class {})
const online = { onLine: true, userAgent: "", platform: "" }
vi.stubGlobal("navigator", online)
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))
vi.mock("@/lib/toast", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), undo: vi.fn() }) }))
vi.mock("@/night/appStage", () => ({ stage: { expect: () => {} } }))
vi.mock("@/components/shelf/CoverShelf", () => ({ CoverShelf: () => null }))
vi.mock("@/components/shelf/FlatOver", () => ({ FlatOver: () => null }))

const { YouTubeView } = await import("../YouTubeView")
const { useAddonStore } = await import("@/stores/addonStore")
const { useYouTubeStore } = await import("@/stores/youtubeStore")
const { usePlayerStore } = await import("@/stores/playerStore")
const { Sidebar } = await import("@/components/layout/Sidebar")
const { useSongStore } = await import("@/stores/songStore")
const { chooseOnYouTube } = await import("@/stores/youtubeStore")
const { useMenu } = await import("@/stores/menuStore")
const { libraryChanged } = await import("@/mix/stale")

const youtube: Addon = {
  id: "aurora.youtube", name: "YouTube", version: "1", base_url: "builtin:aurora.youtube", enabled: true, fail_count: 0,
  last_ok_at: null, built_in: true,
}
const track = (id: string, more: Partial<AddonSearchTrack> = {}): AddonSearchTrack => ({ id, title: `Song ${id}`, artist: "A Maker", duration: 60, ...more })
const saved = (id: number, title: string) => ({ id, title, artist: "A Maker", file_path: null, source: "addon:aurora.youtube", tags: [], playlists: [] }) as unknown as Song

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
  const page = await draw(<YouTubeView />)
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
  api.get.mockImplementation(async (path: string, signal?: AbortSignal) => {
    if (!path.startsWith("/addons/")) return { data: [], meta: { total: 0 } }
    const answer = Object.entries(answers).filter(([part]) => path.endsWith(part)).at(-1)
    if (!answer) throw new Error("no answer")
    const letGo = new Promise<never>((_, reject) => signal?.addEventListener("abort", () => reject(new Error("aborted"))))
    return { data: { tracks: await Promise.race([answer[1](), letGo]) } }
  })
  useAddonStore.setState({ addons: [youtube] })
  useYouTubeStore.getState().setQuery("")
  usePlayerStore.setState({ currentSong: null, queue: [], queueIndex: 0 })
})
afterEach(async () => {
  await takeDown()
  vi.useRealTimers()
})

describe("the page YouTube", () => {
  it("plays the pressed song at once with similar ones behind it, and saves nothing", async () => {
    useAddonStore.setState({ addons: [{ ...youtube, ready: true }] })
    answers["similar?id=two"] = () => [track("four"), track("five")]
    const page = await open()
    await pressRow(page, "Play Song two by A Maker")
    const { currentSong, queue, queueIndex, isPlaying } = usePlayerStore.getState()
    expect([currentSong?.title, queueIndex, isPlaying]).toEqual(["Song two", 0, true])
    expect(queue.map((s) => s.title)).toEqual(["Song two", "Song four", "Song five"])
    expect(api.post).not.toHaveBeenCalled()
  })

  it("asks nobody before something is typed, and then once after a pause", async () => {
    answers["q=boats"] = () => [track("boat")]
    const page = await open("")
    expect(page.text()).toContain("Search YouTube for a song or an artist.")
    await type(page, "b")
    await wait(500)
    expect(asked()).toEqual([])
    await type(page, "bo")
    await wait(100)
    await type(page, "boats")
    await wait(500)
    expect(page.text()).toContain("Song boat")
    expect(asked()).toEqual(["/addons/aurora.youtube/search?limit=20&q=boats"])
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
    expect(page.text()).toContain("Search YouTube for")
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
    expect(page.text()).toContain("YouTube cannot be reached.")
    expect(asked()).toEqual([])
    online.onLine = true
    await page.press("Try again")
    await wait()
    expect(page.text()).toContain("Song one")
  })

  it("names yt-dlp when that is what does not work", async () => {
    answers["q=songs"] = () => Promise.reject(Object.assign(new Error("yt-dlp was not found on this computer."), { status: 501 }))
    const page = await open()
    expect(page.text()).toContain("yt-dlp was not found on this computer.")
    answers["q=songs"] = () => Promise.reject(Object.assign(new Error("YouTube cannot be reached."), { status: 502 }))
    await page.press("Try again")
    await wait()
    expect(page.text()).toContain("YouTube cannot be reached.")
    expect(page.text()).not.toContain("yt-dlp")
  })

  it("does not blame yt-dlp when YouTube refuses for a while", async () => {
    answers["q=songs"] = () => Promise.reject(Object.assign(new Error("YouTube refuses more requests from here for now."), { status: 429 }))
    const page = await open()
    expect(page.text()).toContain("YouTube refuses more requests from here for now.")
    expect(page.text()).toContain("Try again in an hour or so.")
  })

  it("asks which one a song is, keeps the answer with the song and goes back to where it was asked", async () => {
    const song = { id: 7, title: 'Paper Boats (From "Harbor")', artist: "Mira Vale", album: "Harbor (Telugu)", duration: 200, source: "addon:aurora.youtube", tags: [] } as unknown as Song
    useSongStore.setState({ songs: [song], view: { kind: "playlist", playlistId: 3 } })
    answers["q=Paper+Boats+Harbor"] = () => [track("one", { artworkURL: "https://c.example/1.jpg" }), track("two")]
    api.put.mockResolvedValue({ data: song })
    chooseOnYouTube(song)
    const page = await open("")
    expect(page.text()).toContain("Which one is “Paper Boats (From \"Harbor\")” by Mira Vale?")
    await page.press("Use this one: Song one")
    expect(api.put).toHaveBeenCalledWith("/songs/7/outside", { addon_id: "aurora.youtube", id: "one", cover: "https://c.example/1.jpg" })
    expect(useSongStore.getState().view).toEqual({ kind: "playlist", playlistId: 3 })
    expect(useSongStore.getState().songs[0].artwork_url).toBe("https://c.example/1.jpg")
    useSongStore.getState().setView({ kind: "youtube" })
    await wait()
    expect(page.text()).not.toContain("Use this one")
  })

  it("lets a song be chosen again: also one that is in the library by now, and not the one that plays for it already", async () => {
    const song = { ...saved(7, "Paper Boats"), external_id: "one" }
    useSongStore.setState({ songs: [song], view: { kind: "playlist", playlistId: 3 } })
    usePlayerStore.setState({ currentSong: song, queue: [song], queueIndex: 0, songStarts: 4, seek: 50 })
    answers["q=Paper+Boats+A+Maker"] = () => [track("one"), track("two", { song_id: 9 })]
    api.post.mockResolvedValue({ data: [{ ...saved(9, "Boats, heard before"), external_id: "two" }] })
    chooseOnYouTube(song)
    const page = await open("")
    expect(page.text()).toContain("Plays now")
    await page.press("Use this one: Boats, heard before")
    expect(api.put).toHaveBeenCalledWith("/songs/7/outside", { addon_id: "aurora.youtube", id: "two", cover: null })
    expect(useSongStore.getState().songs[0].external_id).toBe("two")
    const { songStarts, seek } = usePlayerStore.getState()
    expect([songStarts, seek]).toEqual([5, 0])
  })

  it("gives up on a source that never answers", async () => {
    answers["q=songs"] = () => new Promise(() => {})
    const page = await open()
    await wait(34_000)
    expect(page.text()).not.toContain("cannot be reached")
    await wait(2_000)
    expect(page.text()).toContain("YouTube cannot be reached.")
  })

  it("lets go of a search nobody waits for any more", async () => {
    answers["q=songs"] = () => new Promise(() => {})
    const page = await open()
    const on = () => api.get.mock.calls.filter(([, signal]) => signal && !(signal as AbortSignal).aborted).length
    expect(on()).toBe(1)
    answers["q=boats"] = () => new Promise(() => {})
    await type(page, "boats")
    await wait(500)
    expect([asked().length, on()]).toEqual([2, 1])
    await type(page, "")
    expect(on()).toBe(0)
  })

  it("adds a song to the library, here and in the queue, but leaves the one that plays alone", async () => {
    api.post.mockImplementation(async (_: string, body: { title: string }) => ({ data: saved(body.title === "Song one" ? 1 : 3, body.title) }))
    const page = await open()
    await pressRow(page, "Play Song one by A Maker")
    const playing = usePlayerStore.getState().currentSong!.id
    await page.press("Add Song three to library")
    await page.press("Add Song one to library")
    expect(api.post.mock.calls[0]).toEqual(["/addons/aurora.youtube/save", expect.objectContaining({ external_id: "three", title: "Song three" })])
    expect(page.button("Song three is in your library")).toMatchObject({ disabled: true })
    expect(useYouTubeStore.getState().songs.map((s) => s.id > 0)).toEqual([true, false, true])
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
    useAddonStore.setState({ addons: [{ ...youtube, enabled: false }] })
    const page = await open("")
    expect(page.text()).toContain("YouTube is switched off.")
    expect(asked()).toEqual([])
  })

  it("is in the side bar while its source is on; the source is not listed with the add-ons", async () => {
    const bar = await draw(<Sidebar currentView={{ kind: "all-songs" }} onViewChange={() => {}} />)
    expect(bar.button("YouTube")).toBeDefined()
    expect(bar.text()).not.toContain("Online")
    await act(async () => useAddonStore.setState({ addons: [{ ...youtube, enabled: false }] }))
    expect(bar.button("YouTube")).toBeUndefined()
  })
})

// what it finds stays on the page: last
describe("new to you", () => {
  it("finds songs that are new, like those played most, once it is asked to", async () => {
    const played = (id: number, title: string, artist: string) => ({ song: { ...saved(id, title), artist }, plays: 9, listened_ms: 1 })
    const top = [played(1, "Tide", "Ash"), played(2, "Rain", "Moss"), played(3, "Dust", "Ash"), played(4, "Lamp", "Fen")]
    const plain = api.get.getMockImplementation()!
    api.get.mockImplementation((path: string) => (path.startsWith("/history/looking-back") ? Promise.resolve({ data: { top_songs: top } }) : plain(path)))
    answers["song=2"] = () => [track("new"), track("tide", { title: "Tide (Live)" }), track("mine", { song_id: 7 })]
    answers["song=4"] = () => [track("new"), track("other")]
    const page = await open("")
    expect(asked()).toEqual([])
    await act(async () => void (page.all((props) => props.className === "btn-sec")[0].onClick as () => void)())
    await wait(50)
    // one of the two by Ash, and nobody answers for that one
    expect(asked()).toHaveLength(3)
    const text = page.text()
    expect(text).toContain("Because you play Rain")
    expect(text).toContain("Because you play Lamp")
    expect([text.split("Song new").length - 1, text.includes("Song other"), text.includes("Tide (Live)")]).toEqual([1, true, false])
  })
})
