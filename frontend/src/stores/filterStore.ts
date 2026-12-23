import { create } from "zustand"
import { api } from "@/lib/api"
import type { FilterResult, ApiResponse, Song } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { useTagStore } from "@/stores/tagStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { toast } from "@/lib/toast"
import {
  toggleAtom as _toggleAtom,
  addFieldTerm as _addFieldTerm,
  cycleFieldTerm as _cycleFieldTerm,
  removeFieldTerm as _removeFieldTerm,
} from "@/lib/chipState"

interface FilterState {
  query: string
  results: FilterResult[]
  resultsVersion: number
  loading: boolean
  error: string | null
  // True when Mix was opened by clicking a sidebar tag (shows compact header).
  // False when opened via the Mix nav item (shows full QueryBuilder).
  isQuickTagView: boolean
  // True when the user has clicked "Edit query" in quick-tag compact view.
  quickTagEditorOpen: boolean
  // True while the Mix screen shows the typed query instead of the covers.
  typing: boolean

  setTyping: (v: boolean) => void
  setQuery: (query: string) => void
  appendToQuery: (text: string) => void
  appendTerm: (term: string) => void
  toggleAtom: (name: string, shiftHeld?: boolean) => void
  /** Field chips: add a built term, cycle include -> exclude -> remove, or remove outright. */
  addFieldTerm: (term: string) => void
  cycleFieldTerm: (term: string) => void
  removeFieldTerm: (term: string) => void
  executeFilter: () => Promise<void>
  shuffleFilter: () => Promise<void>
  /** `sort` puts the songs in the order the page shows them in. */
  jamFilter: (sort?: (songs: FilterResult[]) => FilterResult[]) => Promise<void>
  shuffleAndJamFilter: () => Promise<void>
  clearResults: () => void
  setIsQuickTagView: (v: boolean) => void
  setQuickTagEditorOpen: (v: boolean) => void
}

function shuffleArray<T>(arr: T[]): T[] {
  const shuffled = [...arr]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return shuffled
}

function filterResultToSong(r: FilterResult): Song {
  return {
    ...r,
    playlists: r.playlists,
  }
}

function friendlyFilterError(query: string, raw: string): string {
  // Bare terms with no operators — likely missing AND/OR
  if (!/\b(AND|OR|NOT)\b/i.test(query) && /\S+\s+\S+/.test(query)) {
    return 'Use AND, OR, NOT operators between terms. Example: rock AND roll'
  }
  // Common typo: using & or | instead of AND/OR
  if (/[&|]/.test(query) && !/\b(AND|OR)\b/i.test(query)) {
    return 'Use AND / OR instead of & / |. Example: rock AND roll'
  }
  // Unmatched parentheses
  if (/unbalanced|parenthes/i.test(raw)) {
    return 'Unmatched parentheses — check that every ( has a matching )'
  }
  // Empty / trailing operator
  if (/unexpected|expected/i.test(raw)) {
    return 'Incomplete expression — each AND, OR, NOT needs a term on both sides'
  }
  // Fall back to a cleaned-up version of the raw error
  return raw.replace(/^Invalid query syntax:\s*/i, 'Invalid syntax: ')
}

function getKnownAtoms(): string[] {
  const tags = useTagStore.getState().tags.map((t) => t.name)
  const playlists = usePlaylistStore.getState().playlists.map((p) => p.name)
  return [...tags, ...playlists]
}

export const useFilterStore = create<FilterState>((set, get) => ({
  query: "",
  results: [],
  resultsVersion: 0,
  loading: false,
  error: null,
  isQuickTagView: false,
  quickTagEditorOpen: false,
  typing: false,

  setTyping: (v) => set({ typing: v }),
  setQuery: (query) => set({ query }),
  setIsQuickTagView: (v) => set({ isQuickTagView: v, quickTagEditorOpen: false }),
  setQuickTagEditorOpen: (v) => set({ quickTagEditorOpen: v }),

  appendToQuery: (text) => {
    const current = get().query.trim()
    const separator = current.length > 0 ? " " : ""
    set({ query: current + separator + text })
  },

  appendTerm: (term) => {
    const current = get().query.trim()
    if (!current) {
      set({ query: term })
      return
    }
    const lastToken = current.split(/\s+/).pop()?.toUpperCase() ?? ""
    const isLastOperatorOrOpen = ["AND", "OR", "NOT", "("].includes(lastToken)
    if (isLastOperatorOrOpen) {
      set({ query: current + " " + term })
    } else {
      set({ query: current + " AND " + term })
    }
  },

  toggleAtom: (name, shiftHeld) => {
    const knownAtoms = getKnownAtoms()
    const newQuery = _toggleAtom(get().query, name, knownAtoms, shiftHeld)
    if (newQuery === null) return // unrepresentable atom — no-op
    set({ query: newQuery })
  },

  addFieldTerm: (term) => set({ query: _addFieldTerm(get().query, term, getKnownAtoms()) }),

  cycleFieldTerm: (term) => {
    const next = _cycleFieldTerm(get().query, term, getKnownAtoms())
    if (next !== null) set({ query: next })
  },

  removeFieldTerm: (term) => {
    const next = _removeFieldTerm(get().query, term, getKnownAtoms())
    if (next !== null) set({ query: next })
  },

  executeFilter: async () => {
    const query = get().query.trim()
    if (!query) return

    set({ loading: true, error: null })
    try {
      const res = await api.post<ApiResponse<FilterResult[]>>("/filter", { query })
      set({ results: res.data, loading: false, resultsVersion: get().resultsVersion + 1 })
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Unknown error"
      set({ error: friendlyFilterError(query, message), loading: false, results: [], resultsVersion: get().resultsVersion + 1 })
    }
  },

  shuffleFilter: async () => {
    const query = get().query.trim()
    if (!query) return

    set({ loading: true, error: null })
    try {
      const res = await api.post<ApiResponse<FilterResult[]>>("/filter", { query })
      const shuffled = shuffleArray(res.data)
      set({ results: shuffled, loading: false, resultsVersion: get().resultsVersion + 1 })
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Unknown error"
      set({ error: friendlyFilterError(query, message), loading: false, results: [], resultsVersion: get().resultsVersion + 1 })
    }
  },

  jamFilter: async (sort = (songs) => songs) => {
    const query = get().query.trim()
    if (!query) return

    set({ loading: true, error: null })
    try {
      const res = await api.post<ApiResponse<FilterResult[]>>("/filter", { query })
      set({ results: res.data, loading: false, resultsVersion: get().resultsVersion + 1 })
      const playable = sort(res.data).filter(isPlayable)
      if (playable.length === 0) {
        toast.error("No playable songs in this mix")
        return
      }
      const queue = playable.map(filterResultToSong)
      usePlayerStore.getState().playSong(queue[0], queue)
      toast.success(`Jamming ${queue.length} ${queue.length === 1 ? "song" : "songs"}`)
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Unknown error"
      set({ error: friendlyFilterError(query, message), loading: false, results: [] })
    }
  },

  shuffleAndJamFilter: async () => {
    const query = get().query.trim()
    if (!query) return

    set({ loading: true, error: null })
    try {
      const res = await api.post<ApiResponse<FilterResult[]>>("/filter", { query })
      const shuffled = shuffleArray(res.data)
      set({ results: shuffled, loading: false, resultsVersion: get().resultsVersion + 1 })
      const playable = shuffled.filter(isPlayable)
      if (playable.length === 0) {
        toast.error("No playable songs in this mix")
        return
      }
      const queue = playable.map(filterResultToSong)
      usePlayerStore.getState().playSong(queue[0], queue)
      toast.success(`Shuffled ${queue.length} ${queue.length === 1 ? "song" : "songs"}`)
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "Unknown error"
      set({ error: friendlyFilterError(query, message), loading: false, results: [] })
    }
  },

  clearResults: () => set({ query: "", results: [], error: null, resultsVersion: 0 }),
}))