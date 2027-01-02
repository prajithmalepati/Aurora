import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stage } from "../appStage"
import { echo } from "../echo"

vi.mock("../appStage", async () => {
  const { Stage } = await import("../stage")
  return { stage: new Stage({ position: () => 0, followLevels: () => () => {} }) }
})

/** what the graphics chip was asked to make small, and what hands the small picture over */
const chip = vi.hoisted(() => ({ asked: [] as unknown[][], give: () => {}, stopped: false }))
vi.mock("../shrink", () => ({
  shrinker: (got: (picture: unknown) => void) => ({
    take: (_: unknown, cut: number[], width: number, height: number) => {
      chip.asked.push([cut, width, height])
      chip.give = () => got({ width, height })
    },
    stop: () => (chip.stopped = true),
  }),
}))

/** a canvas whose paint is written down */
function sheet() {
  const marks = new Set<string>()
  const canvas = {
    width: 0,
    height: 0,
    toggleAttribute: (name: string, on: boolean) => void (on ? marks.add(name) : marks.delete(name)),
    removeAttribute: (name: string) => void marks.delete(name),
    hasAttribute: (name: string) => marks.has(name),
    getContext: () => paint,
  } as unknown as HTMLCanvasElement
  const done: unknown[][] = []
  const paint = { putImageData: (...a: unknown[]) => done.push(["put", ...a.slice(1)]), drawImage: (...a: unknown[]) => done.push(["draw", ...a.slice(1)]), fillRect: (...a: unknown[]) => done.push(["fill", paint.globalCompositeOperation, paint.fillStyle, ...a]), fillStyle: "", imageSmoothingQuality: "", globalCompositeOperation: "" }
  return { canvas, done }
}

const scene = { width: 2560, height: 1600 } as HTMLCanvasElement

describe("echo", () => {
  beforeEach(() => vi.stubGlobal("window", { innerWidth: 1280 }))
  afterEach(() => vi.unstubAllGlobals())

  it("shows the scene's own pixels of its place, with every frame", () => {
    const { canvas, done } = sheet()
    const off = echo(canvas, () => ({ x: 252, y: 0, w: 1000, h: 300 }))
    stage.picture(scene)
    stage.picture(scene)
    expect([canvas.width, canvas.height]).toEqual([2000, 600])
    expect(done).toEqual(Array(2).fill(["draw", 504, 0, 2000, 600, 0, 0, 2000, 600]))
    expect(canvas.hasAttribute("data-live")).toBe(true)
    off()
    stage.picture(scene)
    expect(done).toHaveLength(2)
    expect(canvas.hasAttribute("data-live")).toBe(false)
  })

  it("costs nothing while it is not needed", () => {
    const { canvas, done } = sheet()
    let needed = true
    const off = echo(canvas, () => (needed ? { x: 0, y: 0, w: 10, h: 10 } : null))
    stage.picture(scene)
    needed = false
    stage.picture(scene)
    expect(done).toHaveLength(1)
    expect(canvas.hasAttribute("data-live")).toBe(false)
    off()
  })

  it("runs together in steps, never light and covered, as a frosted pane", () => {
    const steps: ReturnType<typeof sheet>[] = []
    vi.stubGlobal("document", { createElement: () => (steps.push(sheet()), steps.at(-1)!.canvas) })
    const { canvas, done } = sheet()
    const off = echo(canvas, () => ({ x: 0, y: 16, w: 384, h: 600 }), { soft: 24, most: "gray", over: "red" })
    stage.picture(scene)
    expect(chip.asked).toEqual([[[0, 32, 768, 1200], 64, 100]])
    // what lies behind the page shows through until the first picture is here
    expect(canvas.hasAttribute("data-live")).toBe(false)
    chip.give()
    expect(canvas.hasAttribute("data-live")).toBe(true)
    // never more than twice as large at once: a pixel would be seen as a square
    expect(steps.map((s) => s.canvas.width)).toEqual([64, 32, 16, 32])
    expect(steps[0].done).toEqual([["put", 0, 0]])
    expect([canvas.width, canvas.height]).toEqual([64, 100])
    expect(done.slice(0, 3)).toEqual([["draw", 0, 0, 32, 50, 0, 0, 64, 100], ["fill", "darken", "gray", 0, 0, 64, 100], ["fill", "source-over", "red", 0, 0, 64, 100]])
    off()
    expect(chip.stopped).toBe(true)
  })

  it("asks for a frame as soon as it is there", () => {
    const redraw = vi.spyOn(stage, "redraw")
    const off = echo(sheet().canvas, () => null)
    expect(redraw).toHaveBeenCalled()
    off()
    redraw.mockRestore()
  })
})
