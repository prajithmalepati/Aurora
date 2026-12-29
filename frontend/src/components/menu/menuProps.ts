/* What a thing needs to have a menu: right-click, the Menu key or Shift+F10, and a long press. */
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react"
import { isMenuKey } from "./keys"
import { itemsFor } from "./items"
import { openMenu } from "@/stores/menuStore"
import type { Target } from "@/lib/menuTarget"

export const LONG_PRESS_MS = 500
const SLACK = 10

/** Fields keep the system's own menu. */
const isField = (el: EventTarget) => {
  const e = el as { tagName?: string; isContentEditable?: boolean; type?: string }
  if (e.isContentEditable || e.tagName === "TEXTAREA") return true
  return e.tagName === "INPUT" && !["checkbox", "radio", "range", "button"].includes(e.type ?? "")
}

let press: { timer: ReturnType<typeof setTimeout>; x: number; y: number } | null = null
let pressedAt = 0

function release() {
  if (press) clearTimeout(press.timer)
  press = null
}

/** The press has become something else, and opens no menu. */
export const endLongPress = release

/** The click that follows a long press, or a drag, is not one. Gives what lets clicks through again before that. */
export function swallowClick() {
  if (typeof window === "undefined") return
  const stop = (e: Event) => {
    e.stopPropagation()
    e.preventDefault()
  }
  window.addEventListener("click", stop, { capture: true, once: true })
  const through = () => window.removeEventListener("click", stop, { capture: true })
  const over = () => setTimeout(through, 50)
  for (const end of ["pointerup", "pointercancel"]) window.addEventListener(end, over, { once: true })
  return through
}

/** `target` gets the element the event happened on; null or nothing to offer leaves the event alone. */
export function menuProps(target: (on: Element) => Target | null) {
  const wanted = (on: EventTarget) => {
    if (isField(on)) return null
    const t = target(on as Element)
    return t && itemsFor(t).length ? t : null
  }
  return {
    onContextMenu(e: MouseEvent) {
      const t = wanted(e.target)
      if (!t) return
      e.preventDefault()
      e.stopPropagation()
      release()
      // the browser's own long press, after ours
      if (Date.now() - pressedAt < 1000) return
      // no point: the browser made this one from the keyboard
      const keyboard = e.clientX === 0 && e.clientY === 0
      openMenu(keyboard ? (e.target as Element) : { x: e.clientX, y: e.clientY }, t, {
        keyboard,
        mark: e.currentTarget,
      })
    },
    onKeyDown(e: KeyboardEvent) {
      if (!isMenuKey(e)) return
      const t = wanted(e.target)
      if (!t) return
      e.preventDefault()
      e.stopPropagation()
      openMenu(e.target as Element, t, { keyboard: true, mark: e.currentTarget })
    },
    onPointerDown(e: PointerEvent) {
      if (e.pointerType !== "touch") return
      release()
      const t = wanted(e.target)
      if (!t) return
      e.stopPropagation()
      const { clientX: x, clientY: y, currentTarget: mark } = e
      press = {
        x,
        y,
        timer: setTimeout(() => {
          press = null
          pressedAt = Date.now()
          swallowClick()
          openMenu({ x, y }, t, { mark })
        }, LONG_PRESS_MS),
      }
    },
    onPointerMove(e: PointerEvent) {
      if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > SLACK) release()
    },
    onPointerUp: release,
    onPointerCancel: release,
  }
}
