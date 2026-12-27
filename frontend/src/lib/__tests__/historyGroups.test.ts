import { describe, it, expect } from "vitest"
import { dayLabel, groupByDay, heardLittle, withNewest, playTime } from "@/lib/historyGroups"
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
  it("writes the time as the language does", () => {
    expect(playTime(at(2026, 10, 18, 21, 4), "en-US")).toBe("9:04 PM")
    expect(playTime(at(2026, 10, 18, 7, 5), "en-US")).toBe("7:05 AM")
    expect(playTime(at(2026, 10, 18, 21, 4), "de-DE")).toBe("21:04")
    expect(playTime(at(2026, 10, 18, 7, 5), "de-DE")).toBe("07:05")
  })
  it("groups consecutive entries by day", () => {
    const e = (id: number, s: number) => ({ play_event_id: id, started_at: s }) as HistoryEntry
    const g = groupByDay([e(3, at(2026, 10, 18)), e(2, at(2026, 10, 18, 8)), e(1, at(2026, 10, 17))], now)
    expect(g.map((x) => [x.label, x.entries.length])).toEqual([["Today", 2], ["Yesterday", 1]])
  })
})

describe("plays that arrive while the page is open", () => {
  const entry = (id: number, at: number, ms = 3000, duration: number | null = 220) =>
    ({ play_event_id: id, started_at: at, listened_ms: ms, song: { id, duration } }) as never

  it("puts new ones on top and renews known ones, older pages kept", () => {
    const loaded = [entry(2, 200), entry(1, 100)]
    const after = withNewest(loaded, [entry(3, 300), entry(2, 200, 150_000)])
    expect(after.map((e) => [e.play_event_id, e.listened_ms])).toEqual([[3, 3000], [2, 150_000], [1, 3000]])
  })

  it("says how much was heard under half a song, or under 4 minutes of a long one", () => {
    expect(heardLittle(entry(1, 0, 109_999))).toBe(true)
    expect(heardLittle(entry(1, 0, 110_000))).toBe(false)
    expect(heardLittle(entry(1, 0, 240_000, 3600))).toBe(false)
    expect(heardLittle(entry(1, 0, 3000, null))).toBe(false)
  })
})
