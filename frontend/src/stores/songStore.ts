import { errorMessage } from "@/lib/errorMessage"
import { create } from "zustand"
import { api } from "@/lib/api"
import type { Song, ApiResponse, Tag } from "@/types"
import { useTagStore } from "@/stores/tagStore"
import { useFilterStore } from "@/stores/filterStore"
import { usePlayerStore } from "@/stores/playerStore"
import { toast } from "@/lib/toast"

type View =
  | { kind: "all-songs" }
  | { kind: "recently-added" }
  | { kind: "history" }
  | { kind: "filter" }
  | { kind: "playlist"; playlistId: number }
  | { kind: "smart-playlist"; playlistId: number }
  | { kind: "albums" }
  | { kind: "folders" }
  | { kind: "settings" }
  | { kind: "about" }

type SortField = "title" | "artist" | "album" | "duration" | "created_at" | "file_format"

const PAGE_SIZE = 100

interface SongState {
  songs: Song[]
  loading: boolean
  error: string | null
  view: View
  sortField: SortField
  sortOrder: "asc" | "desc"
  totalCount: number
  hasMore: boolean
  offset: number
  // Search term of the last fetchSongs call — fetchMore must page within it
  lastSearch: string | undefined
  // Source filter of the last fetchSongs call — fetchMore must page within it
  lastSourceFilter: string | undefined
  // Incremented when user clicks the already-active sidebar item (scroll-to-top signal)
  scrollToTop: number
  // Per-view scroll positions saved before leaving a view
  scrollPositions: Record<string, number>
  // Client-side source filter for All Songs view
  // null = "All Sources", "offline" = local_scan + manual, "addon:<id>" = specific addon
  sourceFilter: string | null

  fetchSongs: (search?: string) => Promise<void>
  /** Loads the list again after a change, within the search it shows. */
  refetchSongs: () => Promise<void>
  /** Reloads what is shown, in place, while songs are being added. */
  takeInNewSongs: () => Promise<void>
  fetchMore: () => Promise<void>
  sortSongs: (field: SortField, order: "asc" | "desc") => Promise<void>
  createSong: (data: {
    title: string
    artist: string
    album?: string
    duration?: number
    file_path?: string
  }) => Promise<void>
  updateSong: (id: number, data: {
    title?: string
    artist?: string
    album?: string
    duration?: number
  }) => Promise<void>
  /** `quiet`: one of several; the caller reads the lists again and says what happened. */
  deleteSong: (id: number, options?: { quiet?: boolean }) => Promise<void>
  assignTags: (songId: number, tagNames: string[], options?: { skipRefetch?: boolean }) => Promise<void>
  removeTag: (songId: number, tagId: number) => Promise<void>
  removeTagByName: (songId: number, tagName: string) => Promise<void>
  setView: (view: View) => void
  setSourceFilter: (filter: string | null) => void
}

let fetchId = 0

export const useSongStore = create<SongState>((set, get) => ({
  songs: [],
  loading: false,
  error: null,
  view: { kind: "filter" },
  sortField: "title",
  sortOrder: "asc",
  totalCount: 0,
  hasMore: false,
  offset: 0,
  lastSearch: undefined,
  lastSourceFilter: undefined,
  scrollToTop: 0,
  scrollPositions: {},
  sourceFilter: null,

  fetchSongs: async (search) => {
    const myId = ++fetchId
    const { sourceFilter } = get()
    set({ loading: true, error: null, offset: 0, lastSearch: search, lastSourceFilter: sourceFilter ?? undefined })
    try {
      const { sortField, sortOrder } = get()
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: "0",
      })
      if (search) params.set("search", search)
      if (sourceFilter) params.set("source", sourceFilter)
      params.set("sort", sortField)
      params.set("order", sortOrder)
      const res = await api.get<ApiResponse<Song[]>>(`/songs?${params.toString()}`)
      if (myId !== fetchId) return // stale response, discard
      set({
        songs: res.data,
        loading: false,
        totalCount: res.meta?.total ?? res.data.length,
        hasMore: PAGE_SIZE < (res.meta?.total ?? res.data.length),
        offset: 0,
      })
    } catch (e: unknown) {
      if (myId !== fetchId) return
      set({ error: errorMessage(e), loading: false })
    }
  },

  refetchSongs: () => get().fetchSongs(get().lastSearch),

  takeInNewSongs: async () => {
    const { songs, sortField, sortOrder, loading, lastSearch, lastSourceFilter } = get()
    // a load under way will bring them
    if (loading) return
    const myId = ++fetchId
    const params = new URLSearchParams({
      limit: String(Math.max(PAGE_SIZE, songs.length)),
      offset: "0",
      sort: sortField,
      order: sortOrder,
    })
    if (lastSearch) params.set("search", lastSearch)
    if (lastSourceFilter) params.set("source", lastSourceFilter)
    try {
      const res = await api.get<ApiResponse<Song[]>>(`/songs?${params.toString()}`)
      if (myId !== fetchId) return
      const total = res.meta?.total ?? res.data.length
      set({ songs: res.data, totalCount: total, hasMore: res.data.length < total, offset: 0 })
    } catch {
      // the list stays as it is; the next round asks again
    }
  },

  fetchMore: async () => {
    const { sortField, sortOrder, songs, totalCount, loading, lastSearch, lastSourceFilter } = get()
    if (loading || songs.length >= totalCount) return
    const myId = ++fetchId
    const newOffset = songs.length
    set({ offset: newOffset, loading: true })
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(newOffset),
      })
      if (lastSearch) params.set("search", lastSearch)
      if (lastSourceFilter) params.set("source", lastSourceFilter)
      params.set("sort", sortField)
      params.set("order", sortOrder)
      const res = await api.get<ApiResponse<Song[]>>(`/songs?${params.toString()}`)
      if (myId !== fetchId) return
      set((state) => ({
        songs: [...state.songs, ...res.data],
        loading: false,
        totalCount: res.meta?.total ?? state.songs.length + res.data.length,
        hasMore: (newOffset + PAGE_SIZE) < (res.meta?.total ?? state.songs.length + res.data.length),
      }))
    } catch (e: unknown) {
      if (myId !== fetchId) return
      set({ error: errorMessage(e), loading: false })
    }
  },

  sortSongs: async (field, order) => {
    set({ sortField: field, sortOrder: order, offset: 0, songs: [], totalCount: 0, hasMore: false })
    await get().refetchSongs()
  },

  createSong: async (data) => {
    try {
      await api.post("/songs", data)
      // Reset and refetch — new song could be anywhere
      set({ offset: 0, songs: [], totalCount: 0, hasMore: false })
      await get().refetchSongs()
      toast.success("Song added")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to add song")
      throw e  // re-throw so the dialog can show the error
    }
  },

  updateSong: async (id, data) => {
    try {
      await api.put(`/songs/${id}`, data)
      // Reset and refetch — updated song could move in sort order
      set({ offset: 0, songs: [], totalCount: 0, hasMore: false })
      await get().refetchSongs()
      toast.success("Song updated")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to update song")
      throw e
    }
  },

  deleteSong: async (id, { quiet = false } = {}) => {
    try {
      await api.delete(`/songs/${id}`)
      const playerState = usePlayerStore.getState()
      if (playerState.currentSong?.id === id) {
        const queueIdx = playerState.queue.findIndex(s => s.id === id)
        if (queueIdx !== -1) {
          playerState.removeFromQueue(queueIdx)
        } else {
          playerState.stop()
        }
      }
      if (quiet) return
      // Reset and refetch — total count changed
      set({ offset: 0, songs: [], totalCount: 0, hasMore: false })
      await get().refetchSongs()
      toast.success("Song deleted")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      if (!quiet) toast.error(errorMessage(e) ?? "Failed to delete song")
      throw e
    }
  },

  assignTags: async (songId, tagNames, options?: { skipRefetch?: boolean }) => {
    try {
      await api.post(`/songs/${songId}/tags`, { tag_names: tagNames })
      if (!options?.skipRefetch) {
        // Reset and refetch — tags affect sort/filter visibility
        set({ offset: 0, songs: [], totalCount: 0, hasMore: false })
        await get().refetchSongs()
        const filterState = useFilterStore.getState()
        if (filterState.query.trim()) await filterState.executeFilter()
      }
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to update tags")
      throw e
    }
  },

  removeTag: async (songId, tagId) => {
    try {
      await api.delete(`/songs/${songId}/tags/${tagId}`)
      set({ offset: 0, songs: [], totalCount: 0, hasMore: false })
      await get().refetchSongs()
      const filterState = useFilterStore.getState()
      if (filterState.query.trim()) await filterState.executeFilter()
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to remove tag")
      throw e
    }
  },

  removeTagByName: async (songId, tagName) => {
    const state = get()
    const song = state.songs.find((s) => s.id === songId)
    if (!song) {
      throw new Error("Song not found")
    }
    const tag = song.tags.find((t) => t === tagName)
    if (!tag) {
      throw new Error("Tag not found on song")
    }
    const tagStore = useTagStore.getState()
    await tagStore.fetchTags()
    const tagStoreTags: Tag[] = tagStore.tags
    const matchingTag = tagStoreTags.find((t) => t.name === tagName)
    if (!matchingTag) {
      throw new Error("Tag not found")
    }
    try {
      await api.delete(`/songs/${songId}/tags/${matchingTag.id}`)
      set({ offset: 0, songs: [], totalCount: 0, hasMore: false })
      await get().refetchSongs()
      const filterState = useFilterStore.getState()
      if (filterState.query.trim()) await filterState.executeFilter()
      toast.success("Tag removed")
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to remove tag")
      throw e
    }
  },

  setView: (view) => {
    const current = get().view
    // Same-view re-click: signal scroll-to-top instead of re-setting view
    const isSame = view.kind === current.kind &&
      (view.kind !== "playlist" || current.kind !== "playlist" || view.playlistId === current.playlistId) &&
      (view.kind !== "smart-playlist" || current.kind !== "smart-playlist" || view.playlistId === current.playlistId)
    if (isSame) {
      set((s) => ({ scrollToTop: s.scrollToTop + 1 }))
      return
    }
    set({ view })
    // Recently Added is the whole list, newest first: the search box is on All Songs only
    if (view.kind === "recently-added") {
      const { sortField, sortOrder, lastSearch } = get()
      if (sortField !== "created_at" || sortOrder !== "desc" || lastSearch) {
        set({ sortField: "created_at", sortOrder: "desc", offset: 0, songs: [], totalCount: 0, hasMore: false })
        get().fetchSongs()
      }
    }
  },

  setSourceFilter: (filter) => {
    set({ sourceFilter: filter, offset: 0, songs: [], totalCount: 0, hasMore: false })
    get().refetchSongs()
  },
}))
