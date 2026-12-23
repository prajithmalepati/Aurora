import { useLayoutEffect, type RefObject } from "react"

/** Tell where this element begins, in px from the top of the box it stands in, now and whenever that changes. */
export function useTop(element: RefObject<HTMLElement | null>, tell: (top: number) => void): void {
  useLayoutEffect(() => {
    const at = element.current
    if (!at) return
    // the layout, not the picture: moving in and out must not count
    const measure = () => tell(at.offsetTop)
    const observer = new ResizeObserver(measure)
    observer.observe(at)
    window.addEventListener("resize", measure)
    measure()
    return () => {
      observer.disconnect()
      window.removeEventListener("resize", measure)
    }
  }, [element, tell])
}
