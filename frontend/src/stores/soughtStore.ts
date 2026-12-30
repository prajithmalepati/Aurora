/* What YouTube was found to have for songs a playlist brought in: shown wherever such a song stands. */
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

/** By the id of the song: its cover, or null where YouTube has nothing that surely is the song. */
export function learn(all: ReadonlyMap<number, { cover: string | null } | null>): void {
  if (!all.size) return
  const now = <T extends Pick<Song, "id" | "artwork_url" | "missing">>(song: T): T => {
    const found = all.get(song.id)
    if (found === undefined) return song
    if (!found) return song.missing ? song : { ...song, missing: true }
    const artwork_url = found.cover ?? song.artwork_url
    return song.missing || artwork_url !== song.artwork_url ? { ...song, artwork_url, missing: false } : song
  }
  const each = <T extends Pick<Song, "id" | "artwork_url" | "missing">>(songs: T[]): T[] => {
    const known = songs.map(now)
    return known.some((song, at) => song !== songs[at]) ? known : songs
  }
  usePlayerStore.setState((s) => ({ currentSong: s.currentSong && now(s.currentSong), queue: each(s.queue), originalQueue: each(s.originalQueue) }))
  usePlaylistStore.setState(({ activePlaylist: open }) => ({ activePlaylist: open && { ...open, songs: each(open.songs) } }))
  useSongStore.setState((s) => ({ songs: each(s.songs) }))
}
