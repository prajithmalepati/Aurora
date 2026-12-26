/** Words without empty lines between them are cut here, so that the first English does not wait for the whole song. */
export const LONGEST_VERSE = 8

/** Which lines are translated together: neighbors, up to an empty line. Gives their places in the song. */
export function versesOf(lines: readonly string[], wanted: readonly boolean[]): number[][] {
  const verses: number[][] = []
  let verse: number[] = []
  const end = () => {
    if (verse.length) verses.push(verse)
    verse = []
  }
  lines.forEach((line, i) => {
    if (!line.trim()) return end()
    if (!wanted[i]) return
    verse.push(i)
    if (verse.length === LONGEST_VERSE) end()
  })
  end()
  return verses
}

/** What goes to the engine: one line per line, whatever spaces are in it. */
export const textOf = (lines: readonly string[], verse: readonly number[]) =>
  verse.map((i) => lines[i].replace(/\s+/g, " ").trim()).join("\n")

const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

/** The English of each line of a verse. None when lines got lost: they would stand under the wrong words. */
export function englishOf(text: string, answer: string): (string | null)[] {
  const from = text.split("\n")
  const to = answer.trimEnd().split("\n").map((l) => l.trim())
  if (to.length !== from.length) return from.map(() => null)
  return to.map((line, i) => (bare(line) && bare(line) !== bare(from[i]) ? line : null))
}
