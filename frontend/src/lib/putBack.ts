/** The song taken from `was` at `at`, back into `list`: before the first of those that followed it and are still there. */
export function putBack<T extends { id: number }>(list: T[], was: T[], at: number): T[] {
  let place = list.length
  for (const follower of was.slice(at + 1)) {
    // a queue can hold a song twice: the copy nearest the old place
    const found = list.reduce((best, s, i) => (s.id === follower.id && (best < 0 || Math.abs(i - at) < Math.abs(best - at)) ? i : best), -1)
    if (found >= 0) {
      place = found
      break
    }
  }
  return [...list.slice(0, place), was[at], ...list.slice(place)]
}
