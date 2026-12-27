/* The songs of a folder, which may be a whole library: the first at once, then all of them. */
import { ALL_SONGS } from "@/components/menu/targets"
import { api } from "@/lib/api"
import type { FolderSongsResponse, Song } from "@/types"

/** enough to look at while the rest is on its way */
export const FIRST = 200

export interface FolderList {
  /** which asking this answers */
  key: string
  songs: Song[]
  total: number
  /** whether `songs` are all of the folder, not only its first */
  whole: boolean
  error: string | null
  /** every song of the folder, or nothing when it cannot be had: what an action on the folder waits for */
  all: Promise<Song[] | null>
}

/** Asks for the songs in `path` and tells of them as they come. The returned function ends the telling. */
export function readFolder(
  key: string,
  path: string,
  recursive: boolean,
  tell: (list: FolderList) => void,
  { first = true } = {},
): () => void {
  let dropped = false
  let give: (songs: Song[] | null) => void = () => {}
  const all = new Promise<Song[] | null>((resolve) => (give = resolve))
  const say = (songs: Song[], total: number, error: string | null = null) => {
    if (!dropped) tell({ key, songs, total, whole: songs.length >= total, error, all })
  }
  const ask = (limit: string) => {
    const params = new URLSearchParams({ path, limit })
    if (recursive) params.set("recursive", "true")
    return api.get<FolderSongsResponse>(`/folders/songs?${params}`)
  }
  const read = async () => {
    let answer = await ask(first ? String(FIRST) : ALL_SONGS)
    if (first && answer.meta.total > answer.data.length) {
      // left before anything was shown: nothing can be waiting for the rest
      if (dropped) return give(null)
      say(answer.data, answer.meta.total)
      answer = await ask(ALL_SONGS)
    }
    give(answer.data)
    // past what one answer holds, what came is what there is to work with
    say(answer.data, answer.data.length)
  }
  read().catch((error: Error) => {
    give(null)
    say([], 0, error.message)
  })
  return () => void (dropped = true)
}
