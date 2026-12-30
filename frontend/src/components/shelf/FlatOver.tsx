/* The sky over the rows that pass under the head of a page without covers. */
import { useEffect, useRef } from "react"
import { overRows } from "./overRows"

export function FlatOver() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const scroller = canvas.current!.closest<HTMLElement>("[data-scroll-main]")
    const head = scroller?.querySelector(".flat-head")
    if (!scroller || !head) return
    let pad = 0
    let tall: number | null = 0
    const over = overRows(canvas.current!, scroller, () => ({ pad, tall }))
    const measure = () => {
      pad = parseFloat(getComputedStyle(scroller).paddingTop || "0")
      const top = parseFloat(getComputedStyle(head).top)
      tall = Number.isNaN(top) ? null : top
      over.roll()
    }
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    observer.observe(head)
    measure()
    return () => {
      observer.disconnect()
      over.off()
    }
  }, [])
  return (
    <div className="shelf-over" aria-hidden="true">
      <canvas ref={canvas} />
    </div>
  )
}
