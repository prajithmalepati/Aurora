import { describe, expect, it, vi } from "vitest"
import type { Levels4 } from "../levels"
import { PluckedString, SPEED } from "../string"

const silent: Levels4 = [0, 0, 0, 0]

/** Feed a string in steps of 50 ms (three of its own frames). */
function player() {
  const string = new PluckedString()
  let now = 0
  const play = (levels: Levels4, steps: number, on = true, calm = false) => {
    for (let i = 0; i < steps; i++) string.hear((now += 50), levels, on, calm)
  }
  return { string, play }
}

const energy = (s: PluckedString) => {
  let sum = 0
  for (let x = 0; x < 600; x += 2) for (let k = 0; k < 3; k++) sum += s.past(k, x) ** 2
  return sum
}

const loudest = (s: PluckedString) => {
  let at = 0
  let top = 0
  for (let x = 0; x < 600; x++) {
    const v = Math.abs(s.past(0, x))
    if (v > top) {
      top = v
      at = x
    }
  }
  return { at, top }
}

describe("PluckedString", () => {
  it("decays to rest in silence", () => {
    const { string, play } = player()
    play([1, 1, 1, 1], 100)
    expect(energy(string)).toBeGreaterThan(1)
    play(silent, 600)
    expect(energy(string)).toBeLessThan(1e-4)
  })

  it("is at rest while not on, whatever the levels say", () => {
    const { string, play } = player()
    play([1, 1, 1, 1], 100, false)
    expect(energy(string)).toBe(0)
  })

  it("carries a bass hit away from the playhead at 120 px/s", () => {
    const { string, play } = player()
    play(silent, 20)
    play([1, 0, 0, 0.45], 2)
    play(silent, 10) // half a second
    const first = loudest(string)
    play(silent, 20) // one more second
    const later = loudest(string)
    expect(first.top).toBeGreaterThan(0.2)
    expect(later.top).toBeCloseTo(first.top)
    expect(SPEED).toBe(120)
    expect(later.at - first.at).toBeGreaterThanOrEqual(119)
    expect(later.at - first.at).toBeLessThanOrEqual(121)
  })

  it("moves more when the song is loud, and half as much when calm", () => {
    const loud = player()
    const quiet = player()
    const calmed = player()
    loud.play([0.9, 0.9, 0.9, 0.9], 120)
    quiet.play([0.15, 0.15, 0.15, 0.15], 120)
    calmed.play([0.9, 0.9, 0.9, 0.9], 120, true, true)
    expect(energy(loud.string)).toBeGreaterThan(energy(quiet.string) * 4)
    expect(energy(calmed.string)).toBeLessThan(energy(loud.string) / 2)
  })

  it("stays finite and inside the 48 px box", () => {
    const { string, play } = player()
    for (let i = 0; i < 200; i++) play([i % 2, (i * 7) % 2, 1, 1], 1 + (i % 3))
    const { n, A, B, C } = string.offsets(900, 1)
    for (const strand of [A, B, C]) {
      expect(strand).toHaveLength(n + 1)
      for (const y of strand) {
        expect(Number.isFinite(y)).toBe(true)
        expect(y).toBeGreaterThanOrEqual(4)
        expect(y).toBeLessThanOrEqual(44)
      }
    }
    const numbers = string.markD(1).match(/-?[\d.]+|NaN/g)!.map(Number)
    expect(numbers.every((v) => v >= 0 && v <= 100)).toBe(true)
  })

  it("has no strands when flat, and still draws the line", () => {
    const { string } = player()
    expect(string.offsets(300, 0).A).toHaveLength(0)
    const ctx = {
      beginPath: vi.fn(),
      clearRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      quadraticCurveTo: vi.fn(),
    }
    string.draw(ctx as unknown as CanvasRenderingContext2D, {
      width: 600,
      progress: 0.5,
      flow: 0,
      grab: 0,
      inks: ["red", "green", "blue"],
    })
    expect(ctx.stroke).toHaveBeenCalledTimes(2)
    expect(ctx.quadraticCurveTo).not.toHaveBeenCalled()
  })
})
