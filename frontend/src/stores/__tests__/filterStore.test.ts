import { describe, it, expect, beforeEach, vi } from "vitest"
// Node environment: playerStore reads localStorage at import time.
vi.hoisted(() => {
  const mem: Record<string, string> = {}
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem[k] ?? null,
    setItem: (k: string, v: string) => { mem[k] = v },
    removeItem: (k: string) => { delete mem[k] },
    clear: () => { for (const k in mem) delete mem[k] },
  })
})

import { useFilterStore } from "@/stores/filterStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useTagStore } from "@/stores/tagStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { api } from "@/lib/api"
import type { FilterResult, ApiResponse } from "@/types"

// ─── mocks ──────────────────────────────────────────────────────────────────

vi.mock("@/lib/api", () => ({
  api: {
    post: vi.fn(),
  },
}))

vi.mock("@/lib/toast", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

// ─── helpers ────────────────────────────────────────────────────────────────

function filterResult(overrides: Partial<FilterResult> = {}): FilterResult {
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

function resetStore() {
  useFilterStore.setState({
    query: "",
    results: [],
    resultsVersion: 0,
    loading: false,
    error: null,
    isQuickTagView: false,
    quickTagEditorOpen: false,
  })
}

// ─── tests ──────────────────────────────────────────────────────────────────

describe("filterStore", () => {
  beforeEach(() => {
    resetStore()
    // Reset playerStore so jam/shuffleAndJam tests don't leak state
    usePlayerStore.setState({
      currentSong: null,
      queue: [],
      queueIndex: 0,
      queueHistory: [],
      isPlaying: false,
      isShuffled: false,
      originalQueue: [],
    })
    vi.mocked(api.post).mockReset()
  })

  // ── initial state ────────────────────────────────────────────────────────

  describe("initial state", () => {
    it("has empty query", () => {
      expect(useFilterStore.getState().query).toBe("")
    })

    it("has empty results", () => {
      expect(useFilterStore.getState().results).toEqual([])
    })

    it("has resultsVersion 0", () => {
      expect(useFilterStore.getState().resultsVersion).toBe(0)
    })

    it("is not loading", () => {
      expect(useFilterStore.getState().loading).toBe(false)
    })

    it("has no error", () => {
      expect(useFilterStore.getState().error).toBeNull()
    })

    it("is not quick-tag view", () => {
      expect(useFilterStore.getState().isQuickTagView).toBe(false)
    })

    it("has quick-tag editor closed", () => {
      expect(useFilterStore.getState().quickTagEditorOpen).toBe(false)
    })
  })

  // ── setQuery ─────────────────────────────────────────────────────────────

  describe("setQuery", () => {
    it("sets the query string", () => {
      useFilterStore.getState().setQuery("rock AND roll")
      expect(useFilterStore.getState().query).toBe("rock AND roll")
    })

    it("overwrites previous query", () => {
      useFilterStore.getState().setQuery("old")
      useFilterStore.getState().setQuery("new")
      expect(useFilterStore.getState().query).toBe("new")
    })
  })

  // ── appendToQuery ────────────────────────────────────────────────────────

  describe("appendToQuery", () => {
    it("appends text with space separator when query is non-empty", () => {
      useFilterStore.getState().setQuery("rock")
      useFilterStore.getState().appendToQuery("AND")
      expect(useFilterStore.getState().query).toBe("rock AND")
    })

    it("sets text directly when query is empty", () => {
      useFilterStore.getState().appendToQuery("rock")
      expect(useFilterStore.getState().query).toBe("rock")
    })

    it("handles whitespace-only query as empty", () => {
      useFilterStore.getState().setQuery("   ")
      useFilterStore.getState().appendToQuery("rock")
      expect(useFilterStore.getState().query).toBe("rock")
    })
  })

  // ── appendTerm ───────────────────────────────────────────────────────────

  describe("appendTerm", () => {
    it("sets term directly when query is empty", () => {
      useFilterStore.getState().appendTerm("rock")
      expect(useFilterStore.getState().query).toBe("rock")
    })

    it("auto-inserts AND when last token is a regular term", () => {
      useFilterStore.getState().setQuery("rock")
      useFilterStore.getState().appendTerm("roll")
      expect(useFilterStore.getState().query).toBe("rock AND roll")
    })

    it("does not insert AND when last token is AND", () => {
      useFilterStore.getState().setQuery("rock AND")
      useFilterStore.getState().appendTerm("roll")
      expect(useFilterStore.getState().query).toBe("rock AND roll")
    })

    it("does not insert AND when last token is OR", () => {
      useFilterStore.getState().setQuery("rock OR")
      useFilterStore.getState().appendTerm("roll")
      expect(useFilterStore.getState().query).toBe("rock OR roll")
    })

    it("does not insert AND when last token is NOT", () => {
      useFilterStore.getState().setQuery("rock NOT")
      useFilterStore.getState().appendTerm("pop")
      expect(useFilterStore.getState().query).toBe("rock NOT pop")
    })

    it("does not insert AND when last token is (", () => {
      useFilterStore.getState().setQuery("rock AND (")
      useFilterStore.getState().appendTerm("pop")
      expect(useFilterStore.getState().query).toBe("rock AND ( pop")
    })
  })

  // ── setIsQuickTagView / setQuickTagEditorOpen ────────────────────────────

  describe("setIsQuickTagView", () => {
    it("sets isQuickTagView and resets quickTagEditorOpen", () => {
      useFilterStore.setState({ quickTagEditorOpen: true })
      useFilterStore.getState().setIsQuickTagView(true)
      const state = useFilterStore.getState()
      expect(state.isQuickTagView).toBe(true)
      expect(state.quickTagEditorOpen).toBe(false)
    })
  })

  describe("setQuickTagEditorOpen", () => {
    it("sets quickTagEditorOpen", () => {
      useFilterStore.getState().setQuickTagEditorOpen(true)
      expect(useFilterStore.getState().quickTagEditorOpen).toBe(true)
    })
  })

  // ── executeFilter ────────────────────────────────────────────────────────

  describe("executeFilter", () => {
    it("does nothing when query is empty", async () => {
      await useFilterStore.getState().executeFilter()
      expect(api.post).not.toHaveBeenCalled()
    })

    it("does nothing when query is whitespace-only", async () => {
      useFilterStore.setState({ query: "   " })
      await useFilterStore.getState().executeFilter()
      expect(api.post).not.toHaveBeenCalled()
    })

    it("sets loading true during request", async () => {
      let resolvePost!: (v: ApiResponse<FilterResult[]>) => void
      vi.mocked(api.post).mockReturnValue(new Promise((r) => (resolvePost = r)))

      useFilterStore.setState({ query: "rock" })
      const promise = useFilterStore.getState().executeFilter()
      expect(useFilterStore.getState().loading).toBe(true)

      resolvePost({ data: [], message: "ok" })
      await promise
      expect(useFilterStore.getState().loading).toBe(false)
    })

    it("calls api.post with /filter and the trimmed query", async () => {
      const results = [filterResult()]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "  rock AND roll  " })
      await useFilterStore.getState().executeFilter()

      expect(api.post).toHaveBeenCalledWith("/filter", { query: "rock AND roll" })
    })

    it("sets results and increments resultsVersion on success", async () => {
      const results = [filterResult({ id: 1 }), filterResult({ id: 2 })]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock", resultsVersion: 5 })
      await useFilterStore.getState().executeFilter()

      const state = useFilterStore.getState()
      expect(state.results).toEqual(results)
      expect(state.resultsVersion).toBe(6)
      expect(state.error).toBeNull()
      expect(state.loading).toBe(false)
    })

    it("sets friendly error on failure", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("Invalid query syntax: bad"))

      useFilterStore.setState({ query: "bad query" })
      await useFilterStore.getState().executeFilter()

      const state = useFilterStore.getState()
      expect(state.error).toBe(
        "Use AND, OR, NOT operators between terms. Example: rock AND roll"
      )
      expect(state.results).toEqual([])
      expect(state.loading).toBe(false)
    })

    it("increments resultsVersion on error", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("some error"))

      useFilterStore.setState({ query: "test", resultsVersion: 3 })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().resultsVersion).toBe(4)
    })

    it("uses raw error when no friendly match", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("Server is down"))

      useFilterStore.setState({ query: "rock AND roll" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe("Server is down")
    })

    it("handles non-Error exceptions", async () => {
      vi.mocked(api.post).mockRejectedValue("string error")

      useFilterStore.setState({ query: "rock AND roll" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe("Unknown error")
    })
  })

  // ── shuffleFilter ────────────────────────────────────────────────────────

  describe("shuffleFilter", () => {
    it("does nothing when query is empty", async () => {
      await useFilterStore.getState().shuffleFilter()
      expect(api.post).not.toHaveBeenCalled()
    })

    it("returns results in shuffled order", async () => {
      const results = [
        filterResult({ id: 1 }),
        filterResult({ id: 2 }),
        filterResult({ id: 3 }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().shuffleFilter()

      const state = useFilterStore.getState()
      // Same songs, possibly different order
      expect(state.results.map((s) => s.id).sort()).toEqual([1, 2, 3])
      expect(state.resultsVersion).toBe(1)
    })

    it("sets error on failure", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("bad query"))

      useFilterStore.setState({ query: "bad query" })
      await useFilterStore.getState().shuffleFilter()

      expect(useFilterStore.getState().error).toBeTruthy()
      expect(useFilterStore.getState().results).toEqual([])
    })
  })

  // ── jamFilter ────────────────────────────────────────────────────────────

  describe("jamFilter", () => {
    it("does nothing when query is empty", async () => {
      await useFilterStore.getState().jamFilter()
      expect(api.post).not.toHaveBeenCalled()
    })

    it("calls playSong with playable results", async () => {
      const results = [
        filterResult({ id: 1, file_path: "/music/a.mp3" }),
        filterResult({ id: 2, file_path: "/music/b.mp3" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().jamFilter()

      const playerState = usePlayerStore.getState()
      expect(playerState.currentSong).not.toBeNull()
      expect(playerState.queue).toHaveLength(2)
      expect(playerState.queue[0].id).toBe(1)
    })

    it("filters out unplayable songs before playing", async () => {
      const results = [
        filterResult({ id: 1, file_path: "/music/a.mp3" }),
        filterResult({ id: 2, file_path: null, source: "local" }),
        filterResult({ id: 3, file_path: "/music/c.mp3" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().jamFilter()

      const playerState = usePlayerStore.getState()
      expect(playerState.queue).toHaveLength(2)
      expect(playerState.queue.map((s) => s.id)).toEqual([1, 3])
    })

    it("shows error toast when no playable songs", async () => {
      const { toast } = await import("@/lib/toast")
      const results = [
        filterResult({ id: 1, file_path: null, source: "local" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().jamFilter()

      expect(toast.error).toHaveBeenCalledWith("No playable songs in this mix")
    })

    it("shows success toast with song count", async () => {
      const { toast } = await import("@/lib/toast")
      const results = [
        filterResult({ id: 1, file_path: "/music/a.mp3" }),
        filterResult({ id: 2, file_path: "/music/b.mp3" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().jamFilter()

      expect(toast.success).toHaveBeenCalledWith("Jamming 2 songs")
    })

    it("uses singular 'song' for single result", async () => {
      const { toast } = await import("@/lib/toast")
      const results = [filterResult({ id: 1, file_path: "/music/a.mp3" })]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().jamFilter()

      expect(toast.success).toHaveBeenCalledWith("Jamming 1 song")
    })

    it("sets error on API failure", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("bad query"))

      useFilterStore.setState({ query: "bad query" })
      await useFilterStore.getState().jamFilter()

      expect(useFilterStore.getState().error).toBeTruthy()
      expect(useFilterStore.getState().results).toEqual([])
    })
  })

  // ── shuffleAndJamFilter ──────────────────────────────────────────────────

  describe("shuffleAndJamFilter", () => {
    it("does nothing when query is empty", async () => {
      await useFilterStore.getState().shuffleAndJamFilter()
      expect(api.post).not.toHaveBeenCalled()
    })

    it("shuffles results and calls playSong", async () => {
      const results = [
        filterResult({ id: 1, file_path: "/music/a.mp3" }),
        filterResult({ id: 2, file_path: "/music/b.mp3" }),
        filterResult({ id: 3, file_path: "/music/c.mp3" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().shuffleAndJamFilter()

      const playerState = usePlayerStore.getState()
      expect(playerState.currentSong).not.toBeNull()
      // Same songs, possibly different order
      expect(playerState.queue.map((s) => s.id).sort()).toEqual([1, 2, 3])
    })

    it("filters out unplayable songs before shuffling", async () => {
      const results = [
        filterResult({ id: 1, file_path: "/music/a.mp3" }),
        filterResult({ id: 2, file_path: null, source: "local" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().shuffleAndJamFilter()

      const playerState = usePlayerStore.getState()
      expect(playerState.queue).toHaveLength(1)
      expect(playerState.queue[0].id).toBe(1)
    })

    it("shows success toast with 'Shuffled' prefix", async () => {
      const { toast } = await import("@/lib/toast")
      const results = [
        filterResult({ id: 1, file_path: "/music/a.mp3" }),
        filterResult({ id: 2, file_path: "/music/b.mp3" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().shuffleAndJamFilter()

      expect(toast.success).toHaveBeenCalledWith("Shuffled 2 songs")
    })

    it("shows error toast when no playable songs", async () => {
      const { toast } = await import("@/lib/toast")
      const results = [
        filterResult({ id: 1, file_path: null, source: "local" }),
      ]
      vi.mocked(api.post).mockResolvedValue({ data: results, message: "ok" })

      useFilterStore.setState({ query: "rock" })
      await useFilterStore.getState().shuffleAndJamFilter()

      expect(toast.error).toHaveBeenCalledWith("No playable songs in this mix")
    })

    it("sets error on API failure", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("bad query"))

      useFilterStore.setState({ query: "bad query" })
      await useFilterStore.getState().shuffleAndJamFilter()

      expect(useFilterStore.getState().error).toBeTruthy()
      expect(useFilterStore.getState().results).toEqual([])
    })
  })

  // ── chips: toggleAtom / field terms ──────────────────────────────────────

  describe("toggleAtom", () => {
    beforeEach(() => {
      useTagStore.setState({ tags: [{ id: 1, name: "rock" }, { id: 2, name: "gym" }] as never })
      usePlaylistStore.setState({ playlists: [] as never })
    })

    it("cycles neutral -> included -> excluded -> neutral", () => {
      const { toggleAtom } = useFilterStore.getState()
      toggleAtom("rock")
      expect(useFilterStore.getState().query).toBe("rock")
      useFilterStore.getState().toggleAtom("rock")
      expect(useFilterStore.getState().query).toBe("NOT rock")
      useFilterStore.getState().toggleAtom("rock")
      expect(useFilterStore.getState().query).toBe("")
    })

    it("shift-click excludes directly", () => {
      useFilterStore.getState().toggleAtom("gym", true)
      expect(useFilterStore.getState().query).toBe("NOT gym")
    })

    it("leaves the query unchanged for an unrepresentable atom", () => {
      useFilterStore.setState({ query: "rock" })
      useFilterStore.getState().toggleAtom(`a'b"c`)
      expect(useFilterStore.getState().query).toBe("rock")
    })
  })

  describe("field terms", () => {
    beforeEach(() => {
      useTagStore.setState({ tags: [{ id: 1, name: "rock" }] as never })
      usePlaylistStore.setState({ playlists: [] as never })
    })

    it("addFieldTerm adds once and keeps tag chips", () => {
      useFilterStore.setState({ query: "rock" })
      useFilterStore.getState().addFieldTerm("played:>5")
      expect(useFilterStore.getState().query).toBe("rock AND played:>5")
      useFilterStore.getState().addFieldTerm("played:>5")
      expect(useFilterStore.getState().query).toBe("rock AND played:>5")
    })

    it("cycleFieldTerm goes include -> exclude -> removed", () => {
      useFilterStore.setState({ query: "played:>5" })
      useFilterStore.getState().cycleFieldTerm("played:>5")
      expect(useFilterStore.getState().query).toBe("NOT played:>5")
      useFilterStore.getState().cycleFieldTerm("NOT played:>5")
      expect(useFilterStore.getState().query).toBe("")
    })

    it("removeFieldTerm removes the term", () => {
      useFilterStore.setState({ query: "rock AND played:>5" })
      useFilterStore.getState().removeFieldTerm("played:>5")
      expect(useFilterStore.getState().query).toBe("rock")
    })

    it("cycle/remove are no-ops in custom (OR) mode", () => {
      useFilterStore.setState({ query: "rock OR played:>5" })
      useFilterStore.getState().cycleFieldTerm("played:>5")
      useFilterStore.getState().removeFieldTerm("played:>5")
      expect(useFilterStore.getState().query).toBe("rock OR played:>5")
    })
  })

  // ── clearResults ─────────────────────────────────────────────────────────

  describe("clearResults", () => {
    it("resets query, results, error, and resultsVersion", () => {
      useFilterStore.setState({
        query: "rock",
        results: [filterResult()],
        error: "some error",
        resultsVersion: 5,
      })

      useFilterStore.getState().clearResults()

      const state = useFilterStore.getState()
      expect(state.query).toBe("")
      expect(state.results).toEqual([])
      expect(state.error).toBeNull()
      expect(state.resultsVersion).toBe(0)
    })
  })

  // ── friendlyFilterError ──────────────────────────────────────────────────

  describe("friendlyFilterError", () => {
    // These test the error messages produced by executeFilter
    // which internally calls friendlyFilterError

    it("suggests operators for bare terms", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("Invalid query syntax"))

      useFilterStore.setState({ query: "rock roll" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe(
        "Use AND, OR, NOT operators between terms. Example: rock AND roll"
      )
    })

    it("suggests AND/OR for & and |", async () => {
      vi.mocked(api.post).mockRejectedValue(new Error("Invalid query syntax"))

      // "rock&" has & but doesn't match bare-terms check (needs whitespace between terms)
      useFilterStore.setState({ query: "rock&" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe(
        "Use AND / OR instead of & / |. Example: rock AND roll"
      )
    })

    it("reports unmatched parentheses", async () => {
      vi.mocked(api.post).mockRejectedValue(
        new Error("Invalid query syntax: unbalanced parentheses")
      )

      useFilterStore.setState({ query: "(rock AND roll" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe(
        "Unmatched parentheses — check that every ( has a matching )"
      )
    })

    it("reports incomplete expression", async () => {
      vi.mocked(api.post).mockRejectedValue(
        new Error("Invalid query syntax: unexpected token")
      )

      useFilterStore.setState({ query: "rock AND" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe(
        "Incomplete expression — each AND, OR, NOT needs a term on both sides"
      )
    })

    it("cleans up raw error prefix", async () => {
      vi.mocked(api.post).mockRejectedValue(
        new Error("Invalid query syntax: something weird")
      )

      useFilterStore.setState({ query: "rock AND roll" })
      await useFilterStore.getState().executeFilter()

      expect(useFilterStore.getState().error).toBe(
        "Invalid syntax: something weird"
      )
    })
  })
})
