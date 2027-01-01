/* What stands in the carousel of the first start: paintings, and the listener's own covers as the import finds them. */
import { displayArtist } from "@/lib/displayArtist"
import { coverId, toSceneCover } from "@/night/covers"
import type { SceneCover } from "@/night/scene"
import type { ShelfSongs } from "@/night/shelf"
import type { Song } from "@/types"
import { PAINTINGS } from "./paintings"

export interface Found {
  id: string
  title: string
  artist: string
  cover: SceneCover
}

/** the place in front at the beginning: nobody turns as far as to either end */
export const START = PAINTINGS.length * 40

/** The paintings, over and over; behind the place `after` the covers that were found stand instead. */
export function sleeves(found: Found[], after = START): ShelfSongs {
  return {
    length: START * 2 + found.length,
    id: (i) => i,
    cover: (i) => found[i - after - 1]?.cover ?? PAINTINGS[i % PAINTINGS.length],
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
