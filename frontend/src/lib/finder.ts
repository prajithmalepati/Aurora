/* The search field over a list that is here as a whole: every word typed is somewhere in the text.
   Capitals, accents and signs do not count: "dont" is Don't, "acdc" is AC/DC. */
import type { Song } from "@/types"

const LETTERS: Record<string, string> = { ø: "o", ł: "l", đ: "d" }

/** Lower case without accents. Marks that are letters' own (kana, Indic vowels) stay. */
export function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .replace(/[øłđ]/g, (c) => LETTERS[c])
}

const wordsOf = (text: string) =>
  fold(text)
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()

/** What is looked through: the words of each part, and after a mark the same with no gaps. */
export function searchText(parts: (string | null | undefined)[]): string {
  const words = parts.map((part) => (part ? wordsOf(part) : "")).filter(Boolean)
  const inOne = words.filter((part) => part.includes(" ")).map((part) => part.replaceAll(" ", ""))
  return `${words.join("\n")}\0${inOne.join("\n")}`
}

/** Whether a `searchText` has every word typed. */
export function finder(typed: string): (text: string) => boolean {
  const words = wordsOf(typed).split(" ").filter(Boolean)
  return (text) =>
    words.every((word) => {
      const at = text.indexOf(word)
      // a short word is found too easily where one word runs into the next
      return at >= 0 && (word.length > 3 || at < text.indexOf("\0"))
    })
}

/** kept: a list can hold a whole library, and is gone through with every letter */
const texts = new WeakMap<Song, string>()

function textOf(song: Song): string {
  let text = texts.get(song)
  if (text === undefined) texts.set(song, (text = searchText([song.title, song.artist, song.album, ...(song.tags ?? [])])))
  return text
}

/** The songs with what was typed in title, artist, album or tags; the same array when nothing was. */
export function findSongs(songs: Song[], typed: string): Song[] {
  if (!typed.trim()) return songs
  const found = finder(typed)
  return songs.filter((song) => found(textOf(song)))
}
