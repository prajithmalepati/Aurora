import { api } from "@/lib/api"
import { isPlayable } from "@/stores/playerStore"
import type { Song } from "@/types"

/** Fetch random songs from the library for queue-end continuation.
 *  Excludes songs already in the queue to avoid duplicates. */
export async function fetchContinuationSongs(excludeIds: number[]): Promise<Song[]> {
  try {
    // Fetch total count first to compute a random offset
    const countRes = await api.get<{ meta: { total: number } }>("/songs?limit=1")
    const total = countRes.meta?.total ?? 0
    if (total <= 20) return []
    const maxOffset = Math.max(0, total - 20)
    const offset = Math.floor(Math.random() * maxOffset)
    const res = await api.get<{ data: Song[] }>(`/songs?limit=20&offset=${offset}`)
    const songs = (res.data ?? []).filter(s => isPlayable(s) && !excludeIds.includes(s.id))
    return songs.slice(0, 10)
  } catch {
    return []
  }
}
