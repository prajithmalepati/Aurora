import { useLayoutEffect, useState } from "react"

/** Below this window width a list shows every chosen column and scrolls sideways. */
const PHONE = 640

/** The width the columns must fit into, measured on the element given the ref; null until then, and on a phone. */
export function useListWidth() {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!element) return
    const measure = () => setWidth(window.innerWidth < PHONE ? null : element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width] as const
}
