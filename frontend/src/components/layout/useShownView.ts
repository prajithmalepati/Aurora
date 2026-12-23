/* Which page is on screen: the one asked for, once the old one has had the time to go. React draws it in slices, so that
   the sky goes on meanwhile, and of several quick presses only the last page is drawn. */
import { startTransition, useEffect, useLayoutEffect, useRef, useState } from "react"

/** ms the old page takes to go */
export const GOES = 90

export const scroller = () => document.querySelector<HTMLElement>("[data-scroll-main]")

/** The page on screen: the one asked for, once the old one has gone. `keep` hears how far the old one was scrolled. */
export function useShownView<V>(view: V, keyOf: (view: V) => string, keep: (key: string, scroll: number) => void) {
  const [shown, setShown] = useState(view)
  const leaving = keyOf(view) !== keyOf(shown)
  const live = useRef({ keyOf, keep })
  useLayoutEffect(() => {
    live.current = { keyOf, keep }
  })
  useEffect(() => {
    if (view === shown) return
    const { keyOf, keep } = live.current
    if (keyOf(view) === keyOf(shown)) return startTransition(() => setShown(view))
    const gone = setTimeout(() => {
      keep(keyOf(shown), scroller()?.scrollTop ?? 0)
      startTransition(() => setShown(view))
    }, GOES)
    return () => clearTimeout(gone)
  }, [view, shown])
  return { shown, leaving }
}
