import { describe, expect, it } from "vitest"
import { ROW, rowsInView, scrollTo } from "../rows"

describe("rowsInView", () => {
  it("draws only the rows around the view of a list of 2 000", () => {
    const { rows, first, end } = rowsInView(2000, 2, 500 * ROW, 372)
    expect(rows).toBe(1000)
    expect(first).toBeLessThanOrEqual(1000)
    expect(end).toBeGreaterThan(1018)
    expect(end - first).toBeLessThan(50)
  })

  it("stays inside a list that has just become short", () => {
    expect(rowsInView(3, 2, 900, 372)).toEqual({ rows: 2, first: 0, end: 3 })
    expect(rowsInView(0, 1, 0, 372)).toEqual({ rows: 0, first: 0, end: 0 })
  })
})

describe("scrollTo", () => {
  it("moves only as far as it must", () => {
    expect(scrollTo(2, 1, 0, 372)).toBe(0)
    expect(scrollTo(20, 1, 0, 372)).toBe(21 * ROW - 372)
    expect(scrollTo(3, 2, 200, 372)).toBe(ROW)
  })
})
