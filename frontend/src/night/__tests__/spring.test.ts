import { describe, expect, it } from "vitest"
import { glide, spring, step } from "../spring"

describe("spring", () => {
  it("settles on its target and then reports rest", () => {
    const p = spring(0, 0.4)
    p.t = 1
    let moving = true
    for (let i = 0; i < 600 && moving; i++) moving = step(p, 1 / 120)
    expect(moving).toBe(false)
    expect(p.v).toBe(1)
    expect(p.s).toBe(0)
  })

  it("keeps its speed when the target changes mid-flight", () => {
    const p = spring(0, 0.4)
    p.t = 1
    for (let i = 0; i < 10; i++) step(p, 1 / 120)
    const before = p.s
    p.t = 0
    expect(p.s).toBe(before)
    expect(before).toBeGreaterThan(0)
  })

  it("is in the same place whatever the frame rate, also when it is sent elsewhere on the way", () => {
    const after = (hz: number) => {
      const p = spring(0, 0.3)
      p.t = 1
      for (let i = 0; i < hz / 10; i++) step(p, 1 / hz)
      p.t = -1
      for (let i = 0; i < hz / 10; i++) step(p, 1 / hz)
      return p
    }
    for (const hz of [20, 30, 60, 140, 240]) {
      expect(after(hz).v).toBeCloseTo(after(1000).v, 9)
      expect(after(hz).s).toBeCloseTo(after(1000).s, 7)
    }
  })

  it("obeys the law of a spring, with and without a swing", () => {
    const h = 1e-5
    for (const damp of [1, 0.73]) {
      const { a, b, c, d } = glide(20, h, damp)
      expect((a - 1) / h).toBeCloseTo(0, 1)
      expect(b / h).toBeCloseTo(1, 2)
      expect(c / h / 400).toBeCloseTo(-1, 2)
      expect((d - 1) / h / 40).toBeCloseTo(-damp, 2)
    }
  })

  it("only swings past its target when it is meant to", () => {
    const lowest = (damp: number) => Math.min(...Array.from({ length: 100 }, (_, i) => glide(20, i / 100, damp).a))
    expect(lowest(1)).toBeGreaterThanOrEqual(0)
    expect(lowest(0.73)).toBeLessThan(-0.02)
  })
})
