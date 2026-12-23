import { describe, expect, it } from "vitest"
import { activeLineIndex } from "@/lib/lyrics"

const lines = [
  { t_ms: 1000, line: "a" },
  { t_ms: 5000, line: "b" },
  { t_ms: 5000, line: "b2" },
  { t_ms: 9000, line: "c" },
]

describe("activeLineIndex", () => {
  it("is -1 before the first line and for no lines", () => {
    expect(activeLineIndex(lines, 0)).toBe(-1)
    expect(activeLineIndex(lines, 0.999)).toBe(-1)
    expect(activeLineIndex([], 12)).toBe(-1)
  })
  it("picks the last line at or before the position", () => {
    expect(activeLineIndex(lines, 1)).toBe(0)
    expect(activeLineIndex(lines, 4.99)).toBe(0)
    expect(activeLineIndex(lines, 5)).toBe(2)
    expect(activeLineIndex(lines, 8.9)).toBe(2)
    expect(activeLineIndex(lines, 9)).toBe(3)
    expect(activeLineIndex(lines, 9999)).toBe(3)
  })
})
