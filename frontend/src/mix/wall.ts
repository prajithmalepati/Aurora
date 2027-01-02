/* What the wall needs to know about its covers, taken from the index. */
import type { CoverSong } from "@/night/covers"
import { displayArtist } from "@/lib/displayArtist"
import type { LibraryIndex } from "./index"
import { rowOf, type Wall } from "./model"

export interface Label {
  /** what a screen reader says of the button */
  action: string
  name: string
  detail: string
}

/** The song that stands for a cover, as far as a picture and a label need it. */
export function coverSongOf(index: LibraryIndex, cover: number): CoverSong & { year: number | null } {
  return songOf(index, index.coverSong[cover])
}

/** The first song of the mix on a cover: an album can hold songs that the mix leaves out. */
export const firstSongOf = (index: LibraryIndex, wall: Wall, at: number) => songOf(index, wall.songs[wall.starts[at]])

function songOf(index: LibraryIndex, row: number): CoverSong & { year: number | null } {
  const c = index.columns
  return {
    id: c.id[row],
    title: c.title[row] ?? "",
    artist: c.artist[row] ?? "",
    album: c.album[row] ?? null,
    album_artist: c.album_artist[row] ?? null,
    album_art_path: c.art[row] ?? null,
    artwork_url: c.artwork_url[row] ?? null,
    source: c.source[row] ?? "local",
    year: c.year[row],
  }
}

/** Hue, lightness and chroma of a stored `oklch(L C H)` color. */
const colorOf = (text: string | null) => /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+(-?[\d.]+)/.exec(text ?? "")?.slice(1).map(Number)

/** Whether two songs of one album show two pictures. Files of one album often hold the same picture saved twice, which
 *  has another name and the same color. */
function lookApart(index: LibraryIndex, a: number, b: number): boolean {
  const { art, artwork_url, color } = index.columns
  const [one, other] = [art[a] || artwork_url[a], art[b] || artwork_url[b]]
  if (!one || !other || one === other) return false
  const [x, y] = [colorOf(color[a]), colorOf(color[b])]
  if (!x || !y) return true
  const turn = Math.abs(x[2] - y[2]) % 360
  return Math.min(turn, 360 - turn) > 8 || Math.abs(x[0] - y[0]) > 0.04 || Math.abs(x[1] - y[1]) > 0.03
}

/** What names the cover of a song wherever it is shown: its album's, or its own where it has another picture. */
export function coverNameOf(index: LibraryIndex, song: number): string | undefined {
  const row = rowOf(index, song)
  if (row < 0) return undefined
  const cover = index.coverOf[row]
  const name = index.coverKey[cover]
  return lookApart(index, row, index.coverSong[cover]) ? `${name} ${index.columns.art[row] || index.columns.artwork_url[row]}` : name
}

export function labelOf(index: LibraryIndex, wall: Wall, at: number): Label {
  const song = firstSongOf(index, wall, at)
  const songs = wall.starts[at + 1] - wall.starts[at]
  const artist = displayArtist(song)
  if (songs > 1) {
    const name = song.album || artist
    return { action: `Play ${name}, ${songs} songs`, name, detail: `${artist}, ${songs} songs` }
  }
  const detail = song.year ? `${artist}, ${song.year}` : artist
  return { action: `Play ${song.title} by ${artist}`, name: song.title, detail }
}

/** "22 h 43 min" */
export function duration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
