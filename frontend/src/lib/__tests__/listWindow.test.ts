import { describe, expect, it } from "vitest"
import { queueIds } from "../queueIds"
import { bringIn, middleOf, spacers } from "../listWindow"

describe("spacers", () => {
  it("keeps room for the rows above and below the drawn ones, leaving out what stands over the list", () => {
    const drawn = [
      { index: 2, start: 204, end: 256 },
      { index: 3, start: 256, end: 308 },
    ]
    // 100px of header above a list of 10 rows of 52px
    expect(spacers(drawn, 520, 100)).toEqual({ before: 104, after: 312 })
  })

  it("asks for no room when nothing is drawn", () => {
    expect(spacers([], 520, 100)).toEqual({ before: 0, after: 0 })
  })
})

describe("middleOf", () => {
  it("puts a row in the middle of what can be seen, under the head that stays", () => {
    expect(middleOf({ start: 1000, end: 1056 }, { height: 656, covered: 100 })).toBe(650)
  })

  it("does not scroll above the top", () => {
    expect(middleOf({ start: 56, end: 112 }, { height: 656, covered: 0 })).toBe(0)
  })
})

describe("queueIds", () => {
  it("is built once per queue", () => {
    const queue = [{ id: 3 }, { id: 5 }]
    expect(queueIds(queue).has(5)).toBe(true)
    expect(queueIds(queue)).toBe(queueIds(queue))
    expect(queueIds([{ id: 7 }]).has(5)).toBe(false)
  })
})

const row = (index: number) => ({ start: 350 + index * 56, end: 350 + (index + 1) * 56 })
const view = (top: number) => ({ top, height: 700, covered: 250 })

describe("bringing a row into sight", () => {
  it("leaves the list alone when the row can be seen", () => {
    expect(bringIn(row(2), view(0))).toBeNull()
    expect(bringIn(row(10), view(500))).toBeNull()
  })

  it("puts the row in the middle of what the heads leave free", () => {
    const top = bringIn(row(80), view(0))!
    expect(row(80).start - top - 250).toBeCloseTo(top + 700 - row(80).end)
  })

  it("takes a row under the heads for hidden", () => {
    expect(bringIn(row(10), view(row(10).start - 100))).not.toBeNull()
  })

  it("does not scroll above the top", () => {
    expect(bringIn(row(0), view(900))).toBe(0)
  })
})
