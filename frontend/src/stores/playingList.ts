/* Where the playing song is listed, as the stores have it now. */
import { listOf, type ListPlace } from "@/lib/playPlace"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"

export function listOfPlaying(): ListPlace | null {
  const { currentSong, queueFrom, queuePlaylistId } = usePlayerStore.getState()
  if (!currentSong) return null
  return listOf(currentSong, queueFrom, queuePlaylistId, {
    playlist: (id) => usePlaylistStore.getState().playlists.some((p) => p.id === id),
    smart: (id) => useSmartPlaylistStore.getState().smartPlaylists.some((p) => p.id === id),
  })
}
