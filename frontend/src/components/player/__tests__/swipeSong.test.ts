import type { PointerEvent as Press } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"
import { swipeSong } from "../swipeSong"

vi.hoisted(() => vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} }))
const stage = vi.hoisted(() => ({ stride: () => 200, push: vi.fn(), unpush: vi.fn(), lift: vi.fn() }))
vi.mock("@/night/appStage", () => ({ stage }))
const shape = vi.hoisted(() => ({ now: "tall" as string | null }))
vi.mock("@/lib/phone", async (real) => ({ ...(await real<object>()), phoneShape: () => shape.now }))

const jumpTo = vi.fn()
const press = (over = {}) =>
  swipeSong({ pointerType: "touch", isPrimary: true, pointerId: 1, clientX: 200, clientY: 400, target: { closest: () => null }, ...over } as unknown as Press<HTMLElement>)
const send = (type: string, clientX: number, clientY: number, timeStamp: number) => {
  const event = Object.assign(new Event(type, { cancelable: true }), { pointerId: 1, clientX, clientY })
  Object.defineProperty(event, "timeStamp", { value: timeStamp })
  window.dispatchEvent(event)
}
/** A finger that goes there in `ms`, rests, and lets go. */
const swipe = (x: number, y: number, ms = 400) => {
  press()
  for (let i = 1; i <= 8; i++) send("pointermove", 200 + (x * i) / 8, 400 + (y * i) / 8, (ms * i) / 8)
  send("pointermove", 200 + x, 400 + y, ms + 200)
  send("pointerup", 200 + x, 400 + y, ms + 210)
}

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget())
  vi.clearAllMocks()
  shape.now = "tall"
  usePlayerStore.setState({ queue: [1, 2, 3].map((id) => ({ id }) as Song), queueIndex: 1, repeatMode: "none", jumpTo })
})

describe("a finger on the song page of a phone", () => {
  it.each([[-120, 2], [120, 0]])("moved by %s px goes to song %s", (x, to) => {
    swipe(x, 10)
    expect(stage.push).toHaveBeenLastCalledWith(-x / 200, 0)
    expect(jumpTo).toHaveBeenCalledWith(to)
  })

  it("moved a little lets the covers return", () => {
    swipe(-60, 0)
    expect(stage.unpush).toHaveBeenCalled()
    expect(jumpTo).not.toHaveBeenCalled()
  })

  it("that flicks goes on at a short way", () => {
    press()
    send("pointermove", 180, 400, 16)
    send("pointermove", 150, 400, 32)
    send("pointerup", 150, 400, 33)
    expect(jumpTo).toHaveBeenCalledWith(2)
  })

  it("finds an end of the queue, and with repeat goes round it", () => {
    usePlayerStore.setState({ queueIndex: 2 })
    swipe(-200, 0)
    expect(jumpTo).not.toHaveBeenCalled()
    expect(stage.push).toHaveBeenLastCalledWith(0.2, 0)
    usePlayerStore.setState({ repeatMode: "all" })
    swipe(-200, 0)
    expect(jumpTo).toHaveBeenCalledWith(0)
  })

  it("closes the page downwards, and does nothing upwards", () => {
    swipe(10, 200)
    expect(stage.lift).toHaveBeenCalledWith(false)
    vi.clearAllMocks()
    swipe(10, -200)
    expect(stage.push).not.toHaveBeenCalled()
    expect(stage.lift).not.toHaveBeenCalled()
  })

  it("leaves a mouse, a large screen, and what scrolls there itself alone", () => {
    press({ pointerType: "mouse" })
    press({ target: { closest: () => ({}) } })
    shape.now = null
    press()
    send("pointermove", 0, 400, 100)
    expect(stage.push).not.toHaveBeenCalled()
  })

  it("lets go when the next song begins by itself", () => {
    press()
    send("pointermove", 150, 400, 50)
    usePlayerStore.setState({ queueIndex: 2 })
    send("pointermove", 100, 400, 100)
    send("pointerup", 100, 400, 110)
    expect(stage.unpush).toHaveBeenCalledOnce()
    expect(jumpTo).not.toHaveBeenCalled()
  })
})
