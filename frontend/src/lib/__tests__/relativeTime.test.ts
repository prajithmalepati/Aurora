import { describe, it, expect } from "vitest"
import { formatRelativeTime, formatFullDate } from "../relativeTime"

const NOW = Date.parse("2026-06-15T12:00:00Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const H = 3_600_000
const D = 24 * H

describe("formatRelativeTime", () => {
  it("returns Never for null, undefined, empty and garbage", () => {
    expect(formatRelativeTime(null, NOW)).toBe("Never")
    expect(formatRelativeTime(undefined, NOW)).toBe("Never")
    expect(formatRelativeTime("", NOW)).toBe("Never")
    expect(formatRelativeTime("nope", NOW)).toBe("Never")
  })
  it("just now under a minute, and for future timestamps", () => {
    expect(formatRelativeTime(ago(0), NOW)).toBe("just now")
    expect(formatRelativeTime(ago(59_000), NOW)).toBe("just now")
    expect(formatRelativeTime(ago(-5 * H), NOW)).toBe("just now")
  })
  it("minutes, hours, days", () => {
    expect(formatRelativeTime(ago(60_000), NOW)).toBe("1m ago")
    expect(formatRelativeTime(ago(59 * 60_000), NOW)).toBe("59m ago")
    expect(formatRelativeTime(ago(3 * H), NOW)).toBe("3h ago")
    expect(formatRelativeTime(ago(23 * H), NOW)).toBe("23h ago")
    expect(formatRelativeTime(ago(3 * D), NOW)).toBe("3d ago")
    expect(formatRelativeTime(ago(29 * D), NOW)).toBe("29d ago")
  })
  it("months and years", () => {
    expect(formatRelativeTime(ago(30 * D), NOW)).toBe("1mo ago")
    expect(formatRelativeTime(ago(65 * D), NOW)).toBe("2mo ago")
    expect(formatRelativeTime(ago(364 * D), NOW)).toBe("12mo ago")
    expect(formatRelativeTime(ago(365 * D), NOW)).toBe("1y ago")
    expect(formatRelativeTime(ago(800 * D), NOW)).toBe("2y ago")
  })
})

describe("formatFullDate", () => {
  it("is empty for missing or invalid input", () => {
    expect(formatFullDate(null)).toBe("")
    expect(formatFullDate("x")).toBe("")
  })
  it("formats a valid date", () => {
    expect(formatFullDate("2026-06-15T12:00:00Z")).toContain("2026")
  })
})
