/* What stands in the sleeves of the first start. */
import { displayArtist } from "@/lib/displayArtist"
import { coverId, toSceneCover } from "@/night/covers"
import type { SceneCover } from "@/night/scene"
import { SLEEVE, type ShelfSongs } from "@/night/shelf"
import type { Song } from "@/types"

export interface Found {
  id: string
  title: string
  artist: string
  cover: SceneCover
}

/** empty sleeves before the first cover and after the last */
export const BEFORE = 4
const AFTER = 7

/** The sleeves with the covers that are in. */
export function sleeves(found: Found[]): ShelfSongs {
  const last = BEFORE + found.length
  return {
    length: last + AFTER,
    id: (i) => i,
    cover: (i) => (i >= BEFORE && i < last ? found[i - BEFORE].cover : SLEEVE),
  }
}

/** The covers among these songs that are not known yet, oldest first. */
export function news(songs: Song[], known: Set<string>): Found[] {
  const out: Found[] = []
  for (const song of [...songs].reverse()) {
    const id = coverId(song)
    if (known.has(id)) continue
    known.add(id)
    out.push({ id, title: song.album || song.title, artist: displayArtist(song), cover: toSceneCover(song) })
  }
  return out
}
