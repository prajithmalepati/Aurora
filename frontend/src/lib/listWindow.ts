/* Long lists draw only the rows near the view. The view itself scrolls them, so a list starts some way down
   its scroller: `[data-scroll-main]`, or a panel's `[data-scroll-box]`. */
import { useEffect, useState } from "react"
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual"

interface Drawn {
  start: number
  end: number
  index: number
}

/** Heights of the empty room before and after the drawn rows. `margin` is where the list starts. */
export function spacers(drawn: Drawn[], total: number, margin: number): { before: number; after: number } {
  if (drawn.length === 0) return { before: 0, after: 0 }
  return { before: drawn[0].start - margin, after: total - (drawn[drawn.length - 1].end - margin) }
}

/** What of a scroller can be seen: `covered` px at its top lie under heads that stay. */
interface View {
  top: number
  height: number
  covered: number
}

/** Where to scroll so that a row stands in the middle of what can be seen. */
export const middleOf = (row: { start: number; end: number }, { height, covered }: Omit<View, "top">) =>
  Math.max(0, (row.start + row.end - height - covered) / 2)

/** Where to scroll so that a row stands in the middle of what can be seen; null when it can be seen already. */
export function bringIn(row: { start: number; end: number }, { top, height, covered }: View): number | null {
  if (row.start >= top + covered && row.end <= top + height) return null
  return middleOf(row, { height, covered })
}

interface ListWindowOptions {
  count: number
  estimateSize: (index: number) => number
  getItemKey: (index: number) => number | string
  overscan?: number
  /** Stays drawn wherever it is: the row being dragged. */
  keep?: number
}

export function useListWindow({ count, estimateSize, getItemKey, overscan = 10, keep = -1 }: ListWindowOptions) {
  /** Put on the element the rows start in. */
  const [anchor, start] = useState<HTMLElement | null>(null)
  const scroller = anchor?.closest<HTMLElement>("[data-scroll-main], [data-scroll-box]") ?? null
  const [margin, setMargin] = useState(0)

  // what stands above the list changes its height (search results, chips): the content's size tells
  useEffect(() => {
    if (!anchor || !scroller?.firstElementChild) return
    const measure = () =>
      setMargin(Math.round(anchor.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop))
    const observer = new ResizeObserver(measure)
    observer.observe(scroller.firstElementChild)
    observer.observe(anchor)
    return () => observer.disconnect()
  }, [anchor, scroller])

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual hands out live functions; we do not build with React Compiler
  const virtualizer = useVirtualizer({
    count,
    getScrollElement: () => scroller,
    // taking over the scroller must not move it
    initialOffset: () => scroller?.scrollTop ?? 0,
    estimateSize,
    getItemKey,
    overscan,
    scrollMargin: margin,
    rangeExtractor: (range: Range) => {
      const drawn = defaultRangeExtractor(range)
      if (keep < 0 || keep >= range.count || drawn.includes(keep)) return drawn
      return [...drawn, keep].sort((a, b) => a - b)
    },
  })
  const items = virtualizer.getVirtualItems()

  return { start, anchor, scroller, virtualizer, items, ...spacers(items, virtualizer.getTotalSize(), margin) }
}
