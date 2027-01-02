import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { shrinker } from "../shrink"

let frames: (() => void)[]
let ready: boolean
let said: unknown[][]
let held: number
let gl: WebGL2RenderingContext
let scene: HTMLCanvasElement

const nextFrame = () => frames.splice(0).forEach((f) => f())
const fetches = () => said.filter(([name]) => name === "readPixels").length

beforeEach(() => {
  frames = []
  ready = true
  said = []
  held = 0
  vi.stubGlobal("requestAnimationFrame", (f: () => void) => frames.push(f))
  vi.stubGlobal("cancelAnimationFrame", () => (frames = []))
  vi.stubGlobal("ImageData", class {
    width: number
    height: number
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
    }
  })
  const own: Record<string, unknown> = { TIMEOUT_EXPIRED: "late", clientWaitSync: () => (ready ? "here" : "late"), isContextLost: () => false }
  gl = new Proxy(own, {
    get: (_, name: string) => own[name] ?? (/^[A-Z]/.test(name) ? name : (...a: unknown[]) => {
      said.push([name, ...a])
      if (/^(create|fence)/.test(name)) return ++held
      if (name.startsWith("delete") && a[0]) held--
    }),
  }) as unknown as WebGL2RenderingContext
  scene = { width: 800, height: 1600, getContext: () => gl } as unknown as HTMLCanvasElement
})
afterEach(() => vi.unstubAllGlobals())

it("halves the picture down to the size wanted, the right way up, and never by more at once", () => {
  const small = shrinker(() => {})
  small.take(scene, [0, 100, 800, 1200], 50, 75)
  const copies = said.filter(([name]) => name === "blitFramebuffer").map((a) => a.slice(1, 9))
  expect(copies).toEqual([
    [0, 300, 800, 1500, 0, 600, 400, 0],
    [0, 0, 400, 600, 0, 0, 200, 300],
    [0, 0, 200, 300, 0, 0, 100, 150],
    [0, 0, 100, 150, 0, 0, 50, 75],
  ])
  small.stop()
})

it("waits for no picture, and asks for one at a time, the last one too", () => {
  const got = vi.fn()
  const small = shrinker(got)
  ready = false
  for (let i = 0; i < 3; i++) {
    small.take(scene, [0, 0, 800, 1600], 50, 100)
    nextFrame()
  }
  expect(got).not.toHaveBeenCalled()
  expect(fetches()).toBe(1)
  ready = true
  // the scene rests now: what it drew last still arrives
  nextFrame()
  nextFrame()
  nextFrame()
  expect(got).toHaveBeenCalledTimes(2)
  expect(fetches()).toBe(2)
  small.stop()
})

it("keeps nothing on the chip once it has ended", () => {
  const small = shrinker(() => {})
  small.take(scene, [0, 0, 800, 1600], 50, 100)
  small.take(scene, [0, 0, 800, 1600], 60, 100)
  expect(held).toBeGreaterThan(0)
  small.stop()
  expect(held).toBe(0)
  expect(frames).toEqual([])
})
