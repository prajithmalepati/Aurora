/* One change of page. The old page fades where it is; the new one is put where it was left, and only then comes up. A
   press can be taken back halfway. */
import { memo, useLayoutEffect, useRef, type ReactNode } from "react"
import { prefersStill } from "@/lib/prefersStill"
import { GOES, scroller } from "./useShownView"

/** ms a new page is held back at most while it waits for what it shows */
const HELD = 300

/** What a page showed when it was asked to go: the stores may have moved on to the next one's songs. */
const Held = memo(
  function Held({ children }: { hold: boolean; children: ReactNode }) {
    return children
  },
  (_, next) => next.hold,
)

/** One page. `scroll` is where it was left. */
export function Page({ leaving, scroll = 0, children }: { leaving: boolean; scroll?: number; children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null)
  const entered = useRef(false)
  const wanted = useRef(scroll)

  useLayoutEffect(() => {
    const element = page.current!
    const seen = Number(getComputedStyle(element).opacity || 1)
    element.getAnimations?.().forEach((a) => a.cancel())
    element.style.opacity = "0"
    if (leaving) {
      element.animate?.([{ opacity: seen }, { opacity: 0 }], { duration: GOES, easing: "ease-out" })
      return
    }
    const back = entered.current
    const view = scroller()
    const place = () => {
      if (!back && view && view.scrollTop !== wanted.current) view.scrollTop = wanted.current
    }
    const come = () => {
      entered.current = true
      element.style.opacity = ""
      const still = prefersStill()
      // a wall does not rise: its covers are drawn behind the page and would not come along, and even a transform that
      // ends at none would take its height away while it runs
      const rises = !back && !still && !element.querySelector(":scope > .mix")
      element.animate?.(
        [
          { opacity: back ? seen : 0, ...(rises && { transform: "translateY(10px)" }) },
          { opacity: 1, ...(rises && { transform: "none" }) },
        ],
        { duration: still ? 120 : 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
      )
    }
    if (back) return come()
    const since = performance.now()
    let frame = 0
    // a list takes its height, and songs their rows, a frame or a few after the page is there
    const wait = () => {
      place()
      const short = !!view && view.scrollTop < wanted.current - 1
      const waiting = short || element.querySelector('[data-slot="skeleton"], [data-waiting]')
      if (waiting && performance.now() - since < HELD) frame = requestAnimationFrame(wait)
      else come()
    }
    place()
    frame = requestAnimationFrame(wait)
    return () => cancelAnimationFrame(frame)
  }, [leaving])

  return (
    <div ref={page} inert={leaving}>
      <Held hold={leaving}>{children}</Held>
    </div>
  )
}
