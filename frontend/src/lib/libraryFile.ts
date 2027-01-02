/* The library file: everything the listener made in Aurora, for another device or to be safe. */
import { api, askServer, refusal } from "@/lib/api"
import { playsChanged } from "@/lib/playsChanged"
import { saveFile } from "@/lib/saveFile"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import type { ApiResponse } from "@/types"

/** What bringing a file in adds. */
export interface Added {
  /** songs of the file that are in this library or its history, of `songs` */
  found: number
  songs: number
  /** the first of the others something was done with, as "Artist - Title" */
  not_found: string[]
  playlists: number
  /** songs that go into playlists, those that wait for a file of theirs included */
  placed: number
  smart_playlists: number
  tags: number
  plays: number
  corrected: number
}

export async function saveLibraryFile(now = new Date()): Promise<void> {
  const response = await askServer("/library/file")
  if (!response.ok) throw await refusal(response)
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  await saveFile(`Aurora library ${day}.json`, await response.blob())
}

export const lookAtLibraryFile = async (doc: unknown) => (await api.post<ApiResponse<Added>>("/library/file?look=true", doc)).data

export async function openLibraryFile(doc: unknown): Promise<Added> {
  const { data } = await api.post<ApiResponse<Added>>("/library/file", doc)
  playsChanged()
  void usePlaylistStore.getState().fetchPlaylists()
  void useSmartPlaylistStore.getState().fetchSmartPlaylists()
  void useTagStore.getState().fetchTags()
  void useSongStore.getState().refetchSongs()
  return data
}

const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : more}`

/** One line for each thing that is added; none where the library has all of it. */
export function addedWords({ playlists, placed, smart_playlists, tags, plays, corrected }: Added): string[] {
  const words: string[] = []
  if (playlists) words.push(`${many(playlists, "playlist")} with ${many(placed, "song")}`)
  else if (placed) words.push(`${many(placed, "song")} in playlists you have`)
  if (smart_playlists) words.push(many(smart_playlists, "smart playlist"))
  if (tags) words.push(`${many(tags, "tag")} on your songs`)
  if (plays) words.push(many(plays, "play"))
  if (corrected) words.push(`${many(corrected, "song")} with your own details or lyrics`)
  return words
}
