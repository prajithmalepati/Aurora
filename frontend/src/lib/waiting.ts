/* Lines of a playlist whose song is not in the library, or not surely. They stand among its songs, each at its place. */
import type { PlaylistDetail, PlaylistSong, WaitingSong } from "@/types"

export type Line = PlaylistSong | WaitingSong

export const isWaiting = (line: Line): line is WaitingSong => "maybe" in line

/** A name for a line that no other line has: a waiting one counts below zero. */
export const lineId = (line: Line) => (isWaiting(line) ? -line.id : line.id)

type Lined = Pick<PlaylistDetail, "songs" | "waiting">

/** Songs and waiting rows in the order of the playlist. */
export function linesOf({ songs, waiting }: Lined): Line[] {
  if (!waiting?.length) return songs
  return [...songs, ...waiting].sort((a, b) => a.position - b.position)
}

/** The lines as a playlist holds them, each at the place it has here. */
export function heldAs(lines: Line[]): Lined {
  const placed = lines.map((line, position) => ({ ...line, position }))
  return {
    songs: placed.filter((l): l is PlaylistSong => !isWaiting(l)),
    waiting: placed.filter((l): l is WaitingSong => isWaiting(l)),
  }
}

/** What the server is told of an order of line ids: the songs, and the waiting rows with their places. */
export function orderOf(ids: number[]): { songIds: number[]; waiting: [number, number][] } {
  return {
    songIds: ids.filter((id) => id >= 0),
    waiting: ids.flatMap((id, at) => (id < 0 ? [[-id, at] as [number, number]] : [])),
  }
}

/** A list with the line `from` at the place of the line `to`. */
export function moveLine(lines: Line[], from: number, to: number): Line[] | null {
  const at = lines.findIndex((l) => lineId(l) === from)
  const goal = lines.findIndex((l) => lineId(l) === to)
  if (at < 0 || goal < 0 || at === goal) return null
  const moved = [...lines]
  moved.splice(goal, 0, ...moved.splice(at, 1))
  return moved
}

/** A waiting row and which row of the table it is. */
export interface WaitingAt {
  row: number
  song: WaitingSong
}

export const waitingAt = (lines: Line[]): WaitingAt[] => lines.flatMap((song, row) => (isWaiting(song) ? [{ row, song }] : []))

/** The rows of a table: the index of a song, or the waiting row. */
export function rowsWith(songs: number, waiting: WaitingAt[]): (number | WaitingSong)[] {
  const between = new Map(waiting.map(({ row, song }) => [row, song]))
  let song = 0
  return Array.from({ length: songs + waiting.length }, (_, row) => between.get(row) ?? song++)
}

const songs = (n: number) => `${n.toLocaleString()} ${n === 1 ? "song" : "songs"}`

export const playFromYouTube = (n: number) => `${songs(n)} ${n === 1 ? "plays" : "play"} from YouTube.`

/** What to say after a list was brought in; `more` when some of it has to wait or plays from YouTube. */
export function broughtIn(name: string, found: number, waiting: number, unsure = 0, outside = 0): { said: string; more: string | null } {
  const missing = waiting - unsure - outside
  if (!found && !unsure && !outside) return { said: `“${name}” is there. None of its songs are in your library yet.`, more: null }
  const parts = [
    outside > 0 && playFromYouTube(outside),
    missing > 0 && `${songs(missing)} ${missing === 1 ? "is" : "are"} not in your library yet. ${missing === 1 ? "Its row is gray, and fills in when the song arrives." : "Their rows are gray, and fill in when the songs arrive."}`,
    unsure > 0 && `Aurora is not sure about ${songs(unsure)}. Open the playlist to answer.`,
  ].filter(Boolean)
  return { said: `“${name}” is there, with ${songs(found)}`, more: parts.join(" ") || null }
}

export const foundTheirPlace = (n: number) =>
  n === 1 ? "1 song found its place in a playlist" : `${songs(n)} found their place in your playlists`
