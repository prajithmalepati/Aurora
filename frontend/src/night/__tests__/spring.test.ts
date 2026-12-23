import { describe, expect, it } from "vitest"
import { spring, step } from "../spring"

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
})
