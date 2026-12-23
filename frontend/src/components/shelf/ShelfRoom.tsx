/* The room that covers take above a page's list, and that stays, smaller, when the list is scrolled. The scene draws the
   covers; here they can be pressed, and the scene hears where the room is, how far the page has been scrolled over it,
   and which row is pointed at. */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react"
import { createPortal } from "react-dom"
import { menuProps } from "@/components/menu/menuProps"
import type { Target } from "@/components/menu/types"
import { stage } from "@/night/appStage"
import type { SceneFrame } from "@/night/scene"
import { GROUND, STANDS } from "@/night/shelf"

/** ms a pointer rests on a row before the covers turn to it: passing over a list turns nothing */
const REST = 80
/** covers that can be pressed */
const PRESSABLE = 7

interface RoomProps {
  /** what the cover in front does, for a screen reader */
  label: string
  /** a cover was pressed */
  onCover: (index: number) => void
  nameOf: (index: number) => string
  menu: (index: number) => Target | null
  /** the index in front */
  front: number
  last: number
  /** an arrow key, Home or End on the front cover */
  onStep: (to: number) => void
  /** the pointer or the focus rests on a row of the list */
  onPoint?: (row: number) => void
}

export function ShelfRoom(props: RoomProps) {
  const { label, front, last, onStep, onCover, menu } = props
  const room = useRef<HTMLDivElement>(null)
  const live = useRef(props)
  useLayoutEffect(() => {
    live.current = props
  })

  useEffect(() => {
    const element = room.current!
    const scroller = element.closest<HTMLElement>("[data-scroll-main]")!
    const root = document.documentElement
    // the room sticks with its top above the window: this far the page scrolls before the room is as small as it gets
    let stretch = 0
    let tall = 0
    const roll = () => {
      stage.setShelfScroll(Math.min(scroller.scrollTop, stretch))
      // rows are about to reach the room: from here the canvas lies over them
      root.toggleAttribute("data-stage-stuck", tall > 0 && scroller.scrollTop >= stretch)
      root.toggleAttribute("data-under", tall === 0 && scroller.scrollTop > 0)
    }
    const measure = () => {
      tall = element.offsetHeight
      stretch = Math.max(0, -parseFloat(getComputedStyle(element).top) || 0)
      const box = element.getBoundingClientRect()
      // where its lower edge is before any scrolling
      const bottom = box.bottom + Math.min(scroller.scrollTop, stretch)
      stage.setShelfPlace({ x: box.x + box.width / 2, foot: bottom - tall * GROUND, size: tall * STANDS, left: scroller.getBoundingClientRect().x })
      root.toggleAttribute("data-stage", tall > 0)
      roll()
    }
    root.setAttribute("data-shelf", "")
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    observer.observe(scroller)
    measure()
    let rest: ReturnType<typeof setTimeout> | undefined
    const point = (event: Event) => {
      const row = (event.target as Element).closest?.("[data-at]")
      clearTimeout(rest)
      if (row) rest = setTimeout(() => live.current.onPoint?.(Number(row.getAttribute("data-at"))), REST)
    }
    const leave = () => clearTimeout(rest)
    scroller.addEventListener("scroll", roll, { passive: true })
    scroller.addEventListener("pointerover", point)
    scroller.addEventListener("focusin", point)
    scroller.addEventListener("pointerleave", leave)
    return () => {
      leave()
      observer.disconnect()
      scroller.removeEventListener("scroll", roll)
      scroller.removeEventListener("pointerover", point)
      scroller.removeEventListener("focusin", point)
      scroller.removeEventListener("pointerleave", leave)
      for (const name of ["data-shelf", "data-stage", "data-stage-stuck", "data-under"]) root.removeAttribute(name)
      stage.setShelfScroll(0)
    }
  }, [])

  // The buttons go where the scene draws the covers, and the name and the focus ring with them. They are outside the
  // page, over the canvas. Styles only: this runs with every frame
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const first = useRef<HTMLButtonElement>(null)
  const ring = useRef<HTMLDivElement>(null)
  const name = useRef<HTMLSpanElement>(null)
  /** the button that is pointed at or holds the focus */
  const marked = useRef<HTMLButtonElement | null>(null)

  const show = () => {
    const button = marked.current
    const element = ring.current!
    element.hidden = !button || button.hidden
    if (element.hidden) return
    const box = button!.getBoundingClientRect()
    element.style.width = element.style.height = `${box.width}px`
    element.style.transform = `translate(${box.x}px, ${box.y}px)`
    element.toggleAttribute("data-keys", button!.matches(":focus-visible"))
    name.current!.textContent = live.current.nameOf(Number(button!.dataset.song ?? live.current.front))
  }
  const mark = (button: HTMLButtonElement | null) => {
    marked.current = button
    show()
  }
  // turned by the keys: another song is under the ring
  useEffect(() => {
    if (marked.current) show()
  })

  useEffect(() => {
    let shown = ""
    return stage.onFrame(({ shelf }: SceneFrame) => {
      const element = room.current
      if (!element) return
      const spots = shelf.slice(-PRESSABLE).reverse()
      const now = spots.map((s) => `${s.index} ${s.x.toFixed()} ${s.y.toFixed()}`).join()
      if (now === shown) return
      shown = now
      const box = element.getBoundingClientRect()
      const put = (button: HTMLButtonElement | null, spot: (typeof spots)[number] | undefined) => {
        if (!button || !spot) return
        button.dataset.song = String(spot.index)
        button.style.width = button.style.height = `${spot.size}px`
        button.style.transform = `translate(${spot.x - spot.size / 2 - box.x}px, ${spot.y - spot.size / 2 - box.y}px)`
      }
      buttons.current.forEach((button, i) => {
        if (!button) return
        button.hidden = !spots[i]
        button.style.zIndex = String(PRESSABLE - i)
        put(button, spots[i])
      })
      put(first.current, spots.find((s) => s.away < 0.5))
      if (marked.current) show()
    })
  }, [])

  const keys = (event: KeyboardEvent) => {
    const to = { ArrowLeft: front - 1, ArrowUp: front - 1, ArrowRight: front + 1, ArrowDown: front + 1, Home: 0, End: last }[event.key]
    if (to === undefined) return
    event.preventDefault()
    event.stopPropagation()
    onStep(Math.max(0, Math.min(last, to)))
  }

  return (
    <div
      className="shelf-room"
      ref={room}
      {...menuProps((on) => (on.matches("button") ? menu(Number(on.getAttribute("data-song") ?? front)) : null))}
    >
      <button
        ref={first}
        className="shelf-front"
        onClick={() => onCover(front)}
        onKeyDown={keys}
        onFocus={(e) => mark(e.currentTarget)}
        onBlur={() => mark(null)}
        onPointerEnter={(e) => mark(e.currentTarget)}
        onPointerLeave={() => mark(null)}
        aria-label={label}
      />
      {Array.from({ length: PRESSABLE }, (_, i) => (
        <button
          key={i}
          ref={(b) => void (buttons.current[i] = b)}
          className="shelf-cover"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onClick={(e) => onCover(Number(e.currentTarget.dataset.song))}
          onPointerEnter={(e) => mark(e.currentTarget)}
          onPointerLeave={() => mark(null)}
        />
      ))}
      {createPortal(
        <div ref={ring} className="shelf-ring" hidden aria-hidden="true">
          <span ref={name} />
        </div>,
        document.body,
      )}
    </div>
  )
}
