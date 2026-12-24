/* The one place that says "this is a phone": a screen that is touched and narrower than the app's smallest window.
   Styles hang on `html[data-phone]` (phone.css), components ask `usePhone`. */
import { useSyncExternalStore } from "react"

export const PHONE_QUERY = "(pointer: coarse) and (max-width: 959px)"
export const UPRIGHT_QUERY = "(orientation: portrait)"

/** Held upright, or lying on its side. */
export type PhoneShape = "tall" | "wide"

const media = (query: string) => (typeof window === "undefined" ? undefined : window.matchMedia?.(query))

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
