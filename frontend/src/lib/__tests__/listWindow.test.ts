import { describe, expect, it } from "vitest"
import { queueIds } from "../queueIds"
import { spacers } from "../listWindow"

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

describe("queueIds", () => {
  it("is built once per queue", () => {
    const queue = [{ id: 3 }, { id: 5 }]
    expect(queueIds(queue).has(5)).toBe(true)
    expect(queueIds(queue)).toBe(queueIds(queue))
    expect(queueIds([{ id: 7 }]).has(5)).toBe(false)
  })
})
