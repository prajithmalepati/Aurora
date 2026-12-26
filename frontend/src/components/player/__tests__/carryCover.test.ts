import type { KeyboardEvent as KeyPress, PointerEvent as Press } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { Way } from "@/night/carry"
import { usePlayerStore } from "@/stores/playerStore"
import { moveCover, pressCover } from "../carryCover"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
const held = vi.hoisted(() => ({
  take: vi.fn(() => true),
  carry: vi.fn(),
  letGo: vi.fn((): Way | null => ({ from: 3, to: 5 })),
  putBack: vi.fn(),
}))
vi.mock("@/night/appStage", () => ({ stage: held }))

const reorder = vi.fn()
const cover = { isConnected: true, setPointerCapture: vi.fn() }
const press = (over = {}) => pressCover({ button: 0, isPrimary: true, pointerId: 1, clientX: 100, clientY: 100, currentTarget: cover, ...over } as unknown as Press<HTMLElement>, 3)
/** what the browser would send to the window; returns whether it went on to the page */
const send = (type: string, fields = {}) => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, clientX: 100, clientY: 100, ...fields })
  const stopped = vi.spyOn(event, "stopPropagation")
  window.dispatchEvent(event)
  return stopped.mock.calls.length === 0 && !event.defaultPrevented
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal("window", new EventTarget())
  vi.stubGlobal("requestAnimationFrame", () => 0)
  vi.clearAllMocks()
  usePlayerStore.setState({ reorderQueue: reorder })
})
afterEach(() => void vi.useRealTimers())

describe("a press on a cover of the song page", () => {
  it("that hardly moves is a click", () => {
    press()
    send("pointermove", { clientX: 106, clientY: 105 })
    send("pointerup", { clientX: 106, clientY: 105 })
    expect(send("click")).toBe(true)
    expect(held.take).not.toHaveBeenCalled()
    expect(reorder).not.toHaveBeenCalled()
  })

  it("takes the cover along once it has moved by more than 8 px, and is no click then", () => {
    press()
    send("pointermove", { clientX: 109 })
    expect(held.take).toHaveBeenCalledWith(3, 109, 100)
    send("pointermove", { clientX: 300, clientY: 90 })
    expect(held.carry).toHaveBeenLastCalledWith(300, 90)
    send("pointerup")
    expect(reorder).toHaveBeenCalledWith(3, 5)
    expect(send("click")).toBe(false)
    // and the next click is one again
    expect(send("click")).toBe(true)
    send("pointermove", { clientX: 500 })
    expect(held.carry).toHaveBeenCalledTimes(1)
  })

  it("leaves the queue alone where the cover is let go at its own place, or was let go already", () => {
    for (const way of [{ from: 3, to: 3 }, null]) {
      held.letGo.mockReturnValueOnce(way)
      press()
      send("pointermove", { clientX: 200 })
      send("pointerup")
    }
    expect(reorder).not.toHaveBeenCalled()
  })

  it("puts the cover back with Escape, which does nothing else, and with a cancelled pointer", () => {
    press()
    expect(send("keydown", { key: "Escape" })).toBe(true)
    send("pointermove", { clientX: 200 })
    expect(send("keydown", { key: "Escape" })).toBe(false)
    expect(held.putBack).toHaveBeenCalledTimes(1)
    send("pointermove", { clientX: 300 })
    send("pointerup")
    expect(send("click")).toBe(false)
    press()
    send("pointermove", { clientX: 200 })
    send("pointercancel")
    expect(held.putBack).toHaveBeenCalledTimes(2)
    // no click comes after that one: the next is a person's
    vi.advanceTimersByTime(60)
    expect(send("click")).toBe(true)
    expect(held.carry).not.toHaveBeenCalled()
    expect(held.letGo).not.toHaveBeenCalled()
  })

  it("does not start with another button or a second finger, nor listen to one", () => {
    press({ button: 2 })
    press({ isPrimary: false })
    send("pointermove", { clientX: 200 })
    expect(held.take).not.toHaveBeenCalled()
    press()
    send("pointermove", { clientX: 200, pointerId: 2 })
    expect(held.take).not.toHaveBeenCalled()
  })

  it("stays a press where the cover cannot be taken", () => {
    held.take.mockReturnValueOnce(false)
    press()
    send("pointermove", { clientX: 200 })
    send("pointerup")
    expect(held.letGo).not.toHaveBeenCalled()
    expect(send("click")).toBe(true)
  })
})

describe("Alt and an arrow on a cover", () => {
  const key = (name: string, altKey = true) => {
    const event = { key: name, altKey, preventDefault: vi.fn(), stopPropagation: vi.fn() }
    return { event, press: event as unknown as KeyPress }
  }
  beforeEach(() => usePlayerStore.setState({ queue: Array.from({ length: 9 }, (_, i) => ({ id: i })) as never, queueIndex: 3, repeatMode: "none" }))

  it("moves it by one place, past the song that plays", () => {
    moveCover(key("ArrowRight").press, 4, 1)
    expect(reorder).toHaveBeenLastCalledWith(4, 5)
    moveCover(key("ArrowLeft").press, 4, 1)
    expect(reorder).toHaveBeenLastCalledWith(4, 3)
  })

  it("keeps the browser from going back, also at the end, and leaves other keys alone", () => {
    const end = key("ArrowLeft")
    moveCover(end.press, 1, -2)
    expect(end.event.preventDefault).toHaveBeenCalled()
    const plain = key("ArrowLeft", false)
    moveCover(plain.press, 4, 1)
    expect(plain.event.preventDefault).not.toHaveBeenCalled()
    expect(reorder).not.toHaveBeenCalled()
  })
})
