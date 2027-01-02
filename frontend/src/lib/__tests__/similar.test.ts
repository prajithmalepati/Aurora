import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Addon, AddonSearchTrack, Song } from "@/types"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} }))
vi.stubGlobal("navigator", { onLine: true, userAgent: "", platform: "" })
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }))
vi.mock("@/lib/api", () => ({ api, getBaseUrl: () => "", withToken: (u: string) => u, BASE_URL: () => "" }))
const toast = vi.hoisted(() => Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn(), undo: vi.fn() }))
vi.mock("@/lib/toast", () => ({ toast }))

const { followQueueEnd, playFound, playSimilar } = await import("../similar")
const { guestOf } = await import("../guestSongs")
const { useAddonStore } = await import("@/stores/addonStore")
const { usePlayerStore } = await import("@/stores/playerStore")
const { useSettingsStore } = await import("@/stores/settingsStore")

const youtube: Addon = {
  id: "aurora.youtube", name: "YouTube", version: "1", base_url: "builtin:aurora.youtube", enabled: true, fail_count: 0,
  last_ok_at: null, built_in: true, ready: true,
}
const track = (title: string): AddonSearchTrack => ({ id: title, title, artist: "A Maker", duration: 60 })
const guest = (title: string) => guestOf(youtube.id, track(title))
const file = (id: number, title: string) => ({ id, title, artist: "A Maker", file_path: `/${id}.flac`, source: "local", tags: [], playlists: [] }) as unknown as Song

/** What YouTube lets follow a song, by what it is asked with; anything else fails. */
let mixes: Record<string, string[]>
const asked = () => api.get.mock.calls.map(([path]) => (path as string).split("?")[1])
const titles = () => usePlayerStore.getState().queue.map((s) => s.title)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  mixes = {}
  api.get.mockImplementation(async (path: string) => {
    const songs = mixes[path.split("?")[1]]
    if (!songs) throw new Error("YouTube cannot be reached.")
    return { data: { tracks: songs.map(track) } }
  })
  useAddonStore.setState({ addons: [youtube] })
  useSettingsStore.setState({ continuePlayback: true })
  usePlayerStore.getState().stop()
})
afterEach(() => void vi.useRealTimers())

describe("a song that was found", () => {
  it("plays at once and is followed by similar ones, none of them the same song again", async () => {
    mixes["id=Boats"] = ["Boats (Lyrics)", "Rain", "RAIN [Live]", "Tide"]
    const done = playFound(guest("Boats"), [guest("Boats"), guest("Boats (Cover)")])
    expect([titles(), usePlayerStore.getState().isPlaying]).toEqual([["Boats"], true])
    await done
    expect(titles()).toEqual(["Boats", "Rain", "Tide"])
  })

  it("is followed by the others that were found when there are no similar ones", async () => {
    await playFound(guest("Boats"), [guest("Boats"), guest("Boats (Cover)"), guest("Harbor")])
    expect(titles()).toEqual(["Boats", "Harbor"])
  })

  it("is followed by nothing when the music is to stop, and nobody is asked", async () => {
    useSettingsStore.setState({ continuePlayback: false })
    await playFound(guest("Boats"), [guest("Harbor")])
    expect([titles(), asked()]).toEqual([["Boats"], []])
  })

  it("leaves a queue alone that was started meanwhile", async () => {
    mixes["id=Boats"] = ["Rain"]
    const done = playFound(guest("Boats"), [])
    usePlayerStore.getState().playSong(file(1, "Mine"), [file(1, "Mine"), file(2, "Other")])
    await done
    expect(titles()).toEqual(["Mine", "Other"])
  })
})

describe("the end of a queue", () => {
  const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  it("moves on while the last song from YouTube plays, each time anew", async () => {
    mixes["id=Tide"] = ["Boats", "Rain"]
    mixes["id=Rain"] = ["Harbor"]
    const stop = followQueueEnd()
    usePlayerStore.getState().playSong(guest("Boats"), [guest("Boats"), guest("Tide")])
    await wait(5000)
    expect(asked()).toEqual([])
    usePlayerStore.getState().next()
    await wait(5000)
    expect(titles()).toEqual(["Boats", "Tide", "Rain"])
    usePlayerStore.getState().next()
    await wait(5000)
    expect(titles()).toEqual(["Boats", "Tide", "Rain", "Harbor"])
    expect(asked()).toEqual(["id=Tide", "id=Rain"])
    stop()
  })

  it("is asked about once, also when nobody answers", async () => {
    const stop = followQueueEnd()
    usePlayerStore.getState().playSong(guest("Boats"), [guest("Boats")])
    for (let i = 1; i < 20; i++) {
      await wait(500)
      usePlayerStore.getState().updateSeek(i)
    }
    expect([titles(), asked()]).toEqual([["Boats"], ["id=Boats"]])
    stop()
  })

  it("stays the end of a queue of files, of one that repeats, and where the music is to stop", async () => {
    const stop = followQueueEnd()
    usePlayerStore.getState().playSong(file(1, "Mine"), [file(1, "Mine")])
    await wait(5000)
    usePlayerStore.setState({ repeatMode: "all" })
    usePlayerStore.getState().playSong(guest("Boats"), [guest("Boats")])
    await wait(5000)
    usePlayerStore.setState({ repeatMode: "none", sleepTimer: { mode: "end-of-track" } })
    await wait(5000)
    useSettingsStore.setState({ continuePlayback: false })
    usePlayerStore.setState({ sleepTimer: null })
    await wait(5000)
    expect(asked()).toEqual([])
    stop()
  })
})

describe("similar songs from the menu", () => {
  it("take the place of the queue of a file, which goes on playing", async () => {
    mixes["song=1"] = ["Rain"]
    usePlayerStore.getState().playSong(file(1, "Mine"), [file(1, "Mine"), file(2, "Other")])
    usePlayerStore.setState({ seek: 33 })
    await playSimilar(file(1, "Mine"))
    expect([titles(), usePlayerStore.getState().seek, usePlayerStore.getState().isPlaying]).toEqual([["Mine", "Rain"], 33, true])
    expect(toast.success).toHaveBeenCalledWith('Songs like "Mine" come next')
  })

  it("play another song first, and say so when there are none", async () => {
    mixes["song=2"] = []
    usePlayerStore.getState().playSong(file(1, "Mine"), [file(1, "Mine")])
    await playSimilar(file(2, "Other"))
    expect(titles()).toEqual(["Other"])
    expect(toast.info).toHaveBeenCalledWith('There are no songs like "Other"')
  })

  it("come from the library where YouTube is off, and none of them is the same song again", async () => {
    useAddonStore.setState({ addons: [] })
    api.post.mockResolvedValue({ data: [file(3, "Other (Live)"), file(4, "Rain"), file(5, "Tide")].map((song) => ({ song, why: { kind: "genre", name: "Folk" } })) })
    await playSimilar(file(2, "Other"))
    expect(api.post).toHaveBeenCalledWith("/songs/goes-with", { ids: [2] })
    expect(titles()).toEqual(["Other", "Rain", "Tide"])
    expect(api.get).not.toHaveBeenCalled()
  })
})
