import { create } from "zustand"
import { api } from "@/lib/api"
import type { Addon, AddonSearchTrack, AddonSearchResponse, ApiResponse } from "@/types"
import { toast } from "@/lib/toast"

// ── Online search result, keyed per addon ───────────────────────────────

export interface AddonSearchState {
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
  addonsLoading: boolean

  // Online search: results keyed by addon_id
  searchResults: Record<string, AddonSearchState>
  searchQuery: string

  // ── Actions ─────────────────────────────────────────────────────────

  // CRUD
  fetchAddons: () => Promise<void>
  /** resolves to a question when the user has to say yes first */
  addAddon: (baseUrl: string, options?: { atHome?: boolean; key?: AddonKey }) => Promise<HomeQuestion | null>
  /** `null` removes it; resolves to what went wrong */
  setKey: (addonId: string, key: AddonKey | null) => Promise<string | null>
  toggleAddon: (addonId: string, enabled: boolean) => Promise<void>
  removeAddon: (addonId: string) => Promise<void>

  // Online search
  searchAll: (query: string) => Promise<void>
  clearSearch: () => void

  // Save track to library
  saveTrack: (addonId: string, track: AddonSearchTrack) => Promise<void>
}

export const useAddonStore = create<AddonState>((set, get) => ({
  addons: [],
  addonsLoading: false,
  searchResults: {},
  searchQuery: "",

  // ── Fetch installed addons ──────────────────────────────────────────

  fetchAddons: async () => {
    set({ addonsLoading: true })
    try {
      const res = await api.get<ApiResponse<Addon[]>>("/addons")
      set({ addons: res.data, addonsLoading: false })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to load addons"
      set({ addonsLoading: false })
      toast.error(msg)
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

  // ── Toggle addon enabled ────────────────────────────────────────────

  toggleAddon: async (addonId: string, enabled: boolean) => {
    try {
      await api.patch(`/addons/${addonId}`, { enabled })
      set((s) => ({
        addons: s.addons.map((a) =>
          a.id === addonId ? { ...a, enabled } : a
        ),
      }))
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

  // ── Search all enabled addons ───────────────────────────────────────

  searchAll: async (query: string) => {
    const { addons } = get()
    const enabled = addons.filter((a) => a.enabled)
    if (enabled.length === 0 || query.trim().length < 2) {
      set({ searchResults: {}, searchQuery: "" })
      return
    }

    set({ searchQuery: query })

    // Initialize loading state for each addon
    const initial: Record<string, AddonSearchState> = {}
    for (const addon of enabled) {
      initial[addon.id] = { tracks: [], loading: true, error: null, stale: false }
    }
    set({ searchResults: initial })

    // Fan out searches in parallel
    await Promise.allSettled(
      enabled.map(async (addon) => {
        try {
          const res = await api.get<AddonSearchResponse>(
            `/addons/${addon.id}/search?q=${encodeURIComponent(query)}&limit=20`
          )
          // Check if query is still current (user may have typed more)
          if (get().searchQuery !== query) return
          set((s) => ({
            searchResults: {
              ...s.searchResults,
              [addon.id]: {
                tracks: res.data.tracks,
                loading: false,
                error: null,
                stale: false,
              },
            },
          }))
        } catch (e: unknown) {
          if (get().searchQuery !== query) return
          const msg = e instanceof Error ? e.message : "Search failed"
          const isStale = (e as { status?: number })?.status === 503
          set((s) => ({
            searchResults: {
              ...s.searchResults,
              [addon.id]: {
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

  clearSearch: () => {
    set({ searchResults: {}, searchQuery: "" })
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
        return
      }
      const msg = e instanceof Error ? e.message : "Failed to save track"
      toast.error(msg)
    }
  },
}))
