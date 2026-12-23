import { describe, expect, it } from "vitest"
import type { SceneCover } from "../scene"
import { Shelf, type ShelfSongs } from "../shelf"

const cover = (id: string): SceneCover => ({ id, thumbUrl: null, heroUrl: `/${id}`, letter: "x", hue: 0 })
const list = (n: number, name = "c", first = 0): ShelfSongs => ({ length: n, id: (i) => first + i, cover: (i) => cover(name + i) })
const ready = () => true
const settle = (shelf: Shelf) => {
  for (let i = 0; i < 300 && shelf.advance(1 / 60, ready, false); i++);
}
/** the covers in sight from left to right */
const seen = (shelf: Shelf) =>
  shelf.covers().filter((c) => c.alpha > 0.5).sort((a, b) => a.place - b.place).map((c) => `${Math.round(c.place)}:${c.cover.id}`)

describe("Shelf", () => {
  it("stands a song in the middle, with those before and after it beside it", () => {
    const shelf = new Shelf()
    shelf.fill(list(100), 10)
    settle(shelf)
    expect(seen(shelf)).toContain("0:c10")
    expect(seen(shelf)).toContain("-1:c9")
    expect(seen(shelf)).toContain("3:c13")
  })

  it("turns to a song nearby without changing a cover", () => {
    const shelf = new Shelf()
    shelf.fill(list(100), 10)
    settle(shelf)
    shelf.turn(12)
    shelf.advance(1 / 60, ready, false)
    expect(shelf.covers().every((c) => c.alpha === 1 || c.place > 3)).toBe(true)
    settle(shelf)
    expect(seen(shelf)).toContain("0:c12")
  })

  it("never turns further than three places, however far away the song is", () => {
    const shelf = new Shelf()
    shelf.fill(list(5000), 10)
    settle(shelf)
    const from = shelf.slide.v
    shelf.turn(4000)
    expect(shelf.slide.t - from).toBe(3)
    settle(shelf)
    expect(seen(shelf)).toContain("0:c4000")
    expect(seen(shelf)).toContain("-1:c3999")
    expect(seen(shelf)).toContain("1:c4001")
  })

  it("keeps the old cover until the picture of the new one is there", () => {
    const shelf = new Shelf()
    shelf.fill(list(100), 10)
    settle(shelf)
    shelf.turn(80)
    for (let i = 0; i < 120; i++) shelf.advance(1 / 60, (c) => c.id !== "c80", false)
    expect(seen(shelf)).toContain("0:c13")
    settle(shelf)
    expect(seen(shelf)).toContain("0:c80")
  })

  it("has nothing beyond the ends of the list", () => {
    const shelf = new Shelf()
    shelf.fill(list(3), 0)
    settle(shelf)
    expect(seen(shelf)).toEqual(["0:c0", "1:c1", "2:c2"])
    shelf.turn(99)
    settle(shelf)
    expect(shelf.at).toBe(2)
  })

  it("stays where it is when the list only grows", () => {
    const shelf = new Shelf()
    shelf.fill(list(20), 5)
    settle(shelf)
    shelf.fill(list(40), 5)
    expect(shelf.advance(1 / 60, ready, false)).toBe(false)
  })

  it("turns one place to another list", () => {
    const shelf = new Shelf()
    shelf.fill(list(20), 5)
    settle(shelf)
    const from = shelf.slide.t
    shelf.fill(list(20, "d", 500), 0)
    expect(shelf.slide.t).toBe(from + 1)
    settle(shelf)
    expect(seen(shelf)[0]).toBe("0:d0")
  })

  it("does not turn at all when it has to keep still", () => {
    const shelf = new Shelf()
    shelf.fill(list(100), 10)
    shelf.advance(1 / 60, ready, true)
    shelf.turn(12)
    expect(shelf.advance(1 / 60, ready, true)).toBe(true) // the covers are changed at once
    expect(seen(shelf)).toContain("0:c12")
  })

  it("finds a song near where it was looked for", () => {
    const shelf = new Shelf()
    shelf.fill({ length: 9, id: (i) => i % 3, cover: (i) => cover(`c${i}`) }, 4)
    expect(shelf.find(2)).toBe(5)
    expect(shelf.find(7)).toBe(-1)
  })
})
