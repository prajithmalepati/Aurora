/* What moves a cover of the song page to another place in the queue: the pointer, or Alt with an arrow. On a phone a
   finger there changes the song (swipeSong.ts), and the queue is put in order in its own list. */
import type { KeyboardEvent as KeyPress, PointerEvent as Press } from "react"
import { endLongPress, swallowClick } from "@/components/menu/menuProps"
import { stage } from "@/night/appStage"
import { keyLanding } from "@/night/carry"
import { phoneShape } from "@/lib/phone"
import { usePlayerStore } from "@/stores/playerStore"

/** px a press may move and still be a click */
const SLACK = 8

/** A press on the cover at `at`: moved, it takes the cover along until it ends. Listened for on the window, because
 *  the cover's button may leave the page meanwhile. */
export function pressCover(press: Press<HTMLElement>, at: number): void {
  if (press.button !== 0 || !press.isPrimary || (press.pointerType === "touch" && phoneShape())) return
  const { pointerId, clientX, clientY, currentTarget: cover } = press
  const listening = new AbortController()
  const on = { capture: true, signal: listening.signal }
  let taken = false
  const mine = (e: PointerEvent) => e.pointerId === pointerId

  const move = (e: PointerEvent) => {
    if (!mine(e)) return
    if (taken) return stage.carry(e.clientX, e.clientY)
    if (Math.hypot(e.clientX - clientX, e.clientY - clientY) <= SLACK) return
    if (!stage.take(at, e.clientX, e.clientY)) return listening.abort()
    taken = true
    endLongPress()
    swallowClick()
    if (cover.isConnected) cover.setPointerCapture(pointerId)
  }
  const up = (e: PointerEvent) => {
    if (!mine(e)) return
    listening.abort()
    const way = taken && stage.letGo()
    if (way && way.from !== way.to) usePlayerStore.getState().reorderQueue(way.from, way.to)
  }
  const cancel = (e: PointerEvent) => {
    if (!mine(e)) return
    listening.abort()
    if (taken) stage.putBack()
  }
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || !taken) return
    // this press of Escape is the cover's, not the page's
    e.preventDefault()
    e.stopPropagation()
    listening.abort()
    stage.putBack()
  }
  window.addEventListener("pointermove", move, on)
  window.addEventListener("pointerup", up, on)
  window.addEventListener("pointercancel", cancel, on)
  window.addEventListener("keydown", key, on)
}

/** Alt+Left and Alt+Right move the cover at `at`, which stands `place` places from the current one, by one place. */
export function moveCover(press: KeyPress, at: number, place: number): void {
  if (!press.altKey || (press.key !== "ArrowLeft" && press.key !== "ArrowRight")) return
  press.preventDefault()
  press.stopPropagation()
  const { queue, queueIndex, repeatMode, reorderQueue } = usePlayerStore.getState()
  const loop = repeatMode === "all" && queue.length > 1
  const to = keyLanding(queue.length, queueIndex, at, place, press.key === "ArrowLeft" ? -1 : 1, loop)
  if (to === null) return
  reorderQueue(at, to)
  // the button there shows the cover now: the focus goes with it
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-cover-at="${to}"]`)?.focus({ preventScroll: true }))
}
