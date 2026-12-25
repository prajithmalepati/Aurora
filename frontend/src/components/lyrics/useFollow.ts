import { useEffect, useRef, type FocusEvent, type KeyboardEvent, type PointerEvent, type RefObject } from "react"
import { useSteady } from "./useSteady"

/** A scroll by hand is left alone this long. */
export const HOLD_MS = 4000
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"])

/** Where the list stands when the line's middle is `at` of the way down it. */
export const followTop = (line: { offsetTop: number; offsetHeight: number }, height: number, at: number) =>
  Math.max(0, line.offsetTop + line.offsetHeight / 2 - height * at)

/** Keeps something from being done until `ms` after the last hold, then does it. */
export function holder(ms: number, then: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  const release = () => {
    clearTimeout(timer)
    timer = undefined
  }
  return {
    hold() {
      release()
      timer = setTimeout(() => {
        timer = undefined
        then()
      }, ms)
    },
    release,
    held: () => timer !== undefined,
  }
}

/** Keeps the sung line in place in a scrolling list of lines, unless it was scrolled by hand just now.
    The box must be positioned: its buttons are the lines. `grown`: what came under them since. */
export function useFollow(box: RefObject<HTMLElement | null>, active: number, lines: readonly unknown[], at: number, grown?: unknown) {
  const line = useRef(active)
  const shown = useRef<readonly unknown[]>(null)
  const follow = useRef((smooth: boolean) => {
    const view = box.current
    const to = view?.querySelectorAll("button")[Math.max(0, line.current)]
    if (!view || !to) return
    const still = !smooth || window.matchMedia("(prefers-reduced-motion: reduce)").matches
    view.scrollTo({ top: followTop(to, view.clientHeight, at), behavior: still ? "auto" : "smooth" })
  })
  const hand = useRef<ReturnType<typeof holder>>(null)
  hand.current ??= holder(HOLD_MS, () => follow.current(true))
  useEffect(() => () => hand.current?.release(), [])

  useEffect(() => {
    line.current = active
    const fresh = shown.current !== lines
    shown.current = lines
    if (fresh) hand.current?.release()
    if (!hand.current?.held()) follow.current(!fresh)
  }, [active, lines])

  useSteady(box, "button", lines, grown, (view, shift) => {
    if (hand.current?.held()) view.scrollTop += shift
    else follow.current(false)
  })

  const hold = () => hand.current?.hold()
  return {
    release: () => hand.current?.release(),
    scrolledByHand: {
      onWheel: hold,
      onTouchMove: hold,
      onKeyDown: (e: KeyboardEvent) => SCROLL_KEYS.has(e.key) && hold(),
      // the scroll bar
      onPointerDown: (e: PointerEvent) => e.target === e.currentTarget && hold(),
      // reaching a line by keyboard scrolls to it
      onFocus: (e: FocusEvent) => e.target.matches(":focus-visible") && hold(),
    },
  }
}
