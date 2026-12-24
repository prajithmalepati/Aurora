/* Saving what "Edit details" changed, showing it everywhere at once, and taking it back. */
import { refresh } from "@/components/menu/actions"
import { api } from "@/lib/api"
import { errorMessage } from "@/lib/errorMessage"
import { toast } from "@/lib/toast"
import { usePlayerStore } from "@/stores/playerStore"
import type { ApiResponse, Song } from "@/types"

export type Field =
  | "title" | "artist" | "album" | "album_artist" | "year" | "genre" | "track_number" | "disc_number"

export type Fields = Partial<Record<Field, string | number | null>>

/** `before` is the server's own note of the old words and marks; Undo sends it back as it came. */
interface Changed {
  songs: Song[]
  before: unknown[]
}

const words = (s: Song): Partial<Song> => ({
  title: s.title,
  artist: s.artist,
  artists: s.artists,
  featured_artists: s.featured_artists,
  album: s.album,
  album_artist: s.album_artist,
  year: s.year,
  genre: s.genre,
  track_number: s.track_number,
  disc_number: s.disc_number,
  edited: s.edited,
})

/** New words wherever the player holds these songs. Ids stay, so what plays goes on. */
export function showInPlayer(songs: Song[]) {
  const fresh = new Map(songs.map((s) => [s.id, s]))
  const renew = (song: Song): Song => {
    const now = fresh.get(song.id)
    return now ? { ...song, ...words(now) } : song
  }
  usePlayerStore.setState((s) => ({
    currentSong: s.currentSong && renew(s.currentSong),
    queue: s.queue.map(renew),
    originalQueue: s.originalQueue.map(renew),
    queueHistory: s.queueHistory.map(renew),
  }))
}

async function show({ songs }: Changed) {
  showInPlayer(songs)
  await refresh()
}

async function takeBack(before: unknown[]) {
  try {
    const res = await api.post<ApiResponse<Changed>>("/songs/details/restore", { before })
    await show(res.data)
  } catch (e) {
    toast.error(errorMessage(e) ?? "Could not undo")
  }
}

function sayDone(message: string, before: unknown[]) {
  toast(message, { duration: 8000, action: { label: "Undo", onClick: () => void takeBack(before) } })
}

export async function saveDetails(ids: number[], fields: Fields) {
  const res = await api.put<ApiResponse<Changed>>("/songs/details", { ids, fields })
  const changed = res.data.before.length
  if (!changed) return
  sayDone(changed === 1 ? "Details saved" : `Details of ${changed} songs saved`, res.data.before)
  await show(res.data)
}

/** Forget what was typed for this song. A server's song changes at its next sync. */
export async function forgetTyped(id: number, ofServer: boolean) {
  const res = await api.post<ApiResponse<Changed>>(`/songs/${id}/details/file`, {})
  sayDone(ofServer ? "The server's details come back at the next sync" : "The file's details are back", res.data.before)
  await show(res.data)
}
