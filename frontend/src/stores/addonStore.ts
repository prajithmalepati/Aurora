import { create } from "zustand"
import { api } from "@/lib/api"
import type { Addon, AddonSearchTrack, AddonSearchResponse, ApiResponse } from "@/types"
import { toast } from "@/lib/toast"
import { refresh } from "@/stores/refresh"
import { useSongStore } from "@/stores/songStore"

// ── Online search result, keyed per addon ───────────────────────────────

interface AddonSearchState {
  tracks: AddonSearchTrack[]
  loading: boolean
  error: string | null
  stale: boolean
}

/** An add-on on the home network waits for the user's yes to its address. */
export interface HomeQuestion {
  address: string
  base_url: string
}

/** The header an add-on asks for. */
export interface AddonKey {
  name: string
  value: string
}

interface AddonState {
  // Installed addons
  addons: Addon[]
  /** The list has not been answered yet. */
  reading: boolean

  // Online search: results keyed by addon_id
  searchResults: Record<string, AddonSearchState>

  // ── Actions ─────────────────────────────────────────────────────────

  // CRUD
  fetchAddons: () => Promise<void>
  /** resolves to a question when the user has to say yes first */
  addAddon: (baseUrl: string, options?: { atHome?: boolean; key?: AddonKey }) => Promise<HomeQuestion | null>
  /** `null` removes it; resolves to what went wrong */
  setKey: (addonId: string, key: AddonKey | null) => Promise<string | null>
  /** The program a source needs, as a file; the first one also switches it on. Resolves to what went wrong. */
  giveFile: (source: Addon, file: Blob) => Promise<string | null>
  /** The system is at work on the program a source needs. */
  installing: boolean
  /** Has the system install that program. Resolves to what went wrong. */
  install: (source: Addon) => Promise<string | null>
  toggleAddon: (addonId: string, enabled: boolean) => Promise<void>
  removeAddon: (addonId: string) => Promise<void>

  // Online search
  /** Ask these add-ons and no others. */
  searchAll: (query: string, addonIds: string[]) => Promise<void>
  /** The words or the source have changed: answers still to come are dropped. */
  leaveSearch: () => void
  clearSearch: () => void

  // Save track to library; false when that failed
  saveTrack: (addonId: string, track: AddonSearchTrack) => Promise<boolean>
}

/** Raised with every search and whenever one is left: an answer to an older one is not shown. */
let run = 0

export const useAddonStore = create<AddonState>((set, get) => ({
  addons: [],
  reading: true,
  installing: false,
  searchResults: {},

  // ── Fetch installed addons ──────────────────────────────────────────

  fetchAddons: async () => {
    set({ reading: true })
    try {
      const res = await api.get<ApiResponse<Addon[]>>("/addons")
      set({ addons: res.data })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to load addons"
      toast.error(msg)
    } finally {
      set({ reading: false })
    }
  },

  // ── Add addon by URL ────────────────────────────────────────────────

  addAddon: async (baseUrl, { atHome = false, key } = {}) => {
    try {
      const res = await api.post<ApiResponse<Addon>>("/addons", { base_url: baseUrl, at_home: atHome, key })
      set((s) => ({ addons: [res.data, ...s.addons] }))
      toast.success(`Added: ${res.data.name ?? res.data.id}`)
      return null
    } catch (e: unknown) {
      const body = (e as { body?: { code?: string; data?: unknown } })?.body
      if (body?.code === "at_home") return body.data as HomeQuestion
      const msg = e instanceof Error ? e.message : "Failed to add addon"
      toast.error(msg)
      throw e
    }
  },

  setKey: async (addonId, key) => {
    const path = `/addons/${encodeURIComponent(addonId)}/key`
    try {
      await (key ? api.put(path, key) : api.delete(path))
      set((s) => ({ addons: s.addons.map((a) => (a.id === addonId ? { ...a, has_key: !!key } : a)) }))
      return null
    } catch (e: unknown) {
      return e instanceof Error ? e.message : "The key could not be saved"
    }
  },

  giveFile: async ({ id, file: before }, file) => {
    try {
      const { data } = await api.putFile<ApiResponse<{ version: string | null }>>(`/addons/${encodeURIComponent(id)}/file`, file)
      set((s) => ({ addons: s.addons.map((a) => (a.id === id ? { ...a, ready: true, file: data } : a)) }))
      if (!before?.version) await get().toggleAddon(id, true)
      return null
    } catch (e: unknown) {
      return e instanceof Error ? e.message : "The file could not be read"
    }
  },

  install: async ({ id }) => {
    set({ installing: true })
    try {
      const { data } = await api.post<ApiResponse<{ deno: boolean | null }>>(`/addons/${encodeURIComponent(id)}/install`, {})
      set((s) => ({ addons: s.addons.map((a) => (a.id === id ? { ...a, ready: true, deno: data.deno } : a)) }))
      return null
    } catch (e: unknown) {
      return e instanceof Error ? e.message : "It could not be installed"
    } finally {
      set({ installing: false })
    }
  },

  // ── Toggle addon enabled ────────────────────────────────────────────

  toggleAddon: async (addonId: string, enabled: boolean) => {
    try {
      await api.patch(`/addons/${addonId}`, { enabled })
      set((s) => ({
        addons: s.addons.map((a) =>
          a.id === addonId ? { ...a, enabled } : a
        ),
      }))
      // what playlists wait for becomes songs that play from there
      if (enabled && get().addons.some((a) => a.id === addonId && a.built_in)) void refresh()
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to toggle addon"
      toast.error(msg)
    }
  },

  // ── Remove addon ────────────────────────────────────────────────────

  removeAddon: async (addonId: string) => {
    try {
      const addon = get().addons.find((a) => a.id === addonId)
      await api.delete(`/addons/${addonId}`)
      set((s) => ({ addons: s.addons.filter((a) => a.id !== addonId) }))
      toast(`${addon?.name ?? addonId} removed. Songs you saved from it stay.`, {
        duration: 8000,
        // the server adds one switched on: put it back as it was
        action: addon && { label: "Undo", onClick: () => void get().addAddon(addon.base_url, { atHome: addon.at_home }).then(() => (addon.enabled ? undefined : get().toggleAddon(addonId, false)), () => {}) },
      })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to remove addon"
      toast.error(msg)
    }
  },

  // ── Search the addons of the chosen source ──────────────────────────

  searchAll: async (query, addonIds) => {
    const mine = ++run

    // Initialize loading state for each addon
    const initial: Record<string, AddonSearchState> = {}
    for (const id of addonIds) {
      initial[id] = { tracks: [], loading: true, error: null, stale: false }
    }
    set({ searchResults: initial })

    // Fan out searches in parallel
    await Promise.allSettled(
      addonIds.map(async (id) => {
        try {
          const res = await api.get<AddonSearchResponse>(
            `/addons/${id}/search?q=${encodeURIComponent(query)}&limit=20`
          )
          if (mine !== run) return
          set((s) => ({
            searchResults: {
              ...s.searchResults,
              [id]: {
                tracks: res.data.tracks,
                loading: false,
                error: null,
                stale: false,
              },
            },
          }))
        } catch (e: unknown) {
          if (mine !== run) return
          const msg = e instanceof Error ? e.message : "Search failed"
          const isStale = (e as { status?: number })?.status === 503
          set((s) => ({
            searchResults: {
              ...s.searchResults,
              [id]: {
                tracks: [],
                loading: false,
                error: msg,
                stale: isStale,
              },
            },
          }))
        }
      })
    )
  },

  // ── Clear search ────────────────────────────────────────────────────

  leaveSearch: () => {
    run++
  },

  clearSearch: () => {
    run++
    set({ searchResults: {} })
  },

  // ── Save track to library ───────────────────────────────────────────

  saveTrack: async (addonId: string, track: AddonSearchTrack) => {
    try {
      await api.post(`/addons/${addonId}/save`, {
        title: track.title,
        artist: track.artist,
        album: track.album ?? null,
        duration: track.duration ?? null,
        external_id: track.id,
        artwork_url: track.artworkURL ?? null,
        stream_url: track.streamURL ?? null,
      })
      toast.success(`"${track.title}" added to library`)
    } catch (e: unknown) {
      const status = (e as { status?: number })?.status
      if (status === 409) {
        toast.info(`"${track.title}" is already in your library`)
      } else {
        const msg = e instanceof Error ? e.message : "Failed to save track"
        toast.error(msg)
        return false
      }
    }
    void useSongStore.getState().takeInNewSongs()
    return true
  },
}))
