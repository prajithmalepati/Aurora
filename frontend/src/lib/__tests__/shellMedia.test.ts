import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Song } from "@/types"

const invoke = vi.fn()
let pushed: (e: { payload: unknown }) => void
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }))
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, handler: typeof pushed) => {
    pushed = handler
    return () => {}
  },
}))
vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} })
vi.stubGlobal("window", { __TAURI_INTERNALS__: {}, __AURORA_BASE_URL__: "http://127.0.0.1:9001", __AURORA_TOKEN__: "secret" })

const { connectShellMedia, heardFrom, isNews, placeBy, shellShows, useShellMedia } = await import("../shellMedia")
const { press } = await import("@/hooks/useMediaSession")
const { registerSeek } = await import("@/lib/seekBridge")
const { usePlayerStore } = await import("@/stores/playerStore")
const { useSettingsStore } = await import("@/stores/settingsStore")

const song = (id: number, extra: Partial<Song> = {}) =>
  ({ id, title: `Song ${id}`, artist: "A", album: null, duration: 200, file_path: `/m/${id}.flac`, source: "local", ...extra }) as Song
const remote = (id: number) => song(id, { file_path: null, source: "server:1" })

describe("who shows the song", () => {
  const own = { ownEngine: true, isCrossfading: false }
  const ask = (before: boolean, s: Song | null, heard: [number, boolean] | null, how = own) =>
    shellShows(before, s, heard && { songId: String(heard[0]), byShell: heard[1] }, how)

  it("is the shell from the first sound of its engine on", () => {
    expect(ask(false, song(1), null)).toBe(false)
    expect(ask(false, song(1), [1, true])).toBe(true)
    expect(ask(false, song(1), [1, false])).toBe(false)
    expect(ask(true, null, [1, true])).toBe(false)
  })
  it("stays the shell between two songs of its engine", () => {
    expect(ask(true, song(2), [1, true])).toBe(true)
  })
  it("is the page at once when the next song is not for that engine", () => {
    expect(ask(true, remote(2), [1, true])).toBe(false)
    expect(ask(true, song(2), [1, true], { ...own, ownEngine: false })).toBe(false)
  })
  it("is the page when the engine could not play the song after all", () => {
    expect(ask(true, song(2), [2, false])).toBe(false)
  })
  it("stays the page until its song has faded out", () => {
    expect(ask(false, song(2), [2, true], { ...own, isCrossfading: true })).toBe(false)
    expect(ask(false, song(2), [2, true])).toBe(true)
    expect(ask(true, song(2), [2, true], { ...own, isCrossfading: true })).toBe(true)
  })
})

describe("what is news", () => {
  const now = { id: 1, title: "T", artist: "A", album: "", cover: null, playing: true, position: 10, duration: 60 }
  const told = { now, at: 1000 }

  it("is not the time going by", () => {
    expect(placeBy(told, 6000)).toBe(15)
    expect(placeBy(told, 90_000)).toBe(60)
    expect(isNews(told, { ...now, position: 15.2 }, 6000)).toBe(false)
  })
  it("is a jump, a pause, another song, and the end of it all", () => {
    expect(isNews(told, { ...now, position: 30 }, 6000)).toBe(true)
    expect(isNews(told, { ...now, position: 15, playing: false }, 6000)).toBe(true)
    expect(isNews(told, { ...now, position: 15, id: 2 }, 6000)).toBe(true)
    expect(isNews(told, null, 6000)).toBe(true)
  })
  it("is nothing where nothing was, but for a page that was just loaded", () => {
    expect(isNews(null, null, 0)).toBe(false)
    expect(isNews(undefined, null, 0)).toBe(true)
  })
})

describe("the shell is told", () => {
  let stop = () => {}
  const said = () => invoke.mock.calls.map(([, args]) => (args as { now: Record<string, unknown> | null }).now)
  const settle = () => vi.advanceTimersByTimeAsync(0)
  const player = () => usePlayerStore.getState()

  beforeEach(async () => {
    vi.useFakeTimers()
    invoke.mockReset().mockResolvedValue(null)
    useShellMedia.setState({ heard: null, shows: false })
    useSettingsStore.setState({ audioEngine: "native" })
    usePlayerStore.setState({ currentSong: null, isPlaying: false, seek: 0, duration: 0, isCrossfading: false, queue: [], queueIndex: 0, queueHistory: [] })
    stop = connectShellMedia(press)
    await settle()
  })
  afterEach(() => {
    stop()
    registerSeek(null)
    vi.useRealTimers()
  })

  it("nothing but the clearing of an older page's song before its engine is heard", async () => {
    player().playSong(song(1), [song(1), song(2)])
    await settle()
    expect(said()).toEqual([null])
    expect(invoke).toHaveBeenCalledWith("media_show", { now: null })
  })

  it("the song when it sounds, then only what it cannot know", async () => {
    player().playSong(song(1, { album_art_path: "a b.jpg" }), [song(1, { album_art_path: "a b.jpg" }), song(2)])
    heardFrom("1", true)
    await settle()
    expect(said().slice(1)).toEqual([{
      id: 1, title: "Song 1", artist: "A", album: "", cover: "/api/album-art/a%20b.jpg?size=480",
      playing: true, position: 0, duration: 200,
    }])
    expect(JSON.stringify(said())).not.toMatch(/secret|127\.0\.0\.1/)

    for (let s = 0.25; s <= 5; s += 0.25) {
      await vi.advanceTimersByTimeAsync(250)
      player().updateSeek(s)
    }
    expect(said()).toHaveLength(2)

    player().setSeek(100)
    await settle()
    player().togglePlay()
    await settle()
    player().next()
    await settle()
    expect(said().slice(2).map((n) => [n?.id, n?.playing, n?.position])).toEqual([[1, true, 100], [1, false, 100], [2, true, 0]])
  })

  it("a pause with the place it has got to, also when the page's clock stood still", async () => {
    player().playSong(song(1), [song(1)])
    heardFrom("1", true)
    await vi.advanceTimersByTimeAsync(30_000)
    player().togglePlay()
    await settle()
    expect(said().at(-1)).toMatchObject({ playing: false, position: 30 })
  })

  it("that it is over when a song of the page follows", async () => {
    player().playSong(song(1), [song(1), remote(2)])
    heardFrom("1", true)
    player().next()
    await settle()
    expect(said().map((n) => n?.id ?? null)).toEqual([null, 1, null])
    expect(useShellMedia.getState().shows).toBe(false)
  })

  it("and its buttons do what the window's do", async () => {
    const seek = vi.fn()
    registerSeek(seek)
    player().playSong(song(1), [song(1), song(2)])
    pushed({ payload: { action: "play" } })
    expect(player().isPlaying).toBe(true)
    pushed({ payload: { action: "pause" } })
    expect(player().isPlaying).toBe(false)
    pushed({ payload: { action: "toggle" } })
    expect(player().isPlaying).toBe(true)
    pushed({ payload: { action: "next" } })
    expect(player().currentSong?.id).toBe(2)
    pushed({ payload: { action: "previous" } })
    expect(player().currentSong?.id).toBe(1)
    pushed({ payload: { action: "seek", to: 42 } })
    expect(seek.mock.calls).toEqual([[0], [42]])
  })

  it("and Previous starts a cut song at its cut", () => {
    const seek = vi.fn()
    registerSeek(seek)
    const cut = { ...song(2), start_time_ms: 60_000 }
    player().playSong(cut, [song(1), cut])
    player().setSeek(80)
    pushed({ payload: { action: "previous" } })
    expect(seek.mock.calls).toEqual([[60]])
    expect(player().currentSong?.id).toBe(2)
  })
})
