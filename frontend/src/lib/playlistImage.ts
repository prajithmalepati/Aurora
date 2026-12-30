import { getBaseUrl, withToken } from "@/lib/api"
import type { Playlist } from "@/types"

/** The picture a playlist was given. A new one has the old one's address: only the time of the change tells them apart. */
export function playlistPicture(playlist: Partial<Pick<Playlist, "image_url" | "updated_at">> | null | undefined): string | null {
  if (!playlist?.image_url) return null
  return withToken(`${getBaseUrl()}${playlist.image_url}?v=${encodeURIComponent(playlist.updated_at ?? "")}`)
}

// flat tiles for playlists without a picture, dark enough for white letters
const TILES = ["#2f4858", "#43395c", "#35503f", "#55404a", "#38496b", "#5a4a35"]

function hashString(str: string): number {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i)
    hash |= 0
  }
  return Math.abs(hash)
}

export function playlistThumbnail(name: string): string {
  return TILES[hashString(name) % TILES.length]
}
