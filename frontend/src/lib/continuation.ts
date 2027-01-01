/* What follows the last song of a queue with "Keep playing", on a computer and on a phone. */
import { api } from "@/lib/api"
import { goesWith } from "@/lib/goesWith"
import { isGuest } from "@/lib/guestSongs"
import { queueIds } from "@/lib/queueIds"
import { firstSongs } from "@/mix/play"
import { isPlayable, shuffleArray } from "@/stores/playerStore"
import type { Song } from "@/types"

const SONGS = 10
/** What played last says what goes on. */
const LISTENED_TO = 20
/** Taken out of so many that fit, so that the same songs do not follow every time. */
const FITTING = 30

async function fitting(queue: Song[]): Promise<Song[]> {
  const ids = queue.filter((song) => !isGuest(song)).slice(-LISTENED_TO).map((song) => song.id)
  if (!ids.length) return []
  const found = (await goesWith(ids, { not: [...queueIds(queue)], limit: FITTING })).map((one) => one.song).filter(isPlayable)
  return shuffleArray(found).slice(0, SONGS)
}

/** Up to ten songs of the library that are not in the queue: those that go with what played last, then any; none when
    there are no others. */
export async function fetchContinuationSongs(queue: Song[]): Promise<Song[]> {
  const songs = await fitting(queue).catch(() => [])
  return songs.length === SONGS ? songs : [...songs, ...(await any([...queue, ...songs]))].slice(0, SONGS)
}

async function any(queue: Song[]): Promise<Song[]> {
  try {
    const queued = queueIds(queue)
    const { data } = await api.get<{ data: number[] }>("/songs?ids_only=true")
    const found = await firstSongs(shuffleArray(data.filter((id) => !queued.has(id))), 0)
    return found?.songs.slice(0, SONGS) ?? []
  } catch {
    return []
  }
}
