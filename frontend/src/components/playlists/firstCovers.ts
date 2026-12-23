/* The covers of a playlist's first songs, for its picture in the side bar. The server has no short answer for that: a
   playlist comes whole. So each is read once, one after the other, and only when it can be seen. */
import { api } from "@/lib/api"
import { coverId, type CoverSong } from "@/night/covers"
import type { ApiResponse, Song } from "@/types"

/** how many covers a picture shows */
export const SHOWN = 3

/** The first songs with covers of their own that differ. */
export function firstCovers(songs: CoverSong[]): CoverSong[] {
  const out = new Map<string, CoverSong>()
  for (const song of songs) {
    if (!song.album_art_path && !song.artwork_url) continue
    const id = coverId(song)
    if (!out.has(id)) out.set(id, song)
    if (out.size === SHOWN) break
  }
  return [...out.values()]
}

const known = new Map<string, { state: string; covers: Promise<CoverSong[]> }>()
let turn: Promise<unknown> = Promise.resolve()

/** Read again when the library or the rule of a smart playlist is another one. */
export function coversOf(kind: "playlists" | "smart-playlists", id: number, rule = "", version = 0): Promise<CoverSong[]> {
  const key = `${kind} ${id}`
  const state = `${version} ${rule}`
  const last = known.get(key)
  if (last?.state === state) return last.covers
  const covers = turn.then(async () => {
    const songs =
      kind === "playlists"
        ? (await api.get<ApiResponse<{ songs: Song[] }>>(`/playlists/${id}`)).data.songs
        : (await api.get<ApiResponse<Song[]>>(`/smart-playlists/${id}/songs`)).data
    return firstCovers(songs)
  })
  turn = covers.catch(() => known.delete(key))
  known.set(key, { state, covers })
  return covers
}
