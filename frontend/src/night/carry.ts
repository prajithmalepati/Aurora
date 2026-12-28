/* A cover carried to another place in the queue: where its song goes, and where all the others stand meanwhile. */

/** A song on its way from one index of the queue to another. */
export interface Way {
  from: number
  to: number
}

/** places around the current one that the song page can stand up */
const BEHIND = 5
const AHEAD = 5
/** the furthest places a cover can be taken to with the keys: past them it would be out of sight */
const KEYS = { first: 1 - BEHIND, last: AHEAD - 1 }

const mod = (i: number, n: number) => ((i % n) + n) % n

/** The list with one entry taken out and put in again elsewhere. */
export function carried<T>(list: T[], { from, to }: Way): T[] {
  const out = [...list]
  out.splice(to, 0, ...out.splice(from, 1))
  return out
}

/** The index an entry has after that. */
export function indexAfter(i: number, { from, to }: Way): number {
  if (i === from) return to
  if (from < i && i <= to) return i - 1
  return to <= i && i < from ? i + 1 : i
}

export const back = ({ from, to }: Way): Way => ({ from: to, to: from })

/** Where the song at `from` goes when its cover is let go `place` places from the current one, before it or after it.
 *  Where the queue has ended it goes to the end; with `loop` it has no ends, and the current song may stand there a
 *  second time: then it goes just before that. The current song itself is never moved. */
export function landing(n: number, current: number, from: number, place: number, loop: boolean): { to: number; place: number } {
  // the current song's index once the other is taken out
  const middle = current - (from < current ? 1 : 0)
  if (!loop) {
    const at = place > 0 ? Math.min(place, n - 1 - middle) : Math.max(place, -middle - 1)
    return { to: at > 0 ? middle + at : middle + 1 + at, place: at }
  }
  const at = mod(place, n) ? place : place - Math.sign(place)
  const on = mod(at, n)
  // round the ring it stands where it stood
  if (on === mod(from - current, n)) return { to: from, place: at }
  return { to: mod(middle + on - 1, n - 1) + 1, place: at }
}

/** Where the keys take a cover that stands at `place`: one place on, past the current one; null where it cannot go. */
export function keyLanding(n: number, current: number, from: number, place: number, by: -1 | 1, loop: boolean): number | null {
  const next = place + by || by
  if (next < KEYS.first || next > KEYS.last) return null
  const { to } = landing(n, current, from, next, loop)
  return to === from ? null : to
}

/** The songs that have a cover on the song page, each with the place it stands in, counted from the current song. A
 *  short queue on repeat stands a song more than once: the nearest place counts, and of two the one to the right. A
 *  song in the hand is always among them. */
export function standingPlaces(n: number, current: number, loop: boolean, held: Way | null): Map<number, number> {
  const places = new Map<number, number>()
  if (!n) return places
  const middle = held ? indexAfter(current, held) : current
  for (let d = 0; d <= AHEAD; d++) {
    for (const place of d && d <= BEHIND ? [d, -d] : [d]) {
      const at = loop ? mod(middle + place, n) : middle + place
      if (at < 0 || at >= n) continue
      const song = held ? indexAfter(at, back(held)) : at
      if (!places.has(song)) places.set(song, place)
    }
  }
  if (held && !places.has(held.from)) places.set(held.from, AHEAD + 1)
  return places
}
