/**
 * useAudioPlayer — WD-11 stale-end-handler guard regression tests.
 *
 * The tick-triggered repeat-one crossfade race (WD-11) is a timing issue between
 * two async paths inside a React hook that depends on Howler.js, AudioContext, and
 * DOM timers. Full reproduction requires browser integration (Playwright) with real
 * audio playback — node-level Vitest cannot render the hook or drive audio events.
 *
 * What we CAN test at the store level:
 * - repeat-one mode + crossfade configuration resolves correctly
 * - the store's repeat-one cycle behavior
 * - preload song selection logic picks the same song in repeat-one mode
 *
 * The stale-engine guard itself (`engineRef.current !== engine`) is a simple
 * identity check inside the end handler — verified by code review and the
 * debug logging enabled via localStorage.setItem("aurora-debug-audio", "1").
 *
 * For browser-level regression, use the Playwright repro scripts in /tmp/
 * (aurora-fadelock-*.mjs) which exercise the full crossfade pipeline.
 */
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

describe("play-report: fire-once per engine instance", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("Slice A: fresh reporter posts once for the given song", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)
    const [report] = createPlayReport(post)

    report("42", BODY)

    expect(post).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledWith("/songs/42/played", BODY)
  })

  it("Slice B1: second call on same reporter does not post again", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)
    const [report] = createPlayReport(post)

    report("42", BODY)
    report("42", BODY)  // resume after pause — same engine

    expect(post).toHaveBeenCalledOnce()
  })

  it("Slice B2: rejected post is swallowed, does not throw", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<unknown>>().mockRejectedValue(new Error("network"))
    const [report] = createPlayReport(post)

    // Must not throw
    expect(() => report("42", BODY)).not.toThrow()

    // Give the microtask queue a tick so .catch runs
    await new Promise((r) => setTimeout(r, 0))

    expect(post).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledWith("/songs/42/played", BODY)
  })

  it("Slice C: new reporter for same song posts once (new engine instance)", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)

    // First engine instance plays song 42
    const [report1] = createPlayReport(post)
    report1("42", BODY)
    expect(post).toHaveBeenCalledOnce()

    // Second engine instance (e.g. repeat-one re-creation) plays same song
    const [report2] = createPlayReport(post)
    report2("42", BODY)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenNthCalledWith(1, "/songs/42/played", BODY)
    expect(post).toHaveBeenNthCalledWith(2, "/songs/42/played", BODY)
  })
})

describe("play-report: reset for same-engine repeat-one fallback (F1 regression)", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("Slice D: report once, suppressed, reset, report again", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)
    const [report, reset] = createPlayReport(post)

    // First play reports once
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(1)
    expect(post).toHaveBeenCalledWith("/songs/42/played", BODY)

    // Fire-once blocks subsequent calls (normal pause/resume)
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(1)

    // Reset: re-arm for same-engine repeat-one natural-end fallback
    reset()

    // Next play reports exactly once more
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenLastCalledWith("/songs/42/played", BODY)

    // Fire-once blocks again after reset
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(2)
  })

  it("no reset means no extra report (bare seek / normal resume)", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)
    const [report] = createPlayReport(post)

    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(1)

    // Without reset(), repeated calls are suppressed — bare seek / resume
    report("42", BODY)
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it("multiple resets each permit exactly one additional report", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)
    const [report, reset] = createPlayReport(post)

    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(1)

    // First repeat-one loop
    reset()
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(2)

    // Second repeat-one loop
    reset()
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(3)

    // Still fire-once after each reset
    report("42", BODY)
    expect(post).toHaveBeenCalledTimes(3)
  })

  it("reset + different song still posts the correct song id", async () => {
    const { createPlayReport } = await import("@/hooks/useAudioPlayer")
    const post = vi.fn<(path: string, body: unknown) => Promise<void>>().mockResolvedValue(undefined)
    const [report, reset] = createPlayReport(post)

    report("42", BODY)
    reset()
    report("99", BODY)
    expect(post).toHaveBeenCalledTimes(2)
    expect(post).toHaveBeenNthCalledWith(1, "/songs/42/played", BODY)
    expect(post).toHaveBeenNthCalledWith(2, "/songs/99/played", BODY)
  })
})

describe("repeat-one + crossfade config resolution", () => {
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

  it("crossfade settings persist correctly", async () => {
    const { useSettingsStore } = await import("@/stores/settingsStore")

    // Enable crossfade
    useSettingsStore.getState().setCrossfadeEnabled(true)
    useSettingsStore.getState().setCrossfadeDuration(5)

    const state = useSettingsStore.getState()
    expect(state.crossfadeEnabled).toBe(true)
    expect(state.crossfadeDuration).toBe(5)
  })

  it("repeat-one with crossfade: preload targets same song", async () => {
    const { usePlayerStore } = await import("@/stores/playerStore")
    const songs = [makeSong(1)]

    usePlayerStore.getState().playSong(songs[0], songs)
    usePlayerStore.getState().cycleRepeat() // none -> all
    usePlayerStore.getState().cycleRepeat() // all -> one
    expect(usePlayerStore.getState().repeatMode).toBe("one")

    // The store state is correct for the preload path:
    // currentSong === queue[queueIndex] === the only song
    const state = usePlayerStore.getState()
    expect(state.currentSong?.id).toBe(1)
    expect(state.queue[state.queueIndex]?.id).toBe(1)
    // In repeat-one, preloadNextIfNeeded picks currentSong as nextSong
    // This is the song that gets preloaded for gapless self-loop
  })
})

describe("crossfade natural-end: double-next race symptom", () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it("single next() on 2-song queue advances correctly", async () => {
    const { usePlayerStore } = await import("@/stores/playerStore")
    const songs = [makeSong(1), makeSong(2)]
    usePlayerStore.getState().playSong(songs[0], songs)
    expect(usePlayerStore.getState().queueIndex).toBe(0)

    usePlayerStore.getState().next()
    const state = usePlayerStore.getState()
    expect(state.currentSong?.id).toBe(2)
    expect(state.queueIndex).toBe(1)
    expect(state.isPlaying).toBe(true)
  })

  it("double next() on 2-song queue stops playback (race symptom)", async () => {
    // This demonstrates the symptom that the W1/P0 fix prevents.
    // When the early crossfade trigger calls next() and the engine's `end`
    // event fires before the React effect strips handlers, the end handler
    // reads the UPDATED queueIndex and calls next() again.
    //
    // With a 2-song queue, the second next() sees queueIndex=1 (last song)
    // and sets isPlaying=false — playback stops at the natural end of song 1.
    const { usePlayerStore } = await import("@/stores/playerStore")
    const songs = [makeSong(1), makeSong(2)]
    usePlayerStore.getState().playSong(songs[0], songs)

    // First next() — tick crossfade trigger advances to song 2
    usePlayerStore.getState().next()
    expect(usePlayerStore.getState().currentSong?.id).toBe(2)
    expect(usePlayerStore.getState().isPlaying).toBe(true)

    // Second next() — stale end handler fires, reads updated queueIndex
    usePlayerStore.getState().next()
    const state = usePlayerStore.getState()
    expect(state.currentSong?.id).toBe(2) // still song 2 (queue end)
    expect(state.isPlaying).toBe(false)   // BUG SYMPTOM: playback stopped
  })

  it("double next() on 3-song queue skips a song (race symptom)", async () => {
    // With 3+ songs, the race causes a skip rather than a stop.
    const { usePlayerStore } = await import("@/stores/playerStore")
    const songs = [makeSong(1), makeSong(2), makeSong(3)]
    usePlayerStore.getState().playSong(songs[0], songs)

    // First next() — should go to song 2
    usePlayerStore.getState().next()
    expect(usePlayerStore.getState().currentSong?.id).toBe(2)

    // Second next() — skips song 2, goes to song 3
    usePlayerStore.getState().next()
    expect(usePlayerStore.getState().currentSong?.id).toBe(3)
    expect(usePlayerStore.getState().queueIndex).toBe(2)
  })
})
