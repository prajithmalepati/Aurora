/* The covers of a playlist's first songs, for its picture in the side bar. Each is read once, one after the other, and
   only when it can be seen. */
import { api } from "@/lib/api"
import { coverId, type CoverSong } from "@/night/covers"
import type { ApiResponse } from "@/types"

/** how many covers a picture shows */
export const SHOWN = 3

/** Only asked for who was heard lately or often does a rule change with every song. */
export const asksForPlays = (rule = "") => /played/i.test(rule)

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
export function coversOf(kind: "playlists" | "smart-playlists", id: number, rule = "", version = ""): Promise<CoverSong[]> {
  const key = `${kind} ${id}`
  const state = `${version} ${rule}`
  const last = known.get(key)
  if (last?.state === state) return last.covers
  const covers = turn.then(async () =>
    firstCovers((await api.get<ApiResponse<CoverSong[]>>(`/${kind}/${id}/covers`)).data),
  )
  turn = covers.catch(() => known.delete(key))
  known.set(key, { state, covers })
  return covers
}
