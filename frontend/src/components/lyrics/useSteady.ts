import { useEffect, useLayoutEffect, useRef, type RefObject } from "react"

/** How far the line at the top of the view has moved by what came in above it. */
export function shiftAt(before: readonly number[], after: readonly number[], top: number): number {
  if (before.length !== after.length) return 0
  const line = before.findLastIndex((t) => t <= top)
  return line < 0 ? 0 : after[line] - before[line]
}

/** Where the view stood before its lines changed: one that got too short for it has been pushed up already. */
export const stoodAt = (view: Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">, last: number) =>
  view.scrollTop >= view.scrollHeight - view.clientHeight - 1 ? Math.max(view.scrollTop, last) : view.scrollTop

/** Before the next picture is drawn after something of `grown` came under the same lines, or went: calls `settle` with
    where the view has to stand for the line at its top not to move. The box must be positioned; `which` finds its lines. */
export function useSteady(
  box: RefObject<HTMLElement | null>, which: string, lines: unknown, grown: readonly unknown[],
  settle: (view: HTMLElement, top: number) => void = (view, top) => void (view.scrollTop = top),
) {
  const tops = useRef<number[]>([])
  const at = useRef(0)
  const seen = useRef({ lines, grown })
  const measure = useRef((view: HTMLElement) => {
    tops.current = Array.from(view.querySelectorAll<HTMLElement>(which), (line) => line.offsetTop)
  })

  useEffect(() => {
    const view = box.current
    if (!view) return
    const scrolled = () => void (at.current = view.scrollTop)
    view.addEventListener("scroll", scrolled, { passive: true })
    // another width breaks the lines anew
    const width = new ResizeObserver(() => measure.current(view))
    width.observe(view)
    return () => {
      view.removeEventListener("scroll", scrolled)
      width.disconnect()
    }
  }, [box])

  // after every render: whatever else changed the lines must not be taken for what came in
  useLayoutEffect(() => {
    const view = box.current
    if (!view) return
    const before = tops.current
    const last = seen.current
    seen.current = { lines, grown }
    measure.current(view)
    if (last.lines !== lines || last.grown.every((g, i) => g === grown[i])) return
    const top = stoodAt(view, at.current)
    settle(view, top + shiftAt(before, tops.current, top))
  })
}
