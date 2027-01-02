import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { pressSlowly } from "../slowPress"

const button = () => {
  const self = { click: vi.fn(), closest: () => self }
  return self
}
let on: ReturnType<typeof button>
let stop: () => void

const send = (type: string, fields = {}) => {
  const event = Object.assign(new Event(type), { pointerType: "touch", clientX: 100, clientY: 100, ...fields })
  Object.defineProperty(event, "target", { value: { closest: () => on, ...fields } })
  window.dispatchEvent(event)
}

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget())
  on = button()
  stop = pressSlowly()
})
afterEach(() => {
  stop()
  vi.unstubAllGlobals()
})

it("presses a button that was held too long for a click", () => {
  send("pointerdown")
  send("contextmenu")
  expect(on.click).not.toHaveBeenCalled()
  send("pointerup", { clientX: 104 })
  expect(on.click).toHaveBeenCalledTimes(1)
})

it("leaves a short press to the click of its own", () => {
  send("pointerdown")
  send("pointerup")
  expect(on.click).not.toHaveBeenCalled()
})

it.each([
  ["moved on", () => send("pointerup", { clientY: 140 })],
  ["began to scroll", () => (send("pointercancel"), send("pointerup"))],
  ["is a mouse", () => send("pointerup", { pointerType: "mouse" })],
  // a menu that opened under the finger: the finger went down on what lies below it
  ["went down on something else", () => send("pointerup", { closest: () => null })],
])("presses nothing where the finger %s", (_, end) => {
  send("pointerdown")
  send("contextmenu")
  end()
  expect(on.click).not.toHaveBeenCalled()
})

it("forgets a press when the next one begins", () => {
  send("pointerdown")
  send("contextmenu")
  send("pointerdown")
  send("pointerup")
  expect(on.click).not.toHaveBeenCalled()
})
