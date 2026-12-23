/* What stands above a list. */
import type { Song } from "@/types"

interface Loaded {
  current: Song | null
  queue: Song[]
  index: number
}

/** While something is loaded in the player, its queue with the current song in front; else the page's own songs, with
 *  the one last looked at in front. */
export function stands({ current, queue, index }: Loaded, page: Song[], looked: number | undefined) {
  if (!current) return { songs: page, at: Math.max(0, page.findIndex((s) => s.id === looked)), queued: false }
  if (queue[index]?.id === current.id) return { songs: queue, at: index, queued: true }
  return { songs: [current], at: 0, queued: false }
}
