import { errorMessage } from "@/lib/errorMessage"
import { create } from "zustand"
import { api } from "@/lib/api"
import type { Song, ApiResponse } from "@/types"
import { useFilterStore } from "@/stores/filterStore"
import { usePlayerStore } from "@/stores/playerStore"
import { toast } from "@/lib/toast"

export type View =
  | { kind: "all-songs" }
  | { kind: "recently-added" }
  | { kind: "history" }
  | { kind: "filter" }
  | { kind: "playlist"; playlistId: number }
  | { kind: "smart-playlist"; playlistId: number }
  | { kind: "albums" }
  | { kind: "youtube"; /** the song that is to play as one found there, and the page it was on */ chooseFor?: { song: Song; from: View } }
  | { kind: "folders" }
  | { kind: "settings" }

/** "match" is the best first, and there only in a search */
type SortField = "title" | "artist" | "album" | "duration" | "created_at" | "file_format" | "match"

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
  /** Nothing is written as it was searched for; the songs are close to it. */
  near: boolean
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
  setView: (view: View) => void
  /** From Settings, to the page it was opened on. */
  leaveSettings: () => void
  setSourceFilter: (filter: string | null) => void
}

let fetchId = 0

/** how All Songs was sorted and filtered when Recently Added was opened */
let allSongs: Pick<SongState, "sortField" | "sortOrder" | "sourceFilter"> | null = null

/** how All Songs was sorted before something was searched for */
let unsearched: NonNullable<SongState["asked"]> = { field: "title", order: "asc" }

/** the page Settings was opened on */
let beforeSettings: View = { kind: "all-songs" }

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
  near: false,
  lastSourceFilter: undefined,
  scrollToTop: 0,
  scrollPositions: {},
  sourceFilter: null,

  fetchSongs: async (search, inPlace = false) => {
    const myId = ++fetchId
    const { sourceFilter, songs: shown, lastSearch } = get()
    const sorted = get().asked ?? { field: get().sortField, order: get().sortOrder }
    // a search begins with the best first, and leaves the list sorted as it was
    if (search && !lastSearch) {
      unsearched = sorted
      set({ asked: { field: "match", order: "asc" } })
    } else if (!search && sorted.field === "match") {
      set({ asked: unsearched })
    }
    const { asked } = get()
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
        near: res.meta?.near === true,
      })
    } catch (e: unknown) {
      if (myId !== fetchId) return
      // a new order or the same list again: what is shown is still true, and stays
      if ((asked || inPlace) && search === lastSearch && shown.length > 0) {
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
      set({ songs: res.data, totalCount: total, hasMore: res.data.length < total, offset: 0, error: null, near: res.meta?.near === true })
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
      usePlayerStore.getState().forget((song) => song.id === id)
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
    if (view.kind === "settings") beforeSettings = current
    set({ view })
    const readAnew = (how: Partial<SongState>) => {
      set({ ...how, asked: null, offset: 0, songs: [], totalCount: 0, hasMore: false })
      void get().fetchSongs()
    }
    // Recently Added is the whole list, newest first: the search box and the sources are on All Songs only
    if (view.kind === "recently-added") {
      const { sortField, sortOrder, asked, sourceFilter, lastSearch } = get()
      const sorted = asked ?? { field: sortField, order: sortOrder }
      const { field, order } = sorted.field === "match" ? unsearched : sorted
      allSongs ??= { sortField: field, sortOrder: order, sourceFilter }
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

  leaveSettings: () => get().setView(beforeSettings),

  setSourceFilter: (filter) => {
    set({ sourceFilter: filter })
    void get().fetchSongs(get().lastSearch)
  },
}))
