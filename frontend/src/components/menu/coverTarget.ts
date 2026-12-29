/* A cover of the wall: an album, or one song. */
import { sourceOf } from "@/lib/songSource"
import type { LibraryIndex } from "@/mix/index"
import type { Wall } from "@/mix/model"
import { playMix } from "@/mix/play"
import { coverSongOf } from "@/mix/wall"
import { byIds } from "@/lib/songsByIds"
import { albumTarget } from "./targets"
import type { Target } from "@/lib/menuTarget"

export function coverTarget(index: LibraryIndex, wall: Wall, at: number): Target {
  const from = wall.starts[at]
  const ids = Array.from(wall.songs.subarray(from, wall.starts[at + 1]), (row) => index.columns.id[row])
  const cover = coverSongOf(index, wall.covers[at])
  const load = () => byIds(ids)
  const play = () => void playMix(Array.from(wall.songs, (row) => index.columns.id[row]), from)
  if (ids.length > 1 && cover.album) {
    return albumTarget({ name: cover.album, artist: cover.album_artist || cover.artist, load, play })
  }
  return {
    kind: "songs",
    music: { load },
    count: ids.length,
    album: cover.album,
    artist: cover.artist,
    local: sourceOf(cover.source).kind === "file",
    server: wall.songs.subarray(from, wall.starts[at + 1]).some((row) => sourceOf(index.columns.source[row]).kind === "server"),
    play,
  }
}
