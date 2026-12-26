import { errorMessage } from "@/lib/errorMessage"
import { create } from "zustand"
import { api } from "@/lib/api"
import type { Playlist, PlaylistDetail, PlaylistSong, ApiResponse } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { toast } from "@/lib/toast"
import { putBack } from "@/lib/putBack"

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
  /** With Undo, which puts them back where they were. */
  removeSongsFromPlaylist: (playlistId: number, songIds: number[]) => Promise<void>
  reorderSongs: (playlistId: number, songIds: number[]) => Promise<void>
  updateSongTiming: (playlistId: number, songId: number, startMs: number, endMs: number) => void
  clearActivePlaylist: () => void
}

/** The songs `ids` of a playlist back into it: at their places of `was`, with their trim. */
async function putSongsBack(playlistId: number, was: PlaylistSong[], ids: number[]): Promise<void> {
  const songs = `/playlists/${playlistId}/songs`
  let untrimmed: unknown
  try {
    for (const id of ids) {
      await api.post(songs, { song_id: id })
      const { start_time_ms = 0, end_time_ms = 0 } = was.find((s) => s.id === id) ?? {}
      if (!start_time_ms && !end_time_ms) continue
      // the song comes back all the same, and those after it too
      await api.patch(`${songs}/${id}/timing`, { start_time_ms, end_time_ms }).catch((e: unknown) => (untrimmed = e))
    }
    const now = (await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${playlistId}`)).data.songs
    // from the last to the first, so that what followed a song is there before it
    const order = was.reduceRight(
      (list, song, at) => (ids.includes(song.id) ? putBack(list, was, at) : list),
      now.filter((s) => !ids.includes(s.id)),
    )
    await usePlaylistStore.getState().reorderSongs(playlistId, order.map((s) => s.id))
    if (untrimmed) toast.error("A trim could not be put back")
  } catch (e: unknown) {
    toast.error(errorMessage(e) ?? "Failed to put the song back")
  }
  await usePlaylistStore.getState().fetchPlaylists()
}

/** the newest reading of a playlist, and which playlist it is for */
let detailId = 0
let wanted: number | null = null

/** The playlist is shown, and no other one is on its way: only then is it read again after a change. */
const stillOpen = (id: number) => usePlaylistStore.getState().activePlaylist?.id === id && (wanted === null || wanted === id)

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
    const mine = ++detailId
    wanted = id
    // placeholders are for another playlist, not for the one that is here
    set({ detailLoading: get().activePlaylist?.id !== id, error: null })
    try {
      const res = await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${id}`)
      if (mine !== detailId) return
      set({ activePlaylist: res.data, detailLoading: false })
    } catch (e: unknown) {
      if (mine !== detailId) return
      // the one seen before would stand in this one's place
      const other = get().activePlaylist?.id !== id && { activePlaylist: null }
      set({ error: errorMessage(e), detailLoading: false, ...other })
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
      if (stillOpen(id)) {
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
      if (stillOpen(playlistId)) {
        await get().fetchPlaylistDetail(playlistId)
      }
      toast.success("Song added to playlist")
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to add song to playlist")
      throw e
    }
  },

  removeSongsFromPlaylist: async (playlistId, songIds) => {
    const shown = () => (get().activePlaylist?.id === playlistId ? get().activePlaylist!.songs : [])
    const was = shown()
    const gone: number[] = []
    try {
      for (const songId of songIds) {
        await api.delete(`/playlists/${playlistId}/songs/${songId}`)
        gone.push(songId)
      }
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to remove song from playlist")
      throw e
    } finally {
      // what did go is shown, and can be brought back
      if (gone.length) {
        await get().fetchPlaylists()
        if (stillOpen(playlistId)) await get().fetchPlaylistDetail(playlistId)
        const said = gone.length === 1 ? "Song removed from playlist" : `${gone.length} songs removed from playlist`
        toast.undo(said, () => putSongsBack(playlistId, was, gone))
      }
    }
  },

  reorderSongs: async (playlistId, songIds) => {
    try {
      await api.put(`/playlists/${playlistId}/songs/reorder`, { song_ids: songIds })
      if (stillOpen(playlistId)) {
        await get().fetchPlaylistDetail(playlistId)
      }
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      throw e
    }
  },

  // Local-only update after the timing PATCH succeeds — avoids a full detail
  // refetch, which remounts the song list and throws away scroll position.
  updateSongTiming: (playlistId, songId, startMs, endMs) => {
    usePlayerStore.getState().setCut(playlistId, songId, startMs, endMs)
    const ap = get().activePlaylist
    if (ap?.id !== playlistId) return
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