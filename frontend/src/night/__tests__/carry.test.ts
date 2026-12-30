import { describe, expect, it } from "vitest"
import { carried, indexAfter, keyLanding, landing, standingPlaces } from "../carry"

const list = (n: number) => Array.from({ length: n }, (_, i) => i)
const mod = (i: number, n: number) => ((i % n) + n) % n
/** how many places the song at `from` stands from the current one, once it is let go at `place` */
const stands = (n: number, current: number, from: number, place: number, loop: boolean) => {
  const { to } = landing(n, current, from, place, loop)
  const after = carried(list(n), { from, to })
  return { to, after, off: after.indexOf(from) - after.indexOf(current) }
}

describe("a cover carried to another place in the queue", () => {
  it("knows the index of every song after a move, and back", () => {
    for (const from of list(6)) for (const to of list(6)) {
      const after = carried(list(6), { from, to })
      for (const i of list(6)) {
        expect(after[indexAfter(i, { from, to })]).toBe(i)
        expect(indexAfter(indexAfter(i, { from, to }), { from: to, to: from })).toBe(i)
      }
    }
  })

  it("stands where it was let go, on either side of the current song", () => {
    for (const current of [2, 3, 4]) for (const from of list(9)) for (const place of [-2, -1, 1, 2, 3]) {
      if (from === current) continue
      expect(stands(9, current, from, place, false).off).toBe(place)
    }
  })

  it("goes to the end where the queue has ended", () => {
    expect(stands(4, 1, 2, 3, false).after).toEqual([0, 1, 3, 2])
    expect(landing(4, 1, 2, 3, false)).toEqual({ to: 3, place: 2 })
    // nothing before the first song: a cover taken there goes right before it
    expect(stands(4, 0, 2, -2, false).after).toEqual([2, 0, 1, 3])
    // the last song has nothing after it, and one from before it can still go there
    expect(stands(3, 2, 0, 2, false).after).toEqual([1, 2, 0])
  })

  it("has no ends on repeat", () => {
    for (const n of [4, 5, 9]) for (const current of list(n)) for (const from of list(n)) for (const place of [-2, -1, 1, 2, 3]) {
      if (from === current) continue
      const { to, off } = stands(n, current, from, place, true)
      expect(to).toBeGreaterThanOrEqual(0)
      expect(to).toBeLessThan(n)
      expect(mod(off, n)).toBe(mod(place, n))
    }
  })

  it("changes nothing where it already stands, also round the ends of a short queue on repeat", () => {
    for (const loop of [false, true]) expect(landing(6, 2, 4, 2, loop).to).toBe(4)
    // of two songs on repeat, the other one always comes next
    for (const place of [-2, -1, 1, 2, 3]) for (const [current, from] of [[0, 1], [1, 0]]) {
      expect(landing(2, current, from, place, true).to).toBe(from)
    }
  })

  it("goes before the current song where that stands a second time", () => {
    expect(landing(3, 0, 1, 3, true)).toEqual({ to: 2, place: 2 })
    expect(landing(2, 0, 1, -2, true).place).toBe(-1)
  })

  it("moves by one with the keys, past the current song, and stays in sight", () => {
    expect(keyLanding(9, 3, 4, 1, 1, false)).toBe(5)
    // from right after the current song to right before it
    expect(keyLanding(9, 3, 4, 1, -1, false)).toBe(3)
    expect(keyLanding(12, 6, 2, -4, -1, false)).toBeNull()
    expect(keyLanding(9, 3, 7, 4, 1, false)).toBeNull()
    // the end of the queue
    expect(keyLanding(5, 3, 4, 1, 1, false)).toBeNull()
    expect(keyLanding(5, 3, 4, 1, 1, true)).not.toBeNull()
  })
})

describe("the songs that have a cover on the song page", () => {
  it("are those around the current one, as many before it as after it", () => {
    const places = [...standingPlaces(20, 10, false, null)].sort((a, b) => a[0] - b[0])
    expect(places).toEqual([-5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5].map((d) => [10 + d, d]))
  })

  it("end with the queue, and go round it on repeat", () => {
    expect([...standingPlaces(3, 2, false, null).keys()].sort()).toEqual([0, 1, 2])
    expect(standingPlaces(3, 2, false, null).size).toBe(3)
    expect(standingPlaces(9, 8, true, null).get(0)).toBe(1)
    expect(standingPlaces(0, 0, false, null).size).toBe(0)
  })

  it("stand once each in a short queue on repeat, to the right first", () => {
    expect([...standingPlaces(2, 0, true, null)]).toEqual([[0, 0], [1, 1]])
    expect([...standingPlaces(3, 0, true, null)].sort()).toEqual([[0, 0], [1, 1], [2, -1]])
  })

  it("make way for one in the hand, which is always among them", () => {
    // the next song is carried two places on: the one behind it comes next now
    const places = standingPlaces(20, 10, false, { from: 11, to: 13 })
    expect(places.get(12)).toBe(1)
    expect(places.get(13)).toBe(2)
    expect(places.get(11)).toBe(3)
    // from behind the current song to before it: the current one stays the middle
    expect(standingPlaces(20, 10, false, { from: 9, to: 10 }).get(10)).toBe(0)
    expect(standingPlaces(20, 10, false, { from: 2, to: 2 }).has(2)).toBe(true)
  })
})
