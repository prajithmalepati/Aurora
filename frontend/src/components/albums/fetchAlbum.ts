import { api } from "@/lib/api"
import type { AlbumDetail, ApiResponse, Song } from "@/types"

/** The songs of an album, in their order. `artist` is the one the wall names it with: two albums can share a name. */
export const fetchAlbum = (name: string, artist?: string | null): Promise<Song[]> => {
  const by = artist == null ? "" : `?artist=${encodeURIComponent(artist)}`
  return api.get<ApiResponse<AlbumDetail>>(`/albums/${encodeURIComponent(name)}${by}`).then((res) => res.data.songs)
}
