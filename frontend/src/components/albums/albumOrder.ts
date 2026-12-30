/* Which albums the wall shows, and in what order. */
import { finder } from "@/lib/finder"
import { fold } from "@/mix/index"
import type { AlbumInfo } from "@/types"

export type AlbumOrder = "album" | "artist" | "newest" | "year"

export const ALBUM_ORDERS: { value: AlbumOrder; label: string }[] = [
  { value: "album", label: "Album A–Z" },
  { value: "artist", label: "Artist A–Z" },
  { value: "newest", label: "Newest first" },
  { value: "year", label: "Year" },
]

const words = new Intl.Collator(undefined, { sensitivity: "base", numeric: true })

const ORDERS: Record<Exclude<AlbumOrder, "album">, (a: AlbumInfo, b: AlbumInfo) => number> = {
  artist: (a, b) => words.compare(a.album_artist, b.album_artist),
  newest: (a, b) => (b.added ?? "").localeCompare(a.added ?? ""),
  // those without a year stand last
  year: (a, b) => (b.year ?? -Infinity) - (a.year ?? -Infinity) || 0,
}

/** `albums` as they came are by name, and stay so among equals. */
export const inOrder = (albums: AlbumInfo[], order: AlbumOrder): AlbumInfo[] =>
  order === "album" ? albums : [...albums].sort(ORDERS[order])

/** The albums with what was typed in their name or artist; the same array when nothing was. */
export function findAlbums(albums: AlbumInfo[], typed: string): AlbumInfo[] {
  if (!typed.trim()) return albums
  const found = finder(typed)
  return albums.filter((album) => found(fold(`${album.album_name}\n${album.album_artist}`)))
}
