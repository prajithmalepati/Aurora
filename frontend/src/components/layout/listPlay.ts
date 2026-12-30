/* Playing a playlist or a smart playlist from its row in the side bar. */
import { run } from "@/components/menu/actions"
import type { Target } from "@/components/menu/types"
import { usePlayerStore } from "@/stores/playerStore"

/** Smart playlists are playlists to the server, so one id says which of either plays. */
const mine = (id: number) => {
  const { currentSong, queuePlaylistId } = usePlayerStore.getState()
  return currentSong !== null && queuePlaylistId === id
}

/** Play the list; the one that plays already goes on where it is. */
export function playList(id: number, target: () => Target) {
  if (!mine(id)) return run("play", target())
  const { isPlaying, togglePlay } = usePlayerStore.getState()
  if (!isPlaying) togglePlay()
}

/** The button: as above, and it pauses the list that plays. */
export function pressPlay(id: number, target: () => Target) {
  const { isPlaying, togglePlay } = usePlayerStore.getState()
  if (mine(id) && isPlaying) return togglePlay()
  playList(id, target)
}
