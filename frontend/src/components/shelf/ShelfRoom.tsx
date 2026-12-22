/* The room that covers take above a page's list. The scene draws them; here they can be pressed, and the scene hears where
   the room is, how far the page has been scrolled over it, and which row is pointed at. */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from "react"
import { menuProps } from "@/components/menu/menuProps"
import type { Target } from "@/components/menu/types"
import { stage } from "@/night/appStage"
import type { SceneFrame } from "@/night/scene"

/** ms a pointer rests on a row before the covers turn to it: passing over a list turns nothing */
const REST = 80
/** covers that can be pressed */
const PRESSABLE = 7

interface RoomProps {
  /** what the cover in front does, for a screen reader */
  label: string
  /** the cover in front was pressed */
  onOpen: () => void
  /** another one was pressed */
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
  const { label, onOpen, front, last, onStep, menu } = props
  const room = useRef<HTMLDivElement>(null)
  const live = useRef(props)
  useLayoutEffect(() => {
    live.current = props
  })

  useEffect(() => {
    const element = room.current!
    const scroller = element.closest<HTMLElement>("[data-scroll-main]")!
    const measure = () => {
      const box = element.getBoundingClientRect()
      stage.setShelfPlace({ x: box.x + box.width / 2, foot: box.bottom + scroller.scrollTop - 18, size: box.height * 0.65 })
    }
    const roll = () => stage.setShelfScroll(scroller.scrollTop)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    roll()
    let rest: ReturnType<typeof setTimeout> | undefined
    const point = (event: Event) => {
      const row = (event.target as Element).closest?.("[data-at]")
      clearTimeout(rest)
      if (!row) return
      rest = setTimeout(() => {
        if (scroller.scrollTop < element.offsetHeight) live.current.onPoint?.(Number(row.getAttribute("data-at")))
      }, REST)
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
      stage.setShelfScroll(0)
    }
  }, [])

  // the buttons go where the scene draws the covers. Styles only: this runs with every frame
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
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
      buttons.current.forEach((button, i) => {
        const spot = spots[i]
        if (!button) return
        button.hidden = !spot
        if (!spot) return
        button.dataset.song = String(spot.index)
        button.title = live.current.nameOf(spot.index)
        button.style.zIndex = String(PRESSABLE - i)
        button.style.width = button.style.height = `${spot.size}px`
        button.style.transform = `translate(${spot.x - spot.size / 2 - box.x}px, ${spot.y - spot.size / 2 - box.y}px)`
      })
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
      <button className="shelf-front" onClick={onOpen} onKeyDown={keys} aria-label={label} />
      {Array.from({ length: PRESSABLE }, (_, i) => (
        <button
          key={i}
          ref={(b) => void (buttons.current[i] = b)}
          className="shelf-cover"
          hidden
          tabIndex={-1}
          aria-hidden="true"
          onClick={(event) => {
            const to = Number(event.currentTarget.dataset.song)
            if (to === live.current.front) onOpen()
            else live.current.onCover(to)
          }}
        />
      ))}
    </div>
  )
}
