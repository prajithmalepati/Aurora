import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const store: Record<string, string> = {}
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => store[k] ?? null,
    setItem: (k: string, v: string) => { store[k] = v },
    removeItem: (k: string) => { delete store[k] },
  },
})

const song = (id: number) => ({
  id, title: `S${id}`, artist: "A", album: null, duration: 180,
  file_path: `/m/${id}.mp3`, source: "local", tags: [], playlists: [],
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
})

async function fresh() {
  vi.resetModules()
  const { usePlayerStore } = await import("@/stores/playerStore")
  const songs = [song(1), song(2), song(3)]
  usePlayerStore.getState().playSong(songs[0] as never, songs as never)
  return usePlayerStore
}

describe("sleep timer", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1_000_000) })
  afterEach(() => { vi.useRealTimers() })

  it("minutes mode pauses when it fires and clears itself", async () => {
    const s = await fresh()
    s.getState().setSleepTimer({ mode: "minutes", endsAt: Date.now() + 15 * 60_000 })
    expect(s.getState().sleepTimer).toEqual({ mode: "minutes", endsAt: 1_000_000 + 900_000 })
    vi.advanceTimersByTime(14 * 60_000)
    expect(s.getState().isPlaying).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(s.getState().isPlaying).toBe(false)
    expect(s.getState().sleepTimer).toBeNull()
  })

  it("clearSleepTimer cancels the timeout; replacing restarts it", async () => {
    const s = await fresh()
    s.getState().setSleepTimer({ mode: "minutes", endsAt: Date.now() + 60_000 })
    s.getState().clearSleepTimer()
    vi.advanceTimersByTime(120_000)
    expect(s.getState().isPlaying).toBe(true)
    s.getState().setSleepTimer({ mode: "minutes", endsAt: Date.now() + 60_000 })
    s.getState().setSleepTimer({ mode: "minutes", endsAt: Date.now() + 120_000 })
    vi.advanceTimersByTime(60_000)
    expect(s.getState().isPlaying).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(s.getState().isPlaying).toBe(false)
  })

  it("end-of-track: next() stops instead of advancing and clears", async () => {
    const s = await fresh()
    s.getState().setSleepTimer({ mode: "end-of-track" })
    s.getState().next()
    expect(s.getState().isPlaying).toBe(false)
    expect(s.getState().currentSong?.id).toBe(1)
    expect(s.getState().sleepTimer).toBeNull()
    s.getState().next()
    expect(s.getState().currentSong?.id).toBe(2)
  })

  it("end-of-track: skip() advances and stays armed", async () => {
    const s = await fresh()
    s.getState().setSleepTimer({ mode: "end-of-track" })
    s.getState().skip()
    expect(s.getState().currentSong?.id).toBe(2)
    expect(s.getState().isPlaying).toBe(true)
    expect(s.getState().sleepTimer).toEqual({ mode: "end-of-track" })
    s.getState().next()
    expect(s.getState().currentSong?.id).toBe(2)
    expect(s.getState().isPlaying).toBe(false)
  })

  it("end-of-track replaces a running minutes timer", async () => {
    const s = await fresh()
    s.getState().setSleepTimer({ mode: "minutes", endsAt: Date.now() + 60_000 })
    s.getState().setSleepTimer({ mode: "end-of-track" })
    vi.advanceTimersByTime(120_000)
    expect(s.getState().isPlaying).toBe(true)
  })
})
