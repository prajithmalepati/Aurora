export interface MediaSong {
  title: string
  artist?: string | null
  album?: string | null
  album_art_path?: string | null
  artwork_url?: string | null
}

export interface MediaMetadataInit {
  title: string
  artist: string
  album: string
  artwork: { src: string }[]
}

/** Map a song to the fields of navigator.mediaSession.metadata. */
export function songToMediaMetadata(
  song: MediaSong,
  albumArtUrl: (path: string) => string,
): MediaMetadataInit {
  const src = song.album_art_path
    ? albumArtUrl(song.album_art_path)
    : song.artwork_url ?? null
  return {
    title: song.title,
    artist: song.artist ?? "",
    album: song.album ?? "",
    artwork: src ? [{ src }] : [],
  }
}
