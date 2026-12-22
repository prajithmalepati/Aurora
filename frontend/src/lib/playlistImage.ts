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
