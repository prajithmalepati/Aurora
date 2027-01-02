/* A finger on a phone's song page: sideways comes the next song or the one before, downwards the page goes. The covers
   go with the finger, and let go they end where it was taking them. */
import type { PointerEvent as Press } from "react"
import { endLongPress, swallowClick } from "@/components/menu/menuProps"
import { phoneShape } from "@/lib/phone"
import { stage } from "@/night/appStage"
import { usePlayerStore } from "@/stores/playerStore"

/** px a finger may move and still be a tap */
const SLACK = 10
/** ms a flick still carries at the speed the finger left with */
const CARRY = 180
/** how much of the way must be done, or carried, for it to count */
const ENOUGH = 0.45
/** px downwards that close the page */
const CLOSES = 110
/** the page sinks no further than this part of its way to the bar */
const SINKS = 0.3

/** What scrolls or is pressed there itself. */
const OWN = ".sky-lyrics:not([inert]), .night-light, .night-back"

const clamp = (v: number, most: number) => Math.max(-most, Math.min(most, v))

/** The index in the queue `by` places on, or null where it has an end. */
function beside(by: 1 | -1): number | null {
  const { queue, queueIndex, repeatMode } = usePlayerStore.getState()
  const at = queueIndex + by
  if (queue[at]) return at
  return repeatMode === "all" && queue.length > 1 ? (at + queue.length) % queue.length : null
}

export function swipeSong(press: Press<HTMLElement>): void {
  if (press.pointerType !== "touch" || !press.isPrimary || !phoneShape() || (press.target as Element).closest(OWN)) return
  const { pointerId, clientX, clientY } = press
  const { queueIndex } = usePlayerStore.getState()
  const listening = new AbortController()
  const on = { capture: true, signal: listening.signal }
  const mine = (e: PointerEvent) => e.pointerId === pointerId
  let way: "along" | "down" | undefined
  let stride = 0
  let seen: { x: number; y: number; t: number }[] = []

  const push = (e: PointerEvent) => {
    if (way === "down") return stage.push(0, SINKS * (1 - Math.exp(-Math.max(0, e.clientY - clientY) / 220)))
    const along = clamp((clientX - e.clientX) / stride, 1.2)
    // at an end of the queue the covers give a little, and no more
    stage.push(beside(along > 0 ? 1 : -1) === null ? clamp(along * 0.25, 0.2) : along, 0)
  }
  const move = (e: PointerEvent) => {
    if (!mine(e)) return
    const [x, y] = [e.clientX - clientX, e.clientY - clientY]
    if (!way) {
      if (Math.hypot(x, y) <= SLACK) return
      way = Math.abs(x) > Math.abs(y) ? "along" : "down"
      endLongPress()
      // upwards is nothing
      if (way === "down" && y < 0) return listening.abort()
      swallowClick()
      stride = stage.stride() || window.innerWidth / 2
    }
    // the song ended meanwhile: the covers are on their way to the next one
    if (usePlayerStore.getState().queueIndex !== queueIndex) {
      listening.abort()
      return stage.unpush(0)
    }
    seen = [...seen.filter((s) => e.timeStamp - s.t < 80), { x: e.clientX, y: e.clientY, t: e.timeStamp }]
    push(e)
  }
  const up = (e: PointerEvent) => {
    if (!mine(e)) return
    listening.abort()
    if (!way) return
    const from = seen[0] ?? { x: e.clientX, y: e.clientY, t: e.timeStamp }
    const ms = Math.max(1, e.timeStamp - from.t)
    const [vx, vy] = [(e.clientX - from.x) / ms, (e.clientY - from.y) / ms]
    if (way === "down") {
      stage.unpush(0)
      if (e.clientY - clientY + vy * CARRY > CLOSES) stage.lift(false)
      return
    }
    const along = (clientX - e.clientX - vx * CARRY) / stride
    const to = Math.abs(along) > ENOUGH ? beside(along > 0 ? 1 : -1) : null
    stage.unpush(clamp((-vx * 1000) / stride, 8))
    if (to !== null) usePlayerStore.getState().jumpTo(to)
  }
  const cancel = (e: PointerEvent) => {
    if (!mine(e)) return
    listening.abort()
    if (way) stage.unpush(0)
  }
  window.addEventListener("pointermove", move, on)
  window.addEventListener("pointerup", up, on)
  window.addEventListener("pointercancel", cancel, on)
}
