import { afterEach, expect, it, vi } from "vitest"
import { paintPage } from "../paintPage"
import type { SceneFrame } from "../scene"

const frame: SceneFrame = {
  lifted: 1, flying: true, idle: false, key: "rgb(120 150 255)", queue: [], shelf: [], pop: 0, aside: 0, land: "rgb(1 2 3)", shore: { x: 0, y: 0, a: 0 },
  sky: [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [0, 1, 1]],
}

afterEach(() => vi.unstubAllGlobals())

it("changes the root once for a song, never with every frame: each time the browser styles the whole page again", () => {
  const root = { style: { setProperty: vi.fn() }, toggleAttribute: vi.fn() }
  const page = { style: { setProperty: vi.fn() } }
  vi.stubGlobal("document", { documentElement: root, querySelector: () => page })
  const paint = paintPage()
  paint(frame)
  expect(root.style.setProperty).toHaveBeenCalled()
  root.style.setProperty.mockClear()
  for (let i = 1; i <= 20; i++) paint({ ...frame, aside: i / 20 })
  expect(root.style.setProperty).not.toHaveBeenCalled()
  expect(page.style.setProperty).toHaveBeenLastCalledWith("--aside", "1.000")
})
