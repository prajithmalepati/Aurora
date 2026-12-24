/** Where the song taken from `was` at `at` belongs in `list`: before the first of those that followed it and are still there. */
export function placeBack<T extends { id: number }>(list: T[], was: T[], at: number): number {
  for (const follower of was.slice(at + 1)) {
    // a queue can hold a song twice: the copy nearest the old place
    const found = list.reduce((best, s, i) => (s.id === follower.id && (best < 0 || Math.abs(i - at) < Math.abs(best - at)) ? i : best), -1)
    if (found >= 0) return found
  }
  return list.length
}

/** `list` with that song in it again. */
export function putBack<T extends { id: number }>(list: T[], was: T[], at: number): T[] {
  const place = placeBack(list, was, at)
  return [...list.slice(0, place), was[at], ...list.slice(place)]
}
