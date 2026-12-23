import { errorMessage } from "@/lib/errorMessage"
import { create } from "zustand"
import { api } from "@/lib/api"
import type { Playlist, PlaylistDetail, ApiResponse } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { toast } from "@/lib/toast"

interface PlaylistState {
  playlists: Playlist[]
  activePlaylist: PlaylistDetail | null
  loading: boolean
  detailLoading: boolean
  error: string | null

  fetchPlaylists: () => Promise<void>
  fetchPlaylistDetail: (id: number) => Promise<void>
  createPlaylist: (data: {
    name: string
    color?: string
    emoji?: string
  }) => Promise<number>
  updatePlaylist: (id: number, data: {
    name?: string
    color?: string
    emoji?: string
    crossfade_enabled?: number | null
    crossfade_duration_s?: number | null
    crossfade_curve?: Playlist["crossfade_curve"]
  }) => Promise<void>
  deletePlaylist: (id: number) => Promise<void>
  addSongToPlaylist: (playlistId: number, songId: number) => Promise<void>
  removeSongFromPlaylist: (playlistId: number, songId: number) => Promise<void>
  reorderSongs: (playlistId: number, songIds: number[]) => Promise<void>
  updateSongTiming: (songId: number, startMs: number, endMs: number) => void
  clearActivePlaylist: () => void
}

export const usePlaylistStore = create<PlaylistState>((set, get) => ({
  playlists: [],
  activePlaylist: null,
  loading: false,
  detailLoading: false,
  error: null,

  fetchPlaylists: async () => {
    // placeholders only while there is nothing to show
    set((s) => ({ loading: s.playlists.length === 0, error: null }))
    try {
      const res = await api.get<ApiResponse<Playlist[]>>("/playlists")
      set({ playlists: res.data, loading: false })
    } catch (e: unknown) {
      set({ error: errorMessage(e), loading: false })
    }
  },

  fetchPlaylistDetail: async (id) => {
    set({ detailLoading: true, error: null })
    try {
      const res = await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${id}`)
      set({ activePlaylist: res.data, detailLoading: false })
    } catch (e: unknown) {
      set({ error: errorMessage(e), detailLoading: false })
    }
  },

  createPlaylist: async (data) => {
    try {
      const res = await api.post<{ data: { id: number; name: string }; message: string }>("/playlists", data)
      await get().fetchPlaylists()
      toast.success("Playlist created")
      return res.data.id
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : "Failed to create playlist"
      set({ error: msg })
      toast.error(msg)
      throw e
    }
  },

  updatePlaylist: async (id, data) => {
    try {
      await api.put(`/playlists/${id}`, data)
      await get().fetchPlaylists()
      // If this is the active playlist, refetch its detail too
      if (get().activePlaylist?.id === id) {
        await get().fetchPlaylistDetail(id)
      }
      toast.success("Playlist updated")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to update playlist")
      throw e
    }
  },

  deletePlaylist: async (id) => {
    try {
      await api.delete(`/playlists/${id}`)
      // Clear active if we deleted the one being viewed
      if (get().activePlaylist?.id === id) {
        set({ activePlaylist: null })
      }
      const playerState = usePlayerStore.getState()
      if (playerState.queuePlaylistId === id) {
        usePlayerStore.setState({ queuePlaylistId: null })
      }
      await get().fetchPlaylists()
      toast.success("Playlist deleted")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to delete playlist")
      throw e
    }
  },

  addSongToPlaylist: async (playlistId, songId) => {
    try {
      await api.post(`/playlists/${playlistId}/songs`, { song_id: songId })
      await get().fetchPlaylists()  // update song_count
      if (get().activePlaylist?.id === playlistId) {
        await get().fetchPlaylistDetail(playlistId)
      }
      toast.success("Song added to playlist")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to add song to playlist")
      throw e
    }
  },

  removeSongFromPlaylist: async (playlistId, songId) => {
    try {
      await api.delete(`/playlists/${playlistId}/songs/${songId}`)
      await get().fetchPlaylists()
      if (get().activePlaylist?.id === playlistId) {
        await get().fetchPlaylistDetail(playlistId)
      }
      toast.success("Song removed from playlist")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to remove song from playlist")
      throw e
    }
  },

  reorderSongs: async (playlistId, songIds) => {
    try {
      await api.put(`/playlists/${playlistId}/songs/reorder`, { song_ids: songIds })
      if (get().activePlaylist?.id === playlistId) {
        await get().fetchPlaylistDetail(playlistId)
      }
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      throw e
    }
  },

  // Local-only update after the timing PATCH succeeds — avoids a full detail
  // refetch, which remounts the song list and throws away scroll position.
  updateSongTiming: (songId, startMs, endMs) => {
    const ap = get().activePlaylist
    if (!ap) return
    set({
      activePlaylist: {
        ...ap,
        songs: ap.songs.map((s) =>
          s.id === songId ? { ...s, start_time_ms: startMs, end_time_ms: endMs } : s
        ),
      },
    })
  },

  clearActivePlaylist: () => set({ activePlaylist: null }),
}))