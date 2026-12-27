/**
 * useAudioPlayer — WD-11 stale-end-handler guard regression tests.
 *
 * The tick-triggered repeat-one crossfade race (WD-11) is a timing issue between
 * two async paths inside a React hook that depends on Howler.js, AudioContext, and
 * DOM timers. Full reproduction requires browser integration (Playwright) with real
 * audio playback — node-level Vitest cannot render the hook or drive audio events.
 *
 * What we CAN test at the store level:
 * - the store's next() still advances in repeat-one mode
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
