/* The one place that says "this is a phone": a screen that is touched and narrower than the app's smallest window.
   Styles hang on `html[data-phone]` (phone.css), components ask `usePhone`. */
import { useSyncExternalStore } from "react"

// a large phone on its side is wider than that, and still a phone: on Android the height of its screen says so
const LYING = typeof navigator !== "undefined" && /Android/.test(navigator.userAgent) ? ", (pointer: coarse) and (max-device-height: 500px)" : ""
export const PHONE_QUERY = `(pointer: coarse) and (max-width: 959px)${LYING}`
export const UPRIGHT_QUERY = "(orientation: portrait)"
const TOUCH_QUERY = "(pointer: coarse)"

/** Held upright, or lying on its side. */
export type PhoneShape = "tall" | "wide"

const media = (query: string) => (typeof window === "undefined" ? undefined : window.matchMedia?.(query))

/** A finger, not a mouse: a field that takes the focus brings a keyboard over the page. */
export const touched = () => !!media(TOUCH_QUERY)?.matches

/** Calls `changed` when the window has another size. A keyboard on the screen takes only height, and belongs to the
 *  field someone types in: that is none. */
export function onNewSize(changed: () => void): () => void {
  let width = window.innerWidth
  const resized = () => {
    const keyboard = touched() && window.innerWidth === width
    width = window.innerWidth
    if (!keyboard) changed()
  }
  window.addEventListener("resize", resized)
  return () => window.removeEventListener("resize", resized)
}

export function phoneShape(): PhoneShape | null {
  if (!media(PHONE_QUERY)?.matches) return null
  return media(UPRIGHT_QUERY)?.matches ? "tall" : "wide"
}

function subscribe(changed: () => void) {
  const queries = [media(PHONE_QUERY), media(UPRIGHT_QUERY)]
  queries.forEach((q) => q?.addEventListener("change", changed))
  return () => queries.forEach((q) => q?.removeEventListener("change", changed))
}

export function usePhone(): PhoneShape | null {
  return useSyncExternalStore(subscribe, phoneShape, () => null)
}

/** Keep the page marked with the shape it has. */
export function markPhone(root: Element): () => void {
  const mark = () => {
    const shape = phoneShape()
    if (shape) root.setAttribute("data-phone", shape)
    else root.removeAttribute("data-phone")
  }
  mark()
  return subscribe(mark)
}
