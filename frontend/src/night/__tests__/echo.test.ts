import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { stage } from "../appStage"
import { echo } from "../echo"

vi.mock("../appStage", async () => {
  const { Stage } = await import("../stage")
  return { stage: new Stage({ position: () => 0, loadLevels: async () => null }) }
})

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
  const paint = { drawImage: (...a: unknown[]) => done.push(["draw", ...a.slice(1)]), fillRect: (...a: unknown[]) => done.push(["fill", paint.globalCompositeOperation, paint.fillStyle, ...a]), fillStyle: "", imageSmoothingQuality: "", globalCompositeOperation: "" }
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

  it("is small, never light and covered as a frosted pane", () => {
    const { canvas, done } = sheet()
    const off = echo(canvas, () => ({ x: 0, y: 16, w: 384, h: 600 }), { soft: 12, most: "gray", over: "red" })
    stage.picture(scene)
    expect([canvas.width, canvas.height]).toEqual([32, 50])
    expect(done).toEqual([["draw", 0, 32, 768, 1200, 0, 0, 32, 50], ["fill", "darken", "gray", 0, 0, 32, 50], ["fill", "source-over", "red", 0, 0, 32, 50]])
    off()
  })

  it("asks for a frame as soon as it is there", () => {
    const redraw = vi.spyOn(stage, "redraw")
    const off = echo(sheet().canvas, () => null)
    expect(redraw).toHaveBeenCalled()
    off()
    redraw.mockRestore()
  })
})
