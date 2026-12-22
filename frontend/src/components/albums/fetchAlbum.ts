import { api } from "@/lib/api"
import type { AlbumDetail, ApiResponse, Song } from "@/types"

/** The songs of an album, in their order. */
export const fetchAlbum = (name: string): Promise<Song[]> =>
  api.get<ApiResponse<AlbumDetail>>(`/albums/${encodeURIComponent(name)}`).then((res) => res.data.songs)
