/* Queries to press while the field is empty, made from what the user has. */
import { buildTerm, isTextRepresentable } from "./fieldChips"

const atom = (name: string) => (/^[A-Za-z0-9_-]+$/.test(name) ? name : `"${name}"`)

/** The values, most often first. */
function common<T>(values: T[]): T[] {
  const count = new Map<T, number>()
  for (const value of values) count.set(value, (count.get(value) ?? 0) + 1)
  return [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)!)
}

export function exampleQueries(tags: string[], songs: { artist: string; year?: number | null }[]): string[] {
  const names = tags.filter(isTextRepresentable).slice(0, 2)
  const artists = common(songs.map((s) => s.artist).filter(isTextRepresentable)).map(
    (text) => buildTerm({ field: "artist", op: "contains", text })!,
  )
  const [decade] = common(songs.flatMap((s) => (s.year ? [s.year - (s.year % 10)] : [])))
  const from = [
    ...(names.length ? [names.map(atom).join(" OR ")] : []),
    ...artists.slice(0, 1),
    ...(decade ? [buildTerm({ field: "year", op: "between", a: decade, b: decade + 9 })!] : []),
  ]
  return [...from, ...artists.slice(1)].slice(0, 3)
}
