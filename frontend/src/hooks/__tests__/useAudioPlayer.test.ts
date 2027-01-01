/* What the player's store does at a song's end. The crossfades themselves are checked in a real browser: e2e/playback.mjs. */
import { describe, it, expect, vi, beforeEach } from "vitest"

// Mock localStorage for node environment
const storage: Record<string, string> = {}
globalThis.localStorage = {
  getItem: (k: string) => storage[k] ?? null,
  setItem: (k: string, v: string) => { storage[k] = v },
  removeItem: (k: string) => { delete storage[k] },
  clear: () => { for (const k in storage) delete storage[k] },
  get length() { return Object.keys(storage).length },
  key: (i: number) => Object.keys(storage)[i] ?? null,
}

vi.mock("@/lib/api", () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  BASE_URL: "http://localhost:8000/api",
  getAuroraToken: () => undefined,
  getBaseUrl: () => "http://localhost:8000",
  withToken: (url: string) => url,
}))

vi.mock("@/stores/playlistStore", () => ({
  usePlaylistStore: {
    getState: () => ({ playlists: [] }),
  },
}))

const BODY = { started_at: 1_700_000_000, listened_ms: 30_000 }

function makeSong(id: number) {
  return {
    id,
    title: `Song ${id}`,
    artist: `Artist ${id}`,
    album: null,
    duration: 180,
    file_path: `/music/song${id}.mp3`,
    source: "local",
    tags: [],
    playlists: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  }
}

describe("play-report: only news, once per play instance", () => {
  const reporter = async (answer: () => Promise<unknown> = () => Promise.resolve()) => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<unknown>>(answer)
    return { post, report: createPlayReport(post) }
  }
  const more = { ...BODY, listened_ms: BODY.listened_ms + 1 }
  beforeEach(() => {
    vi.resetModules()
  })

  it("posts the same listened time once, and more of it again", async () => {
    const { post, report } = await reporter()
    expect(report.begun).toBe(false)
    report.report("42", BODY)
    report.report("42", BODY)
    expect(post).toHaveBeenCalledExactlyOnceWith("/songs/42/played", BODY)
    expect(report.begun).toBe(true)
    report.report("42", more)
    expect(post).toHaveBeenLastCalledWith("/songs/42/played", more)
    report.report("42", BODY)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it("tells of a song from outside the library with its name", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn(() => Promise.resolve())
    const guest = { ...makeSong(-5), album: null, duration: 200.4, source: "addon:aurora.youtube", external_id: "abc", artwork_url: "https://i/1.jpg" }
    createPlayReport(post, guest).report("-5", BODY)
    const song = { external_id: "abc", title: guest.title, artist: guest.artist, album: null, duration: 200, artwork_url: "https://i/1.jpg" }
    expect(post).toHaveBeenCalledExactlyOnceWith("/addons/aurora.youtube/heard", { song, ...BODY })
    // not known which one it was
    createPlayReport(post).report("-5", BODY)
    expect(post).toHaveBeenCalledOnce()
  })

  it("starts anew after reset: the next loop of a repeating song", async () => {
    const { post, report } = await reporter()
    report.report("42", BODY)
    report.reset()
    expect(report.begun).toBe(false)
    report.report("42", BODY)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it("swallows a rejected post", async () => {
    const { post, report } = await reporter(() => Promise.reject(new Error("network")))
    expect(() => report.report("42", BODY)).not.toThrow()
    await new Promise((r) => setTimeout(r, 0))
    expect(post).toHaveBeenCalledOnce()
  })

  it("tells the History page once the server has it", async () => {
    const { onPlaysChanged } = await import("@/lib/playsChanged")
    const heard = vi.fn()
    onPlaysChanged(heard)
    const { report } = await reporter()
    report.report("42", BODY)
    await new Promise((r) => setTimeout(r, 0))
    expect(heard).toHaveBeenCalledOnce()
  })
})

describe("repeat-one", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("repeat-one mode: store next() still advances (engine handles loop)", async () => {
    const { usePlayerStore } = await import("@/stores/playerStore")
    const songs = [makeSong(1), makeSong(2), makeSong(3)]

    usePlayerStore.getState().playSong(songs[0], songs)
    usePlayerStore.getState().cycleRepeat() // none -> all
    usePlayerStore.getState().cycleRepeat() // all -> one
    expect(usePlayerStore.getState().repeatMode).toBe("one")

    // Store-level next() advances even in repeat-one — the repeat loop is
    // handled by useAudioPlayer's end handler, not the store.
    usePlayerStore.getState().next()
    const state = usePlayerStore.getState()
    expect(state.currentSong?.id).toBe(2)
    expect(state.isPlaying).toBe(true)
  })
})
