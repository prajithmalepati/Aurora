import { describe, expect, it, vi } from "vitest"
import type { Levels, Levels4 } from "../levels"
import { shapeOf, SPEED, Wave } from "../wave"

const song = (at: (second: number) => number, seconds = 200): Levels => {
  const hz = 25
  const data = new Uint8Array(hz * seconds * 3)
  for (let i = 0; i < hz * seconds; i++) data.fill(255 * at(i / hz), i * 3, i * 3 + 3)
  return { hz, frames: hz * seconds, data }
}
const silent: Levels4 = [0, 0, 0, 0]
const full: Levels4 = [1, 1, 1, 1]

function player(levels: Levels | null = song(() => 0)) {
  const wave = new Wave()
  wave.fit(levels, 200, 600)
  let now = 0
  const play = (heard: Levels4, seconds: number, on = true, slow = false) => {
    for (let i = 0; i < seconds * 60; i++) wave.hear((now += 1000 / 60), heard, on, slow)
  }
  return { wave, play }
}

/** the largest change between two neighbouring values */
const steepest = (a: Float32Array) => Math.max(...[...a].slice(1).map((v, i) => Math.abs(v - a[i])))

describe("shapeOf", () => {
  it("is higher where the song is louder", () => {
    const a = shapeOf(song((s) => (s < 100 ? 0.15 : 0.8)), 200, 600)
    expect(a[20]).toBeLessThan(0.2)
    expect(a[80]).toBeGreaterThan(0.6)
  })

  it("stays round, however ragged the song is", () => {
    const a = shapeOf(song((s) => (Math.floor(s * 2) % 2 ? 0.9 : 0.05)), 200, 600)
    expect(steepest(a)).toBeLessThan(0.06)
  })

  it("lets a quiet song swing less than a loud one of the same shape", () => {
    const rising = (top: number) => shapeOf(song((s) => (top * s) / 200), 200, 600)
    expect(Math.max(...rising(0.2))).toBeLessThan(0.7 * Math.max(...rising(1)))
  })

  it("is even without levels", () => {
    const a = shapeOf(null, 200, 600)
    expect(steepest(a)).toBeLessThan(1e-6)
    expect(a[50]).toBeGreaterThan(0.2)
  })
})

describe("Wave", () => {
  it("swings with the song near the playhead, and goes calm again", () => {
    const { wave, play } = player()
    play(silent, 15)
    const calm = wave.swing(450, 500)
    play(full, 4)
    const loud = wave.swing(450, 500)
    expect(loud).toBeGreaterThan(calm + 4)
    play(silent, 15)
    expect(wave.swing(450, 500)).toBeCloseTo(calm, 1)
  })

  it("answers a beat at once, along its whole length near the playhead, and lets it die away", () => {
    const { wave, play } = player()
    play(silent, 15)
    const along = () => [430, 460, 480].map((x) => wave.swing(x, 540))
    const before = along()
    play(full, 0.1)
    const beat = along().map((v, i) => v - before[i])
    expect(Math.min(...beat)).toBeGreaterThan(2)
    expect(Math.max(...beat) - Math.min(...beat)).toBeLessThan(3)
    play(silent, 2)
    expect(along()[2] - before[2]).toBeLessThan(1.5)
  })

  it("gives each strand a part of the music of its own", () => {
    for (const band of [0, 1, 2]) {
      const { wave, play } = player()
      play(silent, 15)
      const before = [0, 1, 2].map((k) => wave.swing(450, 500, k))
      play([0, 1, 2, 3].map((i) => Number(i === band)) as Levels4, 0.3)
      expect([0, 1, 2].filter((k) => wave.swing(450, 500, k) > before[k] + 2)).toEqual([band])
    }
  })

  it("carries what was heard back from the playhead at its own speed", () => {
    const { wave, play } = player()
    play(silent, 15)
    play(full, 1.5)
    play(silent, 4)
    const at = (s: number) => wave.swing(1000 - s, 1000)
    // the loud second left the playhead four to five and a half seconds ago
    expect(at(4.4 * SPEED)).toBeGreaterThan(at(1.5 * SPEED) * 1.15)
  })

  it("comes to rest at both ends of what has been heard", () => {
    const { wave, play } = player(song(() => 0.9))
    play(full, 5)
    expect(wave.swing(500, 500)).toBe(0)
    expect(wave.swing(0, 500)).toBeLessThan(0.6)
  })

  it("stands still while not on, and moves half as fast when asked", () => {
    const { wave, play } = player()
    play(full, 2, false)
    expect(wave.phase).toBe(0)
    play(full, 2)
    const fast = wave.phase
    play(full, 2, true, true)
    expect(wave.phase - fast).toBeCloseTo(fast / 2, 0)
  })

  it("draws a straight line when flat", () => {
    const { wave, play } = player(song(() => 0.9))
    play(full, 5)
    const ctx = { ...Object.fromEntries(["clearRect", "beginPath", "moveTo", "lineTo", "quadraticCurveTo", "stroke", "fill"].map((k) => [k, vi.fn()])) } as unknown as CanvasRenderingContext2D
    const draw = (flow: number) => wave.draw(ctx, { width: 600, progress: 0.5, flow, grab: 0, pointer: [0, 0], inks: ["a", "b", "c"] })
    draw(0)
    expect(ctx.quadraticCurveTo).not.toHaveBeenCalled()
    expect(ctx.fill).not.toHaveBeenCalled()
    draw(1)
    expect(ctx.quadraticCurveTo).toHaveBeenCalled()
  })
})

it("goes over into the shape of a song of which more has come", () => {
  const loud = song((s) => (s < 100 ? 0.1 : 0.9))
  const [growing, whole] = [player(null), player(loud)]
  for (const p of [growing, whole]) p.play(full, 2)
  const before = growing.wave.swing(450, 600)
  growing.wave.fit(loud, 200, 600, true)
  expect(growing.wave.swing(450, 600)).toBe(before)
  expect(Math.abs(before - whole.wave.swing(450, 600))).toBeGreaterThan(0.1)
  for (const p of [growing, whole]) p.play(full, 6)
  expect(growing.wave.swing(450, 600)).toBeCloseTo(whole.wave.swing(450, 600), 1)
})
