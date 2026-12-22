/* What the wall needs to know about its covers, taken from the index. */
import type { CoverSong } from "@/night/covers"
import { displayArtist } from "@/lib/displayArtist"
import type { LibraryIndex } from "./index"
import type { Wall } from "./model"

/** The song that stands for a cover, as far as a picture and a label need it. */
export function coverSongOf(index: LibraryIndex, cover: number): CoverSong & { year: number | null } {
  const row = index.coverSong[cover]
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

export interface Label {
  /** what a screen reader says of the button */
  action: string
  name: string
  detail: string
}

export function labelOf(index: LibraryIndex, wall: Wall, at: number): Label {
  const song = coverSongOf(index, wall.covers[at])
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
