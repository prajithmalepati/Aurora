/* What follows the last song of a queue with "Keep playing", on a computer and on a phone. */
import { api } from "@/lib/api"
import { queueIds } from "@/lib/queueIds"
import { firstSongs } from "@/mix/play"
import { shuffleArray } from "@/stores/playerStore"
import type { Song } from "@/types"

/** Up to ten songs from anywhere in the library that are not in the queue; none when there are no others. */
export async function fetchContinuationSongs(queue: Song[]): Promise<Song[]> {
  try {
    const queued = queueIds(queue)
    const { data } = await api.get<{ data: number[] }>("/songs?ids_only=true")
    const found = await firstSongs(shuffleArray(data.filter((id) => !queued.has(id))), 0)
    return found?.songs.slice(0, 10) ?? []
  } catch {
    return []
  }
}
