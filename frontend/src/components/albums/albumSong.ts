import type { CoverSong } from "@/night/covers"
import type { AlbumInfo } from "@/types"

/** What an album's cover needs to be drawn as a song's is. */
export const albumSong = (album: AlbumInfo): CoverSong => ({
  id: -1,
  title: album.album_name,
  artist: album.album_artist,
  album: album.album_name,
  album_artist: album.album_artist,
  album_art_path: album.cover_art_path,
  artwork_url: album.artwork_url ?? null,
  source: album.source ?? "local",
})
