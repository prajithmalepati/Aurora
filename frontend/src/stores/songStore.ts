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

type SortField = "title" | "artist" | "album" | "duration" | "created_at" | "file_format"

const PAGE_SIZE = 100

interface SongState {
  songs: Song[]
  loading: boolean
  error: string | null
  view: View
  sortField: SortField
  sortOrder: "asc" | "desc"
  /** The order asked for and not yet here: the rows and their arrow stay as they are until it is. */
  asked: { field: SortField; order: "asc" | "desc" } | null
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

  /** `inPlace`: the same list again after a change, as long as it was. */
  fetchSongs: (search?: string, inPlace?: boolean) => Promise<void>
  /** Loads the list again after a change, within the search it shows. */
  refetchSongs: () => Promise<void>
  /** Reloads what is shown, in place, while songs are being added. */
  takeInNewSongs: (atLeast?: number) => Promise<void>
  fetchMore: () => Promise<void>
  sortSongs: (field: SortField, order: "asc" | "desc") => Promise<void>
  createSong: (data: {
    title: string
    artist: string
    album?: string
    duration?: number
    file_path?: string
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

/** how All Songs was sorted and filtered when Recently Added was opened */
let allSongs: Pick<SongState, "sortField" | "sortOrder" | "sourceFilter"> | null = null

/** a reading for new songs that a load stood in the way of: how long a list it wanted */
let again: number | null = null
/** the reading for new songs that is on its way */
let taking: { id: number; atLeast: number } | null = null

/** Read for the new songs now, if a load stood in the way. */
function askAgain(): void {
  if (again === null) return
  const atLeast = again
  again = null
  void useSongStore.getState().takeInNewSongs(atLeast)
}

export const useSongStore = create<SongState>((set, get) => ({
  songs: [],
  loading: false,
  error: null,
  view: { kind: "filter" },
  sortField: "title",
  sortOrder: "asc",
  asked: null,
  totalCount: 0,
  hasMore: false,
  offset: 0,
  lastSearch: undefined,
  lastSourceFilter: undefined,
  scrollToTop: 0,
  scrollPositions: {},
  sourceFilter: null,

  fetchSongs: async (search, inPlace = false) => {
    const myId = ++fetchId
    const { sourceFilter, songs: shown, asked } = get()
    set({ loading: true, error: null, offset: 0, lastSearch: search, lastSourceFilter: sourceFilter ?? undefined })
    const sortField = asked?.field ?? get().sortField
    const sortOrder = asked?.order ?? get().sortOrder
    try {
      const params = new URLSearchParams({
        limit: String(inPlace ? Math.max(PAGE_SIZE, shown.length) : PAGE_SIZE),
        offset: "0",
      })
      if (search) params.set("search", search)
      if (sourceFilter) params.set("source", sourceFilter)
      params.set("sort", sortField)
      params.set("order", sortOrder)
      const res = await api.get<ApiResponse<Song[]>>(`/songs?${params.toString()}`)
      if (myId !== fetchId) return // stale response, discard
      const total = res.meta?.total ?? res.data.length
      set({
        songs: res.data,
        loading: false,
        totalCount: total,
        hasMore: res.data.length < total,
        offset: 0,
        sortField,
        sortOrder,
        asked: null,
      })
    } catch (e: unknown) {
      if (myId !== fetchId) return
      // a new order or the same list again: what is shown is still true, and stays
      if ((asked || inPlace) && shown.length > 0) {
        set({ loading: false, asked: null })
        toast.error(errorMessage(e))
        return
      }
      set({ error: errorMessage(e), loading: false, asked: null })
    } finally {
      if (myId === fetchId) askAgain()
    }
  },

  refetchSongs: () => get().fetchSongs(get().lastSearch, true),

  takeInNewSongs: async (atLeast = 0) => {
    const { songs, sortField, sortOrder, loading, lastSearch, lastSourceFilter } = get()
    // a load under way may have been read before they were added
    if (loading) {
      again = Math.max(again ?? 0, atLeast)
      return
    }
    const myId = ++fetchId
    taking = { id: myId, atLeast }
    const params = new URLSearchParams({
      limit: String(Math.max(PAGE_SIZE, songs.length, atLeast)),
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
      set({ songs: res.data, totalCount: total, hasMore: res.data.length < total, offset: 0, error: null })
    } catch {
      // the list stays as it is; the next round asks again
    } finally {
      if (taking?.id === myId) taking = null
    }
  },

  fetchMore: async () => {
    const { sortField, sortOrder, songs, totalCount, loading, lastSearch, lastSourceFilter } = get()
    if (loading || songs.length >= totalCount) return
    // its answer will be thrown away: it is asked for after this page
    if (taking?.id === fetchId) again = Math.max(again ?? 0, taking.atLeast)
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
      set((state) => {
        // songs added ahead of this page push some that are here into it
        const here = new Set(state.songs.map((s) => s.id))
        const total = res.meta?.total ?? state.songs.length + res.data.length
        return {
          songs: [...state.songs, ...res.data.filter((s) => !here.has(s.id))],
          loading: false,
          totalCount: total,
          hasMore: newOffset + PAGE_SIZE < total,
        }
      })
    } catch (e: unknown) {
      if (myId !== fetchId) return
      // the list is still true: only this page is missing
      set({ loading: false })
      toast.error(errorMessage(e))
    } finally {
      if (myId === fetchId) askAgain()
    }
  },

  sortSongs: async (field, order) => {
    set({ asked: { field, order } })
    await get().fetchSongs(get().lastSearch)
  },

  createSong: async (data) => {
    try {
      await api.post("/songs", data)
      // the new song could be anywhere
      await get().refetchSongs()
      toast.success("Song added")
    } catch (e: unknown) {
      toast.error(errorMessage(e) ?? "Failed to add song")
      throw e  // re-throw so the dialog can show the error
    }
  },

  deleteSong: async (id, { quiet = false } = {}) => {
    try {
      await api.delete(`/songs/${id}`)
      const playerState = usePlayerStore.getState()
      if (playerState.currentSong?.id === id) {
        const queueIdx = playerState.queue.findIndex(s => s.id === id)
        if (queueIdx !== -1) {
          playerState.removeFromQueue(queueIdx, { quiet: true })
        } else {
          playerState.stop()
        }
      }
      if (quiet) return
      await get().refetchSongs()
      toast.success("Song deleted")
    } catch (e: unknown) {
      if (!quiet) toast.error(errorMessage(e) ?? "Failed to delete song")
      throw e
    }
  },

  assignTags: async (songId, tagNames, options?: { skipRefetch?: boolean }) => {
    try {
      await api.post(`/songs/${songId}/tags`, { tag_names: tagNames })
      if (!options?.skipRefetch) {
        // tags affect sort/filter visibility
        await get().refetchSongs()
        const filterState = useFilterStore.getState()
        if (filterState.query.trim()) await filterState.executeFilter()
      }
    } catch (e: unknown) {
      toast.error(errorMessage(e) ?? "Failed to update tags")
      throw e
    }
  },

  removeTag: async (songId, tagId) => {
    try {
      await api.delete(`/songs/${songId}/tags/${tagId}`)
      await get().refetchSongs()
      const filterState = useFilterStore.getState()
      if (filterState.query.trim()) await filterState.executeFilter()
    } catch (e: unknown) {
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
    const readAnew = (how: Partial<SongState>) => {
      set({ ...how, asked: null, offset: 0, songs: [], totalCount: 0, hasMore: false })
      get().fetchSongs()
    }
    // Recently Added is the whole list, newest first: the search box and the sources are on All Songs only
    if (view.kind === "recently-added") {
      const { sortField, sortOrder, asked, sourceFilter, lastSearch } = get()
      allSongs ??= { sortField: asked?.field ?? sortField, sortOrder: asked?.order ?? sortOrder, sourceFilter }
      if (sortField !== "created_at" || sortOrder !== "desc" || asked || sourceFilter || lastSearch) {
        readAnew({ sortField: "created_at", sortOrder: "desc", sourceFilter: null })
      }
    } else if (view.kind === "all-songs" && allSongs) {
      const left = allSongs
      allSongs = null
      const now = get()
      if (left.sortField !== now.sortField || left.sortOrder !== now.sortOrder || left.sourceFilter !== now.sourceFilter) {
        readAnew(left)
      }
    }
  },

  setSourceFilter: (filter) => {
    set({ sourceFilter: filter })
    get().fetchSongs(get().lastSearch)
  },
}))
