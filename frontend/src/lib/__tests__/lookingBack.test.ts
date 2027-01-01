import { describe, expect, it } from "vitest"
import { artistsHeard, firstPeriod, hourLine, howLong, periodKeys, periodOf, timeLine } from "../lookingBack"

const at = (year: number, month: number, day = 15) => new Date(year, month - 1, day, 12).getTime() / 1000
const now = new Date(2027, 0, 1, 3)

describe("periods", () => {
  it("in January the last year comes first, later this one", () => {
    expect(firstPeriod(now)).toBe("2026")
    expect(firstPeriod(new Date(2027, 1, 1))).toBe("2027")
  })

  it("only those since anything was heard, and twelve months at most", () => {
    expect(periodKeys(at(2026, 11), now)).toEqual(["all", "2027", "2026", "2027-01", "2026-12", "2026-11"])
    expect(periodKeys(at(2020, 1), now)).toHaveLength(1 + 8 + 12)
  })

  it("end where the next one begins", () => {
    const year = periodOf("2026", null, now, "en")
    expect([year.from, year.to]).toEqual([new Date(2026, 0, 1).getTime() / 1000, new Date(2027, 0, 1).getTime() / 1000])
    const month = periodOf("2026-12", null, now, "en")
    expect([month.label, month.to]).toEqual(["December 2026", year.to])
  })

  it("all time goes by years once there are more than two", () => {
    expect(periodOf("all", at(2026, 3), now).step).toBe("month")
    expect(periodOf("all", at(2024, 3), now).step).toBe("year")
  })
})

describe("timeLine", () => {
  it("shows a year's months, also the silent ones", () => {
    const bars = timeLine(periodOf("2026", null, now), { first: null, when: [["2026-02", 5], ["2026-12", 7]] }, now, "en")
    expect(bars.map((b) => b.ms)).toEqual([0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7])
    expect(bars[1]).toMatchObject({ short: "Feb", name: "February" })
  })

  it("shows every day of a month", () => {
    const bars = timeLine(periodOf("2028-02", null, now), { first: null, when: [["2028-02-29", 3]] }, now, "en")
    expect(bars).toHaveLength(29)
    expect(bars[28]).toMatchObject({ short: "29", name: "February 29", ms: 3 })
  })

  it("shows all time from the first thing heard on", () => {
    const some = { first: at(2026, 11), when: [["2027-01", 1]] as [string, number][] }
    expect(timeLine(periodOf("all", some.first, now), some, now, "en").map((b) => b.name)).toEqual(["November 2026", "December 2026", "January 2027"])
    const long = { first: at(2024, 5), when: [["2025", 9]] as [string, number][] }
    expect(timeLine(periodOf("all", long.first, now), long, now).map((b) => [b.key, b.ms])).toEqual([["2024", 0], ["2025", 9], ["2026", 0], ["2027", 0]])
  })

  it("names the hours as the language does", () => {
    const bars = hourLine(Array.from({ length: 24 }, (_, i) => i), "en-US")
    expect(bars[23].name.replace(/\s/g, " ")).toBe("11 PM to 12 AM")
    expect(bars.filter((b) => b.short)).toHaveLength(4)
  })
})

it("gives each artist of a credit the time it was heard", () => {
  const credit = (artist: string, listened_ms: number, song_id: number) => ({ artist, listened_ms, plays: 1, song_id })
  const heard = artistsHeard([credit("Sid Sriram", 50, 1), credit("Karthik, sid sriram", 30, 2), credit("AC/DC", 70, 3), credit("Unknown Artist", 900, 4)])
  expect(heard.map((a) => [a.name, a.listened_ms, a.songId])).toEqual([["Sid Sriram", 80, 1], ["AC/DC", 70, 3], ["Karthik", 30, 2]])
})

it("says how long in words", () => {
  expect([1, 60, 61, 192, 600, 2460].map((minutes) => howLong(minutes * 60_000))).toEqual([
    "1 minute", "1 hour", "1 hour 1 minute", "3 hours 12 minutes", "10 hours", "41 hours",
  ])
})
