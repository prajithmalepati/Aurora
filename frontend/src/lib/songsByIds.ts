import { api } from "@/lib/api"
import type { Song } from "@/types"

const BATCH = 5000

/** The songs with these ids as the server has them now, in this order. */
export async function byIds(ids: number[]): Promise<Song[]> {
  const found = new Map<number, Song>()
  for (let i = 0; i < ids.length; i += BATCH) {
    const res = await api.post<{ data: Song[] }>("/songs/by-ids", { ids: ids.slice(i, i + BATCH) })
    for (const song of res.data) found.set(song.id, song)
  }
  return ids.flatMap((id) => found.get(id) ?? [])
}
