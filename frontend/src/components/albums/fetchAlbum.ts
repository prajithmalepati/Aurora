import { api } from "@/lib/api"
import type { AlbumDetail, ApiResponse, Song } from "@/types"

/** The album of `name` the wall names with `artist`, else the one with a song by them: two albums can share a name. */
export const askAlbum = (name: string, artist?: string | null): Promise<AlbumDetail> => {
  const by = artist == null ? "" : `?artist=${encodeURIComponent(artist)}`
  return api.get<ApiResponse<AlbumDetail>>(`/albums/${encodeURIComponent(name)}${by}`).then((res) => res.data)
}

/** Its songs, in their order. */
export const fetchAlbum = (name: string, artist?: string | null): Promise<Song[]> =>
  askAlbum(name, artist).then((album) => album.songs)
