/* Playing a mix. It can hold 20 000 songs, so it starts with a few and the rest join the queue behind its back. */
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { isPlayable, usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

/** enough to start with, and quick to come */
export const FIRST_BATCH = 200
/** the server's limit for POST /songs/by-ids */
export const BATCH = 5000

/** raised with every mix that is started, so that an older one stops loading */
let latest = 0

/** The playable songs among `ids`, in the order of `ids`. */
async function songsOf(ids: number[]): Promise<Song[]> {
  const response = await api.post<{ data: Song[] }>("/songs/by-ids", { ids })
  const byId = new Map(response.data.map((s) => [s.id, s]))
  return ids.flatMap((id) => byId.get(id) ?? []).filter(isPlayable)
}

/** The first playable songs at or after `from`, or failing that before it. */
async function firstSongs(ids: number[], from: number): Promise<{ songs: Song[]; start: number; end: number } | null> {
  for (const [first, last] of [[from, ids.length], [0, from]]) {
    for (let start = first; start < last; start += FIRST_BATCH) {
      const end = Math.min(last, start + FIRST_BATCH)
      const songs = await songsOf(ids.slice(start, end))
      if (songs.length) return { songs, start, end }
    }
  }
  return null
}

/** Play `ids` as the queue, beginning with the one at `from`. */
export async function playMix(ids: number[], from = 0): Promise<void> {
  const mine = ++latest
  const player = () => usePlayerStore.getState()
  let queue = player().queueSeq
  const stale = () => mine !== latest || player().queueSeq !== queue
  try {
    const first = await firstSongs(ids, from)
    if (stale()) return
    if (!first) {
      toast.error("No playable songs in this mix")
      return
    }
    player().playSong(first.songs[0], first.songs)
    queue = player().queueSeq
    for (let start = first.end; start < ids.length; start += BATCH) {
      const songs = await songsOf(ids.slice(start, start + BATCH))
      if (stale()) return
      player().extendQueue([], songs)
    }
    // what stands before, nearest first, so that the queue stays in order
    for (let end = first.start; end > 0; end -= BATCH) {
      const songs = await songsOf(ids.slice(Math.max(0, end - BATCH), end))
      if (stale()) return
      player().extendQueue(songs, [])
    }
  } catch (error) {
    if (!stale()) toast.error(error instanceof Error ? error.message : "Could not load the mix")
  }
}
