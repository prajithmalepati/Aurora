export interface MediaSong {
  title: string
  artist?: string | null
  album?: string | null
}

export interface MediaMetadataInit {
  title: string
  artist: string
  album: string
  artwork: { src: string }[]
}

/** Map a song to the fields of navigator.mediaSession.metadata. The OS reads
 *  these, so `artworkSrc` must be a URL that carries no token and contacts no
 *  third party (a blob: URL); the song's own artwork fields are never used. */
export function songToMediaMetadata(
  song: MediaSong,
  artworkSrc: string | null = null,
): MediaMetadataInit {
  return {
    title: song.title,
    artist: song.artist ?? "",
    album: song.album ?? "",
    artwork: artworkSrc ? [{ src: artworkSrc }] : [],
  }
}
