/** Who a song is by, as its file, server or source names them. */
export const displayArtist = (song: { artist?: string | null }): string => song.artist || "Unknown Artist"
