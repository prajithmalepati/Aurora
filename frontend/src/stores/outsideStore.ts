/* What YouTube was found to have for the gray rows of playlists since the window was opened, by the id of the song that
   plays for the row: its cover, or null where YouTube has nothing that surely is the song. */
import { create } from "zustand"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

interface Outside {
  known: ReadonlyMap<number, { cover: string | null } | null>
}

export const useOutside = create<Outside>(() => ({ known: new Map() }))

export function learn(song: Song, found: { cover: string | null } | null): void {
  useOutside.setState((s) => ({ known: new Map(s.known).set(song.id, found) }))
  if (!found?.cover) return
  const { cover } = found
  const shown = (other: Song) => (other.id === song.id && other.artwork_url !== cover ? { ...other, artwork_url: cover } : other)
  usePlayerStore.setState((s) => ({
    currentSong: s.currentSong && shown(s.currentSong),
    queue: s.queue.map(shown),
    originalQueue: s.originalQueue.map(shown),
  }))
}
