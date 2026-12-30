import { errorMessage } from "@/lib/errorMessage"
import { create } from "zustand"
import { api } from "@/lib/api"
import type { Playlist, PlaylistDetail, ApiResponse, RemovedWaiting } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { toast } from "@/lib/toast"
import { putBack } from "@/lib/putBack"
import { foundTheirPlace, isWaiting, lineId, linesOf, orderOf, type Line } from "@/lib/waiting"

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
  /** Takes playlists away that were just brought in, by their stamps. Returns the names of those changed since, which stay. */
  takeBack: (lists: { id: number; stamp: string }[]) => Promise<string[]>
  addSongToPlaylist: (playlistId: number, songId: number) => Promise<void>
  /** With Undo, which puts them back where they were. */
  removeSongsFromPlaylist: (playlistId: number, songIds: number[]) => Promise<void>
  /** `waiting`: waiting rows with their places in the whole list; those left out stay where they are. */
  reorderSongs: (playlistId: number, songIds: number[], waiting?: [number, number][]) => Promise<void>
  /** Whether a waiting row means the song it was shown with. */
  answerWaiting: (playlistId: number, row: number, songId: number, same: boolean) => Promise<void>
  /** With Undo, which puts the row back where it was. */
  removeWaiting: (playlistId: number, row: number) => Promise<void>
  /** The song of YouTube the listener says a waiting row is. Whether it was kept. */
  chooseOutside: (playlistId: number, row: number, song: { addonId: string; id: string; cover: string | null }) => Promise<boolean>
  updateSongTiming: (playlistId: number, songId: number, startMs: number, endMs: number) => void
}

/** The songs `ids` of a playlist back into it: at their places of `was`, with their trim. */
async function putSongsBack(playlistId: number, was: Line[], ids: number[]): Promise<void> {
  const songs = `/playlists/${playlistId}/songs`
  let untrimmed: unknown
  try {
    await api.post(`${songs}/batch`, { song_ids: ids })
    for (const id of ids) {
      const { start_time_ms = 0, end_time_ms = 0 } = was.find((s) => !isWaiting(s) && s.id === id) as Partial<PlaylistDetail["songs"][number]> ?? {}
      if (!start_time_ms && !end_time_ms) continue
      // the song comes back all the same, and those after it too
      await api.patch(`${songs}/${id}/timing`, { start_time_ms, end_time_ms }).catch((e: unknown) => (untrimmed = e))
    }
    const lines = (list: Line[]) => list.map((line) => ({ id: lineId(line) }))
    const now = lines(linesOf((await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${playlistId}`)).data))
    const before = lines(was)
    // from the last to the first, so that what followed a song is there before it
    const order = before.reduceRight(
      (list, { id }, at) => (ids.includes(id) ? putBack(list, before, at) : list),
      now.filter(({ id }) => !ids.includes(id)),
    )
    const { songIds, waiting } = orderOf(order.map(({ id }) => id))
    await usePlaylistStore.getState().reorderSongs(playlistId, songIds, waiting)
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

/** The open playlist read again without placeholders, which would take the list off the screen. */
async function rereadOpen(): Promise<void> {
  const open = usePlaylistStore.getState().activePlaylist?.id
  if (open === undefined) return
  const res = await api.get<ApiResponse<PlaylistDetail>>(`/playlists/${open}`).catch(() => null)
  if (res) showIfOpen(res.data)
}

function showIfOpen(playlist: PlaylistDetail) {
  if (usePlaylistStore.getState().activePlaylist?.id === playlist.id) usePlaylistStore.setState({ activePlaylist: playlist })
}

/** A change to a waiting row, answered with the whole playlist. Null when it did not work, which is said. */
async function changeWaiting(change: () => Promise<ApiResponse<PlaylistDetail>>): Promise<ApiResponse<PlaylistDetail> | null> {
  let done: ApiResponse<PlaylistDetail> | null = null
  try {
    done = await change()
    showIfOpen(done.data)
  } catch (e: unknown) {
    toast.error(errorMessage(e) ?? "That did not work")
    await rereadOpen()
  }
  await usePlaylistStore.getState().fetchPlaylists()
  return done
}

/** Puts a removed waiting row back, once however often it is asked. */
function waitingBack(playlistId: number, row: RemovedWaiting): () => Promise<void> {
  let asked = false
  return async () => {
    if (asked) return
    asked = true
    await changeWaiting(() => api.post(`/playlists/${playlistId}/waiting`, row))
  }
}

/** Nothing shows or plays from these playlists any more. */
function forget(ids: number[]) {
  const has = (id: number | null | undefined) => id != null && ids.includes(id)
  if (has(usePlaylistStore.getState().activePlaylist?.id)) usePlaylistStore.setState({ activePlaylist: null })
  if (has(usePlayerStore.getState().queuePlaylistId)) usePlayerStore.setState({ queuePlaylistId: null })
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
      const placed = Number(res.meta?.placed ?? 0)
      if (placed) {
        toast(foundTheirPlace(placed))
        void rereadOpen()
      }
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

  takeBack: async (lists) => {
    const { removed, kept } = (await api.post<ApiResponse<{ removed: number[]; kept: string[] }>>("/playlists/import/undo", { lists })).data
    forget(removed)
    await get().fetchPlaylists()
    return kept
  },

  deletePlaylist: async (id) => {
    try {
      await api.delete(`/playlists/${id}`)
      forget([id])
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
    const shown = () => (get().activePlaylist?.id === playlistId ? linesOf(get().activePlaylist!) : [])
    const was = shown()
    let gone: number[]
    try {
      const body = { song_ids: songIds }
      gone = (await api.post<ApiResponse<{ removed: number[] }>>(`/playlists/${playlistId}/songs/remove`, body)).data.removed
    } catch (e: unknown) {
      set({ error: errorMessage(e) })
      toast.error(errorMessage(e) ?? "Failed to remove song from playlist")
      throw e
    }
    await get().fetchPlaylists()
    if (stillOpen(playlistId)) await get().fetchPlaylistDetail(playlistId)
    if (!gone.length) return
    const said = gone.length === 1 ? "Song removed from playlist" : `${gone.length} songs removed from playlist`
    toast.undo(said, () => putSongsBack(playlistId, was, gone))
  },

  answerWaiting: async (playlistId, row, songId, same) => {
    await changeWaiting(() => api.post(`/playlists/${playlistId}/waiting/${row}`, { song_id: songId, same }))
  },

  chooseOutside: async (playlistId, row, { addonId, id, cover }) =>
    (await changeWaiting(() => api.put(`/playlists/${playlistId}/waiting/${row}/outside`, { addon_id: addonId, id, cover }))) !== null,

  removeWaiting: async (playlistId, row) => {
    const done = await changeWaiting(() => api.delete(`/playlists/${playlistId}/waiting/${row}`))
    const removed = done?.meta?.removed as RemovedWaiting | undefined
    if (removed) toast.undo("Song removed from playlist", waitingBack(playlistId, removed))
  },

  reorderSongs: async (playlistId, songIds, waiting = []) => {
    try {
      await api.put(`/playlists/${playlistId}/songs/reorder`, { song_ids: songIds, ...(waiting.length ? { waiting } : {}) })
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
}))