import { useLayoutEffect, useRef, type RefObject } from "react"

/** How far the line at the top of the view has moved by what came in above it. */
export function shiftAt(before: readonly number[], after: readonly number[], top: number): number {
  if (before.length !== after.length) return 0
  const line = before.findLastIndex((t) => t <= top)
  return line < 0 ? 0 : after[line] - before[line]
}

/** Before the next picture is drawn after `grown` came under some of the lines: calls `settle` with how far the line at
    the top has moved. The box must be positioned; `which` finds its lines. */
export function useSteady(
  box: RefObject<HTMLElement | null>, which: string, lines: unknown, grown: unknown,
  settle: (view: HTMLElement, shift: number) => void = (view, shift) => void (view.scrollTop += shift),
) {
  const tops = useRef<number[]>([])
  const seen = useRef(grown)
  const last = useRef(settle)
  useLayoutEffect(() => {
    last.current = settle
  })
  useLayoutEffect(() => {
    const view = box.current
    if (!view) return
    const before = tops.current
    tops.current = Array.from(view.querySelectorAll<HTMLElement>(which), (line) => line.offsetTop)
    if (seen.current === grown) return
    seen.current = grown
    last.current(view, shiftAt(before, tops.current, view.scrollTop))
  }, [box, which, lines, grown])
}
