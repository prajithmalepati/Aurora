import { describe, expect, it } from "vitest"
import { wallLayout } from "../layout"
import { chooseWindow, movedFar, type CoverWindow } from "../window"

const COUNT = 3000
const ids = Array.from({ length: COUNT }, (_, i) => `c${i}`)
const { boxes, height } = wallLayout(COUNT, 1200, 900, 190)
const base = { ids, boxes, height: 900, seen: [] as string[], near: [] as string[] }

describe("chooseWindow", () => {
  it("holds everything within a screen of the view, nearest first", () => {
    const { held, seen } = chooseWindow({ ...base, scroll: 5000 })
    const inReach = boxes.flatMap((b, i) => (b.y + b.size >= 4100 && b.y <= 6800 ? [ids[i]] : []))
    expect(new Set(held)).toEqual(new Set(inReach))
    expect(held.slice(0, seen.length)).toEqual(seen)
    expect(seen.length).toBeGreaterThan(20)
    const first = boxes[Number(held[0].slice(1))]
    expect(Math.abs(first.y + first.size / 2 - 5450)).toBeLessThan(first.size)
  })

  it("also holds what was in view and the queue's nearest, wherever they stand", () => {
    const { held } = chooseWindow({ ...base, scroll: 20000, seen: ["c0", "gone"], near: ["c2999"] })
    expect(held).toEqual(expect.arrayContaining(["c0", "gone", "c2999"]))
  })

  it("never holds more than the limit, and what is in view goes first", () => {
    const seen = ids.slice(0, 700)
    const got = chooseWindow({ ...base, scroll: 20000, seen, near: ["c5"] })
    expect(got.held).toHaveLength(600)
    expect(got.held.slice(0, got.seen.length)).toEqual(got.seen)
    expect(got.held[got.seen.length]).toBe("c5")
  })

  it("stays under 600 from one end of 3 000 covers to the other", () => {
    let window: CoverWindow = { held: [], seen: [] }
    let chosenAt = -Infinity
    let most = 0
    const times: number[] = []
    for (let scroll = 0; scroll <= height - 900; scroll += 120) {
      if (!movedFar(scroll, chosenAt, 900)) continue
      chosenAt = scroll
      const from = performance.now()
      window = chooseWindow({ ...base, scroll, seen: window.seen, near: ["c0", "c1"] })
      times.push(performance.now() - from)
      most = Math.max(most, window.held.length)
    }
    const median = times.sort((a, b) => a - b)[times.length >> 1]
    console.log(`choosing of 3000: median ${median.toFixed(3)} ms over ${times.length}, most held ${most}`)
    expect(most).toBeLessThanOrEqual(600)
    expect(median).toBeLessThan(2)
  })
})
