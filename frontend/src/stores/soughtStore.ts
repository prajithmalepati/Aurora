/* What YouTube was found to have for songs a playlist brought in: shown wherever such a song stands. */
import { useMemo } from "react"
import { create } from "zustand"
import { libraryChanged } from "@/mix/stale"
import { usePlayerStore } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import type { Song } from "@/types"

/** By the id of the song: its cover, or null where YouTube has nothing that surely is the song. */
type Found = ReadonlyMap<number, { cover: string | null } | null>
type Sought = Pick<Song, "id" | "artwork_url" | "missing">

/** all that was learnt since the window opened */
const useFound = create<{ all: Found }>(() => ({ all: new Map() }))

function now<T extends Sought>(song: T, all: Found): T {
  const found = all.get(song.id)
  if (found === undefined) return song
  if (!found) return song.missing ? song : { ...song, missing: true }
  const artwork_url = found.cover ?? song.artwork_url
  return song.missing || artwork_url !== song.artwork_url ? { ...song, artwork_url, missing: false } : song
}

function eachOf<T extends Sought>(songs: T[], all: Found): T[] {
  const known = songs.map((song) => now(song, all))
  return known.some((song, at) => song !== songs[at]) ? known : songs
}

/** The songs of a page that read its own list, with what was learnt since. */
export function useLearnt<T extends Sought>(songs: T[]): T[] {
  const all = useFound((s) => s.all)
  return useMemo(() => eachOf(songs, all), [songs, all])
}

const ALBUMS_MS = 1500
let telling: ReturnType<typeof setTimeout> | undefined

/** Albums, Mix and the ground have their covers from the library: once for all that come shortly after one another. */
function tellLibrary(): void {
  telling ??= setTimeout(() => {
    telling = undefined
    libraryChanged()
  }, ALBUMS_MS)
}

/** `many`: more will follow for a long time, and the library is told by the caller at the end. */
export function learn(all: Found, { many = false } = {}): void {
  if (!all.size) return
  if (!many && [...all].some(([id, found]) => found?.cover && found.cover !== useFound.getState().all.get(id)?.cover)) tellLibrary()
  useFound.setState((s) => ({ all: new Map([...s.all, ...all]) }))
  const each = <T extends Sought>(songs: T[]) => eachOf(songs, all)
  usePlayerStore.setState((s) => ({ currentSong: s.currentSong && now(s.currentSong, all), queue: each(s.queue), originalQueue: each(s.originalQueue) }))
  usePlaylistStore.setState(({ activePlaylist: open }) => ({ activePlaylist: open && { ...open, songs: each(open.songs) } }))
  useSongStore.setState((s) => ({ songs: each(s.songs) }))
}
