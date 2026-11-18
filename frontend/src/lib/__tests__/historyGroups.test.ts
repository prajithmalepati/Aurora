import { describe, it, expect } from "vitest"
import { dayLabel, groupByDay, playTime } from "@/lib/historyGroups"
import type { HistoryEntry } from "@/types/history"

const now = new Date(2026, 10, 18, 12, 0, 0) // Wed 18 Nov 2026, local
const at = (y: number, m: number, d: number, h = 9, min = 5) =>
  Math.floor(new Date(y, m, d, h, min).getTime() / 1000)

describe("historyGroups", () => {
  it("labels days", () => {
    expect(dayLabel(at(2026, 10, 18, 0, 1), now)).toBe("Today")
    expect(dayLabel(at(2026, 10, 17, 23, 59), now)).toBe("Yesterday")
    expect(dayLabel(at(2026, 10, 16), now)).toBe("Monday")
    expect(dayLabel(at(2026, 10, 12), now)).toBe("Thursday")
    expect(dayLabel(at(2026, 10, 11), now)).toBe("11 Nov")
    expect(dayLabel(at(2025, 11, 31), now)).toBe("31 Dec 2025")
  })
  it("formats the time as HH:MM", () => {
    expect(playTime(at(2026, 10, 18, 21, 4))).toBe("21:04")
    expect(playTime(at(2026, 10, 18, 7, 5))).toBe("07:05")
  })
  it("groups consecutive entries by day", () => {
    const e = (id: number, s: number) => ({ play_event_id: id, started_at: s }) as HistoryEntry
    const g = groupByDay([e(3, at(2026, 10, 18)), e(2, at(2026, 10, 18, 8)), e(1, at(2026, 10, 17))], now)
    expect(g.map((x) => [x.label, x.entries.length])).toEqual([["Today", 2], ["Yesterday", 1]])
  })
})
