import { describe, expect, it } from "vitest"
import { CELL, COLS, DEPTH, Floor, FLOOR_LAYERS, NEAR, rowPlace, ROWS, STRIDE } from "../floor"

const pictures = (n: number, name = "p") => Array.from({ length: n }, (_, i) => `${name}${i}`)
const layersOf = (floor: Floor, row: number) => Array.from({ length: COLS }, (_, c) => floor.row(row)[c * STRIDE + 5])
const random = () => {
  let s = 7
  return () => (s = (s * 48271) % 2147483647) / 2147483647
}

describe("Floor", () => {
  it("is deeper than the fog needs", () => {
    // the far edge: where a row comes in, fog exp(-(depth - 1000) / 1700) leaves less than 2 %
    const far = NEAR + DEPTH
    expect(Math.exp(-(far - 1000) / 1700)).toBeLessThan(0.02)
  })

  it.each([1, 2, 30, 600])("fills every tile from %i covers", (n) => {
    const floor = new Floor(random())
    floor.offer(pictures(n), false)
    expect(floor.turn(0)).toHaveLength(ROWS)
    const used = new Set(Array.from({ length: ROWS }, (_, r) => layersOf(floor, r)).flat())
    expect(used.size).toBe(Math.min(n, FLOOR_LAYERS))
    for (let r = 0; r < ROWS; r++) expect(floor.row(r)[4]).toBe(1)
  })

  it("swaps a picture where it lies, and only one that is there", () => {
    const floor = new Floor(random())
    floor.offer(pictures(4), false)
    floor.turn(0)
    const before = layersOf(floor, 3)
    const layer = floor.swap("p2", "new")
    expect(layer).toBeGreaterThanOrEqual(0)
    expect(floor.offer(["p0", "p1", "p3", "new"], true)).toEqual([])
    expect(layersOf(floor, 3)).toEqual(before)
    expect(floor.swap("p2", "another")).toBe(-1)
    expect(floor.swap("p1", "new")).toBe(-1)
  })

  it("moves a row to the back only once it has passed the camera, and only then deals it anew", () => {
    const floor = new Floor(random())
    floor.offer(pictures(40), false)
    floor.turn(0)
    const second = layersOf(floor, 1)
    expect(rowPlace(1, 0)).toBe(CELL)
    expect(floor.turn(CELL - 1)).toEqual([0])
    expect(rowPlace(0, CELL - 1)).toBeGreaterThan(DEPTH - 2 * CELL)
    expect(layersOf(floor, 1)).toEqual(second)
    expect(floor.turn(CELL - 1)).toEqual([])
  })

  it("keeps every row and its pictures while it is in sight", () => {
    const floor = new Floor(random())
    floor.offer(pictures(FLOOR_LAYERS), false)
    floor.turn(0)
    const before = Array.from(floor.data)
    // every layer is on the ground: nothing may be written over
    expect(floor.offer(pictures(50, "q"), true)).toEqual([])
    expect(floor.turn(0)).toEqual([])
    expect(Array.from(floor.data)).toEqual(before)
  })

  it("takes new covers into layers no row uses, and drains the old ones", () => {
    const floor = new Floor(random())
    floor.offer(pictures(20), false)
    floor.turn(0)
    const copies = floor.offer(pictures(10, "q"), true)
    expect(copies).toHaveLength(10)
    const fresh = new Set(copies.map((c) => c.layer))
    expect(copies.every((c) => c.layer >= 20)).toBe(true)
    floor.turn(CELL - 1)
    expect(layersOf(floor, 0).every((l) => fresh.has(l))).toBe(true)
    expect(layersOf(floor, 1).some((l) => fresh.has(l))).toBe(false)
  })

  it("is dealt anew when nobody can see it", () => {
    const floor = new Floor(random())
    floor.offer(pictures(FLOOR_LAYERS), false)
    floor.turn(0)
    expect(floor.offer(pictures(5, "q"), false)).toHaveLength(5)
    expect(floor.turn(0)).toHaveLength(ROWS)
  })
})
