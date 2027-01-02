import type { PlaylistSong, Song } from "@/types"
import { isWaiting, type Line } from "@/lib/waiting"
import { isPlayable } from "@/stores/playerStore"

/** A song of a playlist as lists and the player take it. */
export const playlistSongToSong = (s: PlaylistSong): Song => ({ ...s, playlists: [], created_at: "", updated_at: "" })

/** The songs of the lines that play, in the order the lines are shown in: playing follows the sorting. */
export const buildPlaylistQueue = (displayed: Line[]): Song[] =>
  displayed.flatMap((line) => (!isWaiting(line) && isPlayable(line) ? playlistSongToSong(line) : []))
