import { describe, it, expect, beforeEach, vi } from "vitest"
import type { Song } from "@/types"

// Node environment: provide an in-memory localStorage before the store module
// loads (it reads the saved volume at import time).
const { storage, localStorageMock } = vi.hoisted(() => {
  const storage: Record<string, string> = {}
  const localStorageMock = {
    getItem: (key: string) => storage[key] ?? null,
    setItem: vi.fn((key: string, value: string) => { storage[key] = value }),
    removeItem: vi.fn((key: string) => { delete storage[key] }),
    clear: () => { for (const k in storage) delete storage[k] },
  }
  vi.stubGlobal("localStorage", localStorageMock)
  return { storage, localStorageMock }
})

vi.mock("@/lib/api", () => ({ api: { post: vi.fn() } }))

import { usePlayerStore, isPlayable } from "@/stores/playerStore"

// ─── helpers ─────────────────────────────────────────────────────────────────

function song(overrides: Partial<Song> = {}): Song {
  return {
    id: overrides.id ?? 1,
    title: overrides.title ?? "Test Song",
    artist: overrides.artist ?? "Test Artist",
    album: overrides.album ?? "Test Album",
    duration: overrides.duration ?? 180,
    file_path: overrides.file_path ?? "/music/test.mp3",
    source: overrides.source ?? "local",
    tags: overrides.tags ?? [],
    playlists: overrides.playlists ?? [],
    created_at: overrides.created_at ?? "2026-01-01T00:00:00Z",
    updated_at: overrides.updated_at ?? "2026-01-01T00:00:00Z",
    ...overrides,
  }
}

function addonSong(overrides: Partial<Song> = {}): Song {
  return song({ source: "addon:spotify", file_path: null, ...overrides })
}

/** Reset the store to a clean initial state. */
function resetStore() {
  usePlayerStore.setState({
    currentSong: null,
    queue: [],
    queueIndex: 0,
    queueHistory: [],
    isPlaying: false,
    volume: 0.7,
    preMuteVolume: 0.7,
    seek: 0,
    duration: 0,
    repeatMode: "none",
    isShuffled: false,
    originalQueue: [],
    queuePlaylistId: null,
    isBuffering: false,
    isCrossfading: false,
    crossfadeFromTitle: null,
  })
}

// ─── tests ───────────────────────────────────────────────────────────────────

describe("isPlayable", () => {
  it("returns true for songs with file_path", () => {
    expect(isPlayable(song({ file_path: "/music/track.mp3" }))).toBe(true)
  })

  it("returns true for addon songs", () => {
    expect(isPlayable(addonSong())).toBe(true)
  })

  it("returns false for songs with no file_path and no addon source", () => {
    expect(isPlayable(song({ file_path: null, source: "local" }))).toBe(false)
  })

  it("returns false for songs with null file_path and empty source", () => {
    expect(isPlayable(song({ file_path: null, source: "" }))).toBe(false)
  })
})

describe("playerStore", () => {
  beforeEach(() => {
    resetStore()
    localStorageMock.clear()
    localStorageMock.setItem.mockClear()
    localStorageMock.removeItem.mockClear()
  })

  // ── initial state ────────────────────────────────────────────────────────

  describe("initial state", () => {
    it("has no current song", () => {
      expect(usePlayerStore.getState().currentSong).toBeNull()
    })

    it("has empty queue", () => {
      expect(usePlayerStore.getState().queue).toEqual([])
    })

    it("is not playing", () => {
      expect(usePlayerStore.getState().isPlaying).toBe(false)
    })

    it("defaults volume to 0.7", () => {
      expect(usePlayerStore.getState().volume).toBe(0.7)
    })

    it("defaults repeatMode to none", () => {
      expect(usePlayerStore.getState().repeatMode).toBe("none")
    })
  })

  // ── playSong ─────────────────────────────────────────────────────────────

  describe("playSong", () => {
    it("sets currentSong and isPlaying", () => {
      const s = song({ id: 1 })
      usePlayerStore.getState().playSong(s)
      const state = usePlayerStore.getState()
      expect(state.currentSong).toEqual(s)
      expect(state.isPlaying).toBe(true)
    })

    it("uses single-song queue when no queue provided", () => {
      const s = song({ id: 1 })
      usePlayerStore.getState().playSong(s)
      expect(usePlayerStore.getState().queue).toEqual([s])
      expect(usePlayerStore.getState().queueIndex).toBe(0)
    })

    it("uses provided queue and finds correct index", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[1], songs)
      const state = usePlayerStore.getState()
      expect(state.queue).toEqual(songs)
      expect(state.queueIndex).toBe(1)
    })

    it("filters out unplayable songs from queue", () => {
      const playable = song({ id: 1, file_path: "/music/a.mp3" })
      const unplayable = song({ id: 2, file_path: null, source: "local" })
      usePlayerStore.getState().playSong(playable, [playable, unplayable])
      expect(usePlayerStore.getState().queue).toEqual([playable])
    })

    it("resets seek to 0 and sets duration", () => {
      const s = song({ id: 1, duration: 240 })
      usePlayerStore.getState().playSong(s)
      expect(usePlayerStore.getState().seek).toBe(0)
      expect(usePlayerStore.getState().duration).toBe(240)
    })

    it("resets shuffle state", () => {
      usePlayerStore.setState({ isShuffled: true, originalQueue: [song({ id: 99 })] })
      usePlayerStore.getState().playSong(song({ id: 1 }))
      expect(usePlayerStore.getState().isShuffled).toBe(false)
      expect(usePlayerStore.getState().originalQueue).toEqual([])
    })

    it("stores playlistId", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }), undefined, 42)
      expect(usePlayerStore.getState().queuePlaylistId).toBe(42)
    })

    it("ignores unplayable songs", () => {
      const unplayable = song({ id: 1, file_path: null, source: "local" })
      usePlayerStore.getState().playSong(unplayable)
      expect(usePlayerStore.getState().currentSong).toBeNull()
    })

    it("pushes previous song into history", () => {
      const s1 = song({ id: 1 })
      const s2 = song({ id: 2 })
      usePlayerStore.getState().playSong(s1)
      usePlayerStore.getState().playSong(s2)
      expect(usePlayerStore.getState().queueHistory).toEqual([s1])
    })

    it("does not push duplicate into history when replaying same song", () => {
      const s1 = song({ id: 1 })
      usePlayerStore.getState().playSong(s1)
      usePlayerStore.getState().playSong(s1)
      expect(usePlayerStore.getState().queueHistory).toEqual([])
    })

    it("caps history at MAX_HISTORY (100)", () => {
      for (let i = 0; i < 110; i++) {
        usePlayerStore.getState().playSong(song({ id: i }))
      }
      expect(usePlayerStore.getState().queueHistory.length).toBeLessThanOrEqual(100)
    })
  })

  // ── togglePlay ───────────────────────────────────────────────────────────

  describe("togglePlay", () => {
    it("toggles isPlaying when currentSong exists", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }))
      expect(usePlayerStore.getState().isPlaying).toBe(true)
      usePlayerStore.getState().togglePlay()
      expect(usePlayerStore.getState().isPlaying).toBe(false)
      usePlayerStore.getState().togglePlay()
      expect(usePlayerStore.getState().isPlaying).toBe(true)
    })

    it("does nothing when no currentSong", () => {
      usePlayerStore.getState().togglePlay()
      expect(usePlayerStore.getState().isPlaying).toBe(false)
    })
  })

  // ── next ─────────────────────────────────────────────────────────────────

  describe("next", () => {
    it("advances to next song in queue", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().next()
      expect(usePlayerStore.getState().currentSong?.id).toBe(2)
      expect(usePlayerStore.getState().queueIndex).toBe(1)
    })

    it("pushes outgoing song into history", () => {
      const songs = [song({ id: 1 }), song({ id: 2 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().next()
      expect(usePlayerStore.getState().queueHistory).toEqual([songs[0]])
    })

    it("wraps to start when repeatMode is all", () => {
      const songs = [song({ id: 1 }), song({ id: 2 })]
      usePlayerStore.getState().playSong(songs[1], songs)
      usePlayerStore.setState({ repeatMode: "all" })
      usePlayerStore.getState().next()
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
      expect(usePlayerStore.getState().queueIndex).toBe(0)
    })

    it("stops at end of queue when repeatMode is none", () => {
      const songs = [song({ id: 1 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().next()
      expect(usePlayerStore.getState().isPlaying).toBe(false)
      // currentSong stays visible
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
    })

    it("resets seek and sets duration on advance", () => {
      const songs = [song({ id: 1, duration: 100 }), song({ id: 2, duration: 200 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.setState({ seek: 50 })
      usePlayerStore.getState().next()
      expect(usePlayerStore.getState().seek).toBe(0)
      expect(usePlayerStore.getState().duration).toBe(200)
    })
  })

  it("an empty queue has no next song, also with repeat all, and the armed timer stays", () => {
    usePlayerStore.getState().cycleRepeat()
    usePlayerStore.getState().setSleepTimer({ mode: "end-of-track" })
    expect(() => usePlayerStore.getState().skip()).not.toThrow()
    expect(usePlayerStore.getState()).toMatchObject({ currentSong: null, isPlaying: false, sleepTimer: { mode: "end-of-track" } })
    usePlayerStore.getState().clearSleepTimer()
  })

  // ── previous ─────────────────────────────────────────────────────────────

  describe("previous", () => {
    it("restarts current song when seek > 3", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }))
      usePlayerStore.setState({ seek: 10 })
      usePlayerStore.getState().previous()
      expect(usePlayerStore.getState().seek).toBe(0)
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
    })

    it("pops from history when available and seek <= 3", () => {
      const s1 = song({ id: 1 })
      const s2 = song({ id: 2 })
      usePlayerStore.getState().playSong(s1)
      usePlayerStore.getState().playSong(s2)
      usePlayerStore.setState({ seek: 0 })
      usePlayerStore.getState().previous()
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
      expect(usePlayerStore.getState().queueHistory).toEqual([])
    })

    it("falls back to queue[queueIndex - 1] when history is empty", () => {
      const songs = [song({ id: 1 }), song({ id: 2 })]
      usePlayerStore.getState().playSong(songs[1], songs)
      // Clear history manually
      usePlayerStore.setState({ queueHistory: [], seek: 0 })
      usePlayerStore.getState().previous()
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
      expect(usePlayerStore.getState().queueIndex).toBe(0)
    })

    it("restarts when at queue start with no history and seek <= 3", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }))
      usePlayerStore.setState({ seek: 2 })
      usePlayerStore.getState().previous()
      expect(usePlayerStore.getState().seek).toBe(0)
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
    })

    it("finds history song in queue and sets correct index", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().playSong(songs[2], songs)
      // queueHistory = [songs[0]], queueIndex=2, seek=0
      usePlayerStore.getState().previous()
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
      expect(usePlayerStore.getState().queueIndex).toBe(0)
    })
  })

  describe("a heard song the queue does not hold", () => {
    const [a, b, c, d] = [1, 2, 3, 4].map((id) => song({ id }))
    const ids = () => usePlayerStore.getState().queue.map((s) => s.id)

    it("previous() puts it before the song it left, which is next again", () => {
      usePlayerStore.getState().playSong(a)
      usePlayerStore.getState().playSong(c, [b, c, d])
      usePlayerStore.getState().previous()
      expect(usePlayerStore.getState().currentSong?.id).toBe(1)
      expect(ids()).toEqual([2, 1, 3, 4])
      usePlayerStore.getState().next()
      expect(usePlayerStore.getState().currentSong?.id).toBe(3)
    })

    it("stays there when shuffle is switched off", () => {
      usePlayerStore.setState({ queueHistory: [a], currentSong: c, queue: [d, c, b], queueIndex: 1, isShuffled: true, originalQueue: [b, c, d] })
      usePlayerStore.getState().previous()
      expect(ids()).toEqual([4, 1, 3, 2])
      usePlayerStore.getState().toggleShuffle()
      expect(ids()).toEqual([2, 1, 3, 4])
      expect(usePlayerStore.getState().queueIndex).toBe(1)
    })

    it("playHeard does the same, keeps shuffle, and remembers what it left", () => {
      usePlayerStore.setState({ queueHistory: [a, b], currentSong: c, queue: [d, c, b], queueIndex: 1, isShuffled: true, originalQueue: [b, c, d] })
      usePlayerStore.getState().playHeard(a)
      expect(ids()).toEqual([4, 1, 3, 2])
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 1 }, queueIndex: 1, isShuffled: true, isPlaying: true })
      expect(usePlayerStore.getState().queueHistory).toEqual([a, b, c])
      // one the queue holds is played where it stands
      usePlayerStore.getState().playHeard(b)
      expect(ids()).toEqual([4, 1, 3, 2])
      expect(usePlayerStore.getState().queueIndex).toBe(3)
    })
  })

  // ── volume ───────────────────────────────────────────────────────────────

  describe("setVolume", () => {
    it("clamps to [0, 1]", () => {
      usePlayerStore.getState().setVolume(1.5)
      expect(usePlayerStore.getState().volume).toBe(1)
      usePlayerStore.getState().setVolume(-0.5)
      expect(usePlayerStore.getState().volume).toBe(0)
    })

    it("persists to localStorage", () => {
      usePlayerStore.getState().setVolume(0.5)
      expect(localStorageMock.setItem).toHaveBeenCalledWith("aurora-volume", "0.5")
    })

    it("updates preMuteVolume when volume > 0", () => {
      usePlayerStore.getState().setVolume(0.3)
      expect(usePlayerStore.getState().preMuteVolume).toBe(0.3)
    })

    it("does not update preMuteVolume when volume is 0", () => {
      usePlayerStore.setState({ preMuteVolume: 0.7 })
      usePlayerStore.getState().setVolume(0)
      expect(usePlayerStore.getState().preMuteVolume).toBe(0.7)
    })
  })

  describe("toggleMute", () => {
    it("mutes: sets volume to 0, saves preMuteVolume", () => {
      usePlayerStore.setState({ volume: 0.6, preMuteVolume: 0.6 })
      usePlayerStore.getState().toggleMute()
      expect(usePlayerStore.getState().volume).toBe(0)
      expect(usePlayerStore.getState().preMuteVolume).toBe(0.6)
    })

    it("unmutes: restores preMuteVolume", () => {
      usePlayerStore.setState({ volume: 0, preMuteVolume: 0.8 })
      usePlayerStore.getState().toggleMute()
      expect(usePlayerStore.getState().volume).toBe(0.8)
    })

    it("falls back to 0.7 when preMuteVolume is 0", () => {
      usePlayerStore.setState({ volume: 0, preMuteVolume: 0 })
      usePlayerStore.getState().toggleMute()
      expect(usePlayerStore.getState().volume).toBe(0.7)
    })

    it("persists volume to localStorage on mute", () => {
      usePlayerStore.setState({ volume: 0.5 })
      usePlayerStore.getState().toggleMute()
      expect(localStorageMock.setItem).toHaveBeenCalledWith("aurora-volume", "0")
    })

    it("persists volume to localStorage on unmute", () => {
      usePlayerStore.setState({ volume: 0, preMuteVolume: 0.9 })
      usePlayerStore.getState().toggleMute()
      expect(localStorageMock.setItem).toHaveBeenCalledWith("aurora-volume", "0.9")
    })
  })

  // ── seek / duration ──────────────────────────────────────────────────────

  describe("setSeek / setDuration / updateSeek", () => {
    it("setSeek updates seek", () => {
      usePlayerStore.getState().setSeek(42)
      expect(usePlayerStore.getState().seek).toBe(42)
    })

    it("setDuration updates duration", () => {
      usePlayerStore.getState().setDuration(300)
      expect(usePlayerStore.getState().duration).toBe(300)
    })

    it("updateSeek updates seek", () => {
      usePlayerStore.getState().updateSeek(99)
      expect(usePlayerStore.getState().seek).toBe(99)
    })
  })

  // ── stop ─────────────────────────────────────────────────────────────────

  describe("stop", () => {
    it("resets all playback state", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }), [song({ id: 1 })])
      usePlayerStore.setState({ seek: 50, isShuffled: true })
      usePlayerStore.getState().stop()
      const state = usePlayerStore.getState()
      expect(state.currentSong).toBeNull()
      expect(state.isPlaying).toBe(false)
      expect(state.seek).toBe(0)
      expect(state.duration).toBe(0)
      expect(state.queue).toEqual([])
      expect(state.queueIndex).toBe(0)
      expect(state.queueHistory).toEqual([])
      expect(state.isShuffled).toBe(false)
      expect(state.originalQueue).toEqual([])
      expect(state.queuePlaylistId).toBeNull()
    })

    it("removes the persisted queue from localStorage", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }))
      expect(storage["aurora-queue-v1"]).toBeDefined()
      usePlayerStore.getState().stop()
      expect(localStorageMock.removeItem).toHaveBeenCalledWith("aurora-queue-v1")
      expect(storage["aurora-queue-v1"]).toBeUndefined()
    })
  })

  // ── cycleRepeat ──────────────────────────────────────────────────────────

  describe("cycleRepeat", () => {
    it("cycles none → all → one → none", () => {
      usePlayerStore.setState({ repeatMode: "none" })
      usePlayerStore.getState().cycleRepeat()
      expect(usePlayerStore.getState().repeatMode).toBe("all")
      usePlayerStore.getState().cycleRepeat()
      expect(usePlayerStore.getState().repeatMode).toBe("one")
      usePlayerStore.getState().cycleRepeat()
      expect(usePlayerStore.getState().repeatMode).toBe("none")
    })
  })

  // ── toggleShuffle ────────────────────────────────────────────────────────

  describe("toggleShuffle", () => {
    it("shuffles the queue and saves original", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().toggleShuffle()
      const state = usePlayerStore.getState()
      expect(state.isShuffled).toBe(true)
      expect(state.originalQueue).toEqual(songs)
      // Same songs, possibly different order
      expect(state.queue.map((s) => s.id).sort()).toEqual([1, 2, 3])
    })

    it("preserves current song position after shuffle", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[1], songs)
      usePlayerStore.getState().toggleShuffle()
      const state = usePlayerStore.getState()
      expect(state.queue[state.queueIndex].id).toBe(2)
    })

    it("restores original queue on unshuffle", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().toggleShuffle()
      usePlayerStore.getState().toggleShuffle()
      const state = usePlayerStore.getState()
      expect(state.isShuffled).toBe(false)
      expect(state.queue).toEqual(songs)
      expect(state.originalQueue).toEqual([])
    })

    it("does nothing on empty queue", () => {
      usePlayerStore.getState().toggleShuffle()
      expect(usePlayerStore.getState().isShuffled).toBe(false)
    })

    it("preserves current song index after unshuffle", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[2], songs)
      usePlayerStore.getState().toggleShuffle()
      usePlayerStore.getState().toggleShuffle()
      expect(usePlayerStore.getState().queueIndex).toBe(2)
    })
  })

  // ── playNext ─────────────────────────────────────────────────────────────

  describe("playNext", () => {
    it("inserts song after current index", () => {
      const songs = [song({ id: 1 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().playNext(song({ id: 2 }))
      const queue = usePlayerStore.getState().queue
      expect(queue.map((s) => s.id)).toEqual([1, 2, 3])
    })

    it("ignores unplayable songs", () => {
      const songs = [song({ id: 1 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().playNext(song({ id: 2, file_path: null, source: "local" }))
      expect(usePlayerStore.getState().queue).toEqual([songs[0]])
    })

    it("also updates originalQueue when shuffled", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().toggleShuffle()
      usePlayerStore.getState().playNext(song({ id: 4 }))
      const state = usePlayerStore.getState()
      expect(state.originalQueue.map((s) => s.id)).toContain(4)
    })
  })

  it("playNext while shuffled stands behind the same song once shuffle is off", () => {
    const [a, b, c, x] = [1, 2, 3, 9].map((id) => song({ id }))
    usePlayerStore.setState({ currentSong: b, queue: [b, c, a], queueIndex: 0, isShuffled: true, originalQueue: [a, b, c] })
    usePlayerStore.getState().playNext(x)
    expect(usePlayerStore.getState().queue).toEqual([b, x, c, a])
    usePlayerStore.getState().toggleShuffle()
    expect(usePlayerStore.getState().queue).toEqual([a, b, x, c])
  })

  // ── addToQueue ───────────────────────────────────────────────────────────

  describe("addToQueue", () => {
    it("appends song to end of queue", () => {
      const songs = [song({ id: 1 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().addToQueue(song({ id: 2 }))
      const queue = usePlayerStore.getState().queue
      expect(queue.map((s) => s.id)).toEqual([1, 2])
    })

    it("ignores unplayable songs", () => {
      usePlayerStore.getState().playSong(song({ id: 1 }))
      usePlayerStore.getState().addToQueue(song({ id: 2, file_path: null, source: "local" }))
      expect(usePlayerStore.getState().queue.length).toBe(1)
    })

    it("also appends to originalQueue when shuffled", () => {
      const songs = [song({ id: 1 }), song({ id: 2 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().toggleShuffle()
      usePlayerStore.getState().addToQueue(song({ id: 3 }))
      expect(usePlayerStore.getState().originalQueue.map((s) => s.id)).toContain(3)
    })
  })

  describe.each(["addToQueue", "playNext"] as const)("%s while nothing is chosen", (add) => {
    it("waits at the first song, paused and saved", () => {
      const songs = [song({ id: 1, duration: 100 }), song({ id: 2 })]
      usePlayerStore.getState()[add](songs)
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 1 }, queueIndex: 0, isPlaying: false, seek: 0, duration: 100 })
      expect(usePlayerStore.getState().queue).toEqual(songs)
      expect(JSON.parse(storage["aurora-queue-v1"])).toMatchObject({ queueIds: [1, 2], currentSongId: 1 })
      usePlayerStore.getState().togglePlay()
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 1 }, isPlaying: true })
    })
  })

  // ── reorderQueue ─────────────────────────────────────────────────────────

  describe("reorderQueue", () => {
    it("moves song from one position to another", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().reorderQueue(0, 2)
      expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual([2, 3, 1])
    })

    it("adjusts queueIndex when current song is moved", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs) // index 0
      usePlayerStore.getState().reorderQueue(0, 2)
      expect(usePlayerStore.getState().queueIndex).toBe(2)
    })

    it("adjusts queueIndex when an item before current moves after", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[1], songs) // index 1
      usePlayerStore.getState().reorderQueue(0, 2) // item before current moves after
      expect(usePlayerStore.getState().queueIndex).toBe(0)
    })

    it("adjusts queueIndex when an item after current moves before", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs) // index 0
      usePlayerStore.getState().reorderQueue(2, 0) // item after current moves before
      expect(usePlayerStore.getState().queueIndex).toBe(1)
    })

    it("does nothing for out-of-range indices", () => {
      const songs = [song({ id: 1 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().reorderQueue(-1, 0)
      expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual([1])
      usePlayerStore.getState().reorderQueue(0, 5)
      expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual([1])
    })

    it("does nothing when fromIndex equals toIndex", () => {
      const songs = [song({ id: 1 }), song({ id: 2 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().reorderQueue(1, 1)
      expect(usePlayerStore.getState().queue.map((s) => s.id)).toEqual([1, 2])
    })
  })

  // ── removeFromQueue ──────────────────────────────────────────────────────

  describe("removeFromQueue", () => {
    it("removes a non-current song and adjusts queueIndex", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[1], songs) // index 1
      usePlayerStore.getState().removeFromQueue(0) // remove before current
      expect(usePlayerStore.getState().queueIndex).toBe(0)
      expect(usePlayerStore.getState().queue.length).toBe(2)
    })

    it("does not adjust queueIndex when removing after current", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs) // index 0
      usePlayerStore.getState().removeFromQueue(2)
      expect(usePlayerStore.getState().queueIndex).toBe(0)
    })

    it("advances to next song when removing current song", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[1], songs) // index 1
      usePlayerStore.getState().removeFromQueue(1)
      const state = usePlayerStore.getState()
      expect(state.currentSong?.id).toBe(3)
      expect(state.isPlaying).toBe(true)
    })

    it("stays paused when the paused song is removed", () => {
      const songs = [song({ id: 1 }), song({ id: 2 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().togglePlay()
      usePlayerStore.getState().removeFromQueue(0)
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 2 }, isPlaying: false, seek: 0 })
    })

    it("stops when removing the last song in queue", () => {
      const s = song({ id: 1 })
      usePlayerStore.getState().playSong(s)
      usePlayerStore.getState().removeFromQueue(0)
      expect(usePlayerStore.getState().currentSong).toBeNull()
      expect(usePlayerStore.getState().isPlaying).toBe(false)
    })

    it("does nothing for out-of-range index", () => {
      const songs = [song({ id: 1 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().removeFromQueue(-1)
      expect(usePlayerStore.getState().queue.length).toBe(1)
      usePlayerStore.getState().removeFromQueue(5)
      expect(usePlayerStore.getState().queue.length).toBe(1)
    })

    it("removes from originalQueue when shuffled", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().toggleShuffle()
      const state = usePlayerStore.getState()
      // Find the current song's index and remove a different one
      const currentIdx = state.queueIndex
      const removeIdx = currentIdx === 0 ? 1 : 0
      const removedSongId = state.queue[removeIdx].id
      usePlayerStore.getState().removeFromQueue(removeIdx)
      // The removed song should be gone from both queue and originalQueue
      expect(usePlayerStore.getState().queue.every((s) => s.id !== removedSongId)).toBe(true)
      expect(usePlayerStore.getState().originalQueue.every((s) => s.id !== removedSongId)).toBe(true)
    })
  })

  // ── forget ───────────────────────────────────────────────────────────────

  describe("forget", () => {
    const [a, b, c, d] = [1, 2, 3, 4].map((id) => song({ id, duration: id * 10 }))
    const gone = (...ids: number[]) => (s: Song) => ids.includes(s.id)

    it("takes the songs out everywhere, keeps the place, and saves once", () => {
      usePlayerStore.setState({ currentSong: c, queue: [a, b, c, a, d], queueIndex: 2, queueHistory: [a, b, a], seek: 7, isPlaying: true })
      localStorageMock.setItem.mockClear()
      usePlayerStore.getState().forget(gone(1))
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 3 }, queueIndex: 1, seek: 7, isPlaying: true })
      expect(usePlayerStore.getState().queue).toEqual([b, c, d])
      expect(usePlayerStore.getState().queueHistory).toEqual([b])
      expect(localStorageMock.setItem).toHaveBeenCalledTimes(1)
    })

    it("goes on to the next song that stays, or back to the last one", () => {
      usePlayerStore.setState({ currentSong: b, queue: [a, b, c, d], queueIndex: 1, isPlaying: false, seek: 7 })
      usePlayerStore.getState().forget(gone(2, 3))
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 4 }, queueIndex: 1, isPlaying: false, seek: 0, duration: 40 })
      usePlayerStore.getState().forget(gone(4))
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 1 }, queueIndex: 0 })
      usePlayerStore.getState().forget(gone(1))
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: null, queue: [] })
    })

    it("never leaves a shuffled queue without the one to go back to", () => {
      // songs that carry on after the end of a list stand in the queue alone
      usePlayerStore.setState({ currentSong: d, queue: [b, a, d], queueIndex: 2, isShuffled: true, originalQueue: [a, b] })
      usePlayerStore.getState().forget(gone(1, 2))
      usePlayerStore.getState().toggleShuffle()
      expect(usePlayerStore.getState()).toMatchObject({ currentSong: { id: 4 }, queue: [{ id: 4 }] })
    })

    it("does nothing where no such song is", () => {
      usePlayerStore.setState({ currentSong: a, queue: [a, b], queueIndex: 0 })
      localStorageMock.setItem.mockClear()
      usePlayerStore.getState().forget(gone(9))
      expect(localStorageMock.setItem).not.toHaveBeenCalled()
    })
  })

  // ── clearQueue ───────────────────────────────────────────────────────────

  describe("clearQueue", () => {
    it("keeps only current song when one is playing", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[0], songs)
      usePlayerStore.getState().clearQueue()
      const state = usePlayerStore.getState()
      expect(state.queue).toEqual([songs[0]])
      expect(state.queueIndex).toBe(0)
    })

    it("leaves nothing of a shuffled queue for the end of shuffle to bring back", () => {
      const songs = [song({ id: 1 }), song({ id: 2 }), song({ id: 3 })]
      usePlayerStore.getState().playSong(songs[1], songs)
      usePlayerStore.getState().toggleShuffle()
      usePlayerStore.getState().clearQueue()
      expect(usePlayerStore.getState()).toMatchObject({ isShuffled: false, originalQueue: [] })
      usePlayerStore.getState().toggleShuffle()
      usePlayerStore.getState().toggleShuffle()
      expect(usePlayerStore.getState().queue).toEqual([songs[1]])
    })

    it("calls stop when no current song", () => {
      usePlayerStore.getState().clearQueue()
      expect(usePlayerStore.getState().currentSong).toBeNull()
      expect(usePlayerStore.getState().queue).toEqual([])
    })
  })

  // ── buffering / crossfading ──────────────────────────────────────────────

  describe("setIsBuffering / setCrossfading", () => {
    it("setIsBuffering updates isBuffering", () => {
      usePlayerStore.getState().setIsBuffering(true)
      expect(usePlayerStore.getState().isBuffering).toBe(true)
    })

    it("setCrossfading updates isCrossfading and crossfadeFromTitle", () => {
      usePlayerStore.getState().setCrossfading(true, "Old Song")
      expect(usePlayerStore.getState().isCrossfading).toBe(true)
      expect(usePlayerStore.getState().crossfadeFromTitle).toBe("Old Song")
    })

    it("setCrossfading clears crossfadeFromTitle when false", () => {
      usePlayerStore.getState().setCrossfading(true, "Old Song")
      usePlayerStore.getState().setCrossfading(false)
      expect(usePlayerStore.getState().isCrossfading).toBe(false)
      expect(usePlayerStore.getState().crossfadeFromTitle).toBeNull()
    })
  })
})

describe("playerStore — the same song twice in a row", () => {
  const a = song({ id: 1 })
  const b = song({ id: 2 })
  const starts = () => usePlayerStore.getState().songStarts
  const at = () => usePlayerStore.getState().queueIndex
  const load = (queue: Song[], queueIndex = 0, repeatMode: "none" | "all" | "one" = "none") =>
    usePlayerStore.setState({
      queue, queueIndex, currentSong: queue[queueIndex], repeatMode,
      queueHistory: [], seek: 0, songStarts: 0, sleepTimer: null,
    })

  it("next() from A to A counts a new start and advances", () => {
    load([a, a, b])
    usePlayerStore.getState().next()
    expect([at(), starts()]).toEqual([1, 1])
  })

  it("next() to a different song leaves the count alone", () => {
    load([a, b])
    usePlayerStore.getState().next()
    expect([at(), starts()]).toEqual([1, 0])
  })

  it("the repeat-all wrap from A to A counts", () => {
    load([a, b, a], 2, "all")
    usePlayerStore.getState().next()
    expect([at(), starts()]).toEqual([0, 1])
  })

  it("previous() counts it, from history and from the queue", () => {
    load([a, a])
    usePlayerStore.getState().next()
    usePlayerStore.getState().previous()
    expect([at(), starts()]).toEqual([0, 2])
    load([a, a], 1)
    usePlayerStore.getState().previous()
    expect([at(), starts()]).toEqual([0, 1])
  })

  it("a one-song queue never counts: the loop is the hook's job", () => {
    load([a], 0, "all")
    usePlayerStore.getState().next()
    usePlayerStore.getState().previous()
    expect(starts()).toBe(0)
  })

  it("an armed end-of-track timer stops instead", () => {
    load([a, a])
    usePlayerStore.getState().setSleepTimer({ mode: "end-of-track" })
    usePlayerStore.getState().next()
    expect([at(), starts()]).toEqual([0, 0])
  })
})
