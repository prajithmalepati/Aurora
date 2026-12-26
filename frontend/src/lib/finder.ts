/* The search field over a list that is here as a whole: every word typed is somewhere in the text. */
import { fold } from "@/mix/index"
import type { Song } from "@/types"

export function finder(typed: string): (folded: string) => boolean {
  const words = fold(typed).split(/\s+/).filter(Boolean)
  return (folded) => words.every((word) => folded.includes(word))
}

/** kept: a list can hold a whole library, and is gone through with every letter */
const texts = new WeakMap<Song, string>()

function textOf(song: Song): string {
  let text = texts.get(song)
  if (text === undefined) texts.set(song, (text = fold([song.title, song.artist, song.album].filter(Boolean).join("\n"))))
  return text
}

/** The songs with what was typed in title, artist or album; the same array when nothing was. */
export function findSongs(songs: Song[], typed: string): Song[] {
  if (!typed.trim()) return songs
  const found = finder(typed)
  return songs.filter((song) => found(textOf(song)))
}
