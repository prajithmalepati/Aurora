import type { PlaylistSong, Song, WaitingSong } from "@/types"
import { guestOfRow } from "@/lib/guestSongs"
import { isWaiting, lineId, type Line } from "@/lib/waiting"
import { useOutside } from "@/stores/outsideStore"
import { usePlayed } from "@/stores/playedStore"
import { isPlayable } from "@/stores/playerStore"

/** A song of a playlist as lists and the player take it. */
export const playlistSongToSong = (s: PlaylistSong): Song => ({ ...s, playlists: [], created_at: "", updated_at: "" })

/** The source whose song for a gray row is kept on this computer. */
export const keptBy = (row: WaitingSong) => usePlayed.getState().from.get(row.outside?.id ?? "") ?? null

/** The song from YouTube that plays for a gray row. `absent`: YouTube was asked and does not have it. Null for a row that
    has a question to answer or names neither artist nor album, and while `youTube`, the id of the source, is not there; a
    song that is kept on this computer plays without it. */
export function standIn(row: WaitingSong, youTube: string | null): Song | "absent" | null {
  const named = row.artist.trim() || row.album?.trim() || row.title.includes(" - ") || row.outside
  const from = youTube ?? keptBy(row)
  if (!from || row.maybe || !named) return null
  const song = guestOfRow(from, row)
  const known = useOutside.getState().known.get(song.id)
  if (known === null || (!known && !row.outside && row.not_found_at)) return "absent"
  return known?.cover ? { ...song, artwork_url: known.cover } : song
}

/** The covers above a playlist: of its songs, and of the gray rows whose cover from YouTube is known. `at`: the place of
    each line's cover among them, by the id of the line. */
export function coversOf(lines: Line[], youTube: string | null): { songs: Song[]; at: ReadonlyMap<number, number> } {
  const songs: Song[] = []
  const at = new Map<number, number>()
  for (const line of lines) {
    const song = isWaiting(line) ? standIn(line, youTube) : playlistSongToSong(line)
    if (!song || song === "absent" || (isWaiting(line) && !song.artwork_url)) continue
    at.set(lineId(line), songs.length)
    songs.push(song)
  }
  return { songs, at }
}

/**
 * Build the playback queue from the currently displayed playlist songs.
 *
 * The queue must match the visual order (sortedSongs) — not the raw
 * playlist order. This ensures that when a user sorts a playlist by
 * title, artist, album, type, or duration and then clicks Play/Next,
 * the playback follows the displayed sort order.
 *
 * @param displayed       The sorted (and optionally filtered) lines
 *                        currently rendered in the table.
 * @param youTube         The source that plays gray rows, if there is one.
 * @returns               Playable songs mapped to full Song objects,
 *                        preserving the display order.
 */
export function buildPlaylistQueue(displayed: Line[], youTube: string | null): Song[] {
  return displayed.flatMap((line) => {
    if (!isWaiting(line)) return isPlayable(line) ? playlistSongToSong(line) : []
    const song = standIn(line, youTube)
    return song && song !== "absent" ? song : []
  })
}
