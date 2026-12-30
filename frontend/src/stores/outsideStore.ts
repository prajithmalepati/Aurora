/* What YouTube was found to have for the gray rows of playlists since the window was opened, by the id of the song that
   plays for the row: its cover, or null where YouTube has nothing that surely is the song. */
import { create } from "zustand"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

interface Outside {
  known: ReadonlyMap<number, { cover: string | null } | null>
}

export const useOutside = create<Outside>(() => ({ known: new Map() }))

/** `all`: the ids of the songs that play for the rows, each with what was found. */
export function learn(all: [number, { cover: string | null } | null][]): void {
  useOutside.setState((s) => ({ known: new Map([...s.known, ...all]) }))
  const covers = new Map(all.flatMap(([id, found]) => (found?.cover ? [[id, found.cover] as const] : [])))
  if (!covers.size) return
  const shown = (other: Song) => (covers.has(other.id) && other.artwork_url !== covers.get(other.id) ? { ...other, artwork_url: covers.get(other.id) } : other)
  usePlayerStore.setState((s) => ({
    currentSong: s.currentSong && shown(s.currentSong),
    queue: s.queue.map(shown),
    originalQueue: s.originalQueue.map(shown),
  }))
}
