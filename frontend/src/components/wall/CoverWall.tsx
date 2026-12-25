/* The scrolling wall. The stage draws the covers; over them stand the buttons that can be pressed. */
import { Play } from "lucide-react"
import { Fragment, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import type { Target } from "@/components/menu/types"
import { stage } from "@/night/appStage"
import { Cover } from "@/night/Cover"
import type { CoverSong } from "@/night/covers"
import type { Box } from "@/night/layout"
import { useMakeWay } from "@/components/layout/useMakeWay"
import { useStage } from "@/night/stage"
import { useSongStore } from "@/stores/songStore"
import { SPACE, useCoverWall, type LayOut, type Memory, type WallOf } from "./useCoverWall"
import "@/components/mix/mix.css"
import "./wall.css"

export interface Label {
  /** what a screen reader says of the button */
  action: string
  name: string
  detail: string
}

interface TipContent extends Label {
  x: number
  y: number
  above: boolean
}
interface TipHandle {
  show(content: TipContent): void
  hide(): void
}

/** The small label by the pointer. Its own component, so that hovering renders nothing else. */
function Tip({ ref }: { ref: Ref<TipHandle> }) {
  const [content, setContent] = useState<TipContent | null>(null)
  useImperativeHandle(ref, () => ({ show: setContent, hide: () => setContent(null) }), [])
  if (!content) return null
  const half = 130
  const x = Math.max(half, Math.min(content.x, window.innerWidth - half))
  return (
    <div
      className="mix-tip"
      role="tooltip"
      style={{ transform: `translate(${x}px, ${content.y}px) translate(-50%, ${content.above ? "-100%" : "0"})` }}
    >
      <b>{content.name}</b>
      {content.detail}
    </div>
  )
}

interface PlayHandle {
  show(at: number, box: Box): void
  hide(): void
}

/** A Play button in the corner of the cover under the pointer. Its own component for the same reason. */
function PlayHere({ ref, label, onPlay }: { ref: Ref<PlayHandle>; label: (at: number) => Label; onPlay: (at: number) => void }) {
  const [here, setHere] = useState<{ at: number; box: Box } | null>(null)
  useImperativeHandle(
    ref,
    () => ({ show: (at, box) => setHere((old) => (old?.at === at && old.box === box ? old : { at, box })), hide: () => setHere(null) }),
    [],
  )
  if (!here) return null
  const { at, box } = here
  const name = `Play ${label(at).name}`
  return (
    <button
      key={at}
      className="wall-play btn-go btn-icon"
      data-n={at}
      tabIndex={-1}
      aria-label={name}
      title={name}
      style={{ left: box.x + box.size - 54, top: box.y + box.size - 54 }}
      onClick={(event) => {
        event.stopPropagation()
        onPlay(at)
      }}
    >
      <Play className="h-4 w-4" fill="currentColor" aria-hidden="true" />
    </button>
  )
}

interface PartProps {
  wall: WallOf
  boxes: Box[]
  /** can be a step behind a shorter wall */
  held: number[]
  label: (at: number) => Label
}

const Buttons = memo(function Buttons({ wall, boxes, held, label, menu, tabStop, song }: PartProps & {
  menu: (at: number) => Target
  tabStop: number
  song?: (at: number) => CoverSong
}) {
  return held.map((at) => {
    if (at >= wall.ids.length || at >= boxes.length) return null
    const box = boxes[at]
    const { action, name } = label(at)
    return (
      <Fragment key={wall.ids[at]}>
        <button
          className="mix-hit"
          data-n={at}
          tabIndex={at === tabStop ? 0 : -1}
          aria-label={action}
          style={{ left: box.x, top: box.y, width: box.size, height: box.size }}
        >
          {song && <Cover song={song(at)} large />}
        </button>
        <MoreButton
          className="more-over"
          style={{ left: box.x + box.size - 34, top: box.y + 6 }}
          target={() => menu(at)}
          label={`More for ${name}`}
          tabIndex={at === tabStop ? 0 : -1}
        />
      </Fragment>
    )
  })
})

/** The names under the covers. They stand in a layer of their own that is moved together with the drawn covers: inside
 *  the scroller the browser would move them a frame ahead. */
const Names = memo(function Names({ wall, boxes, held, label }: PartProps) {
  return held.map((at) => {
    if (at >= wall.ids.length || at >= boxes.length) return null
    const box = boxes[at]
    const { name, detail } = label(at)
    return (
      <p key={wall.ids[at]} style={{ left: box.x, top: box.y + box.size + 8, width: box.size }}>
        <b>{name}</b>
        {detail}
      </p>
    )
  })
})

const STEPS: Record<string, (columns: number) => number> = {
  ArrowLeft: () => -1,
  ArrowRight: () => 1,
  ArrowUp: (columns) => -columns,
  ArrowDown: (columns) => columns,
}

const placeOf = (target: EventTarget) => {
  // a cover's dots stand right after it, and count as it
  const on = (target as Element).closest(".more")?.previousElementSibling ?? (target as Element)
  const hit = on.closest<HTMLElement>("[data-n]")
  return hit ? { element: hit, at: Number(hit.dataset.n) } : null
}

const NO_HOVER = { x: -999, y: -999, overWall: false, hover: null, tilt: [0, 0] as [number, number] }

interface WallProps {
  wall: WallOf | null
  /** how many gray covers stand in for a wall that is still on its way */
  gray?: number
  layOut: LayOut
  memory: Memory
  /** nothing answers to the pointer: a menu is open over it */
  quiet?: boolean
  /** the names stand under the covers, instead of beside the pointer */
  named?: boolean
  header: ReactNode
  onHead?: (height: number) => void
  label: (at: number) => Label
  /** the picture where there is no 3D graphics */
  song: (at: number) => CoverSong
  menu: (at: number) => Target
  onPress: (at: number) => void
  /** for a wall where pressing a cover does something else: a Play button on the cover under the pointer */
  onPlay?: (at: number) => void
}

export function CoverWall({ wall, gray = 0, layOut, memory, quiet = false, named = false, header, onHead, label, song, menu, onPress, onPlay }: WallProps) {
  const tip = useRef<TipHandle>(null)
  const names = useRef<HTMLDivElement>(null)
  const play = useRef<PlayHandle>(null)
  const flat = useStage((s) => s.flat)
  const { view, head, frame, layout, held, onScroll, reveal } = useCoverWall(wall, layOut, memory)
  const [focused, setFocused] = useState(0)
  const [rises] = useState(() => stage.groundInSight)
  // Mix's head has its buttons in three rows; a head without buttons has none of these
  useMakeWay(head, [header], ".mix-top, .mix-acts, .mix-filter, .mix-order")
  const wanted = useRef<number | null>(null)
  const scrollToTop = useSongStore((s) => s.scrollToTop)
  const seenTop = useRef(scrollToTop)

  useEffect(() => onHead?.(frame?.head ?? 0), [frame, onHead])
  useEffect(() => {
    if (seenTop.current === scrollToTop) return
    seenTop.current = scrollToTop
    view.current?.scrollTo({ top: 0, behavior: "smooth" })
  }, [scrollToTop, view])
  useEffect(() => {
    const release = () => stage.setPress(null)
    window.addEventListener("pointerup", release)
    window.addEventListener("pointercancel", release)
    return () => {
      window.removeEventListener("pointerup", release)
      window.removeEventListener("pointercancel", release)
      stage.setPointer(NO_HOVER)
      stage.setPress(null)
    }
  }, [])
  useLayoutEffect(() => {
    if (wanted.current === null) return
    const button = view.current?.querySelector<HTMLElement>(`.mix-hit[data-n="${wanted.current}"]`)
    if (button) {
      wanted.current = null
      button.focus({ preventScroll: true })
    }
  })

  const leave = () => {
    tip.current?.hide()
    play.current?.hide()
    stage.setPointer(NO_HOVER)
  }
  // other covers, or other places: what stood by the pointer is not about the cover under it any more
  const shown = useRef(wall)
  useLayoutEffect(() => {
    if (shown.current && shown.current !== wall) leave()
    shown.current = wall
  }, [wall])

  const onPointerMove = (event: React.PointerEvent) => {
    if (event.pointerType === "touch") return
    const overHead = head.current!.contains(event.target as Node)
    const hit = quiet ? null : placeOf(event.target)
    const pointer = { x: event.clientX, y: event.clientY, overWall: !overHead && !quiet }
    if (!hit || !wall || !frame || hit.at >= wall.ids.length) {
      tip.current?.hide()
      play.current?.hide()
      stage.setPointer({ ...pointer, hover: null, tilt: [0, 0] })
      return
    }
    const element = hit.element.classList.contains("mix-hit") ? hit.element : view.current!.querySelector(`.mix-hit[data-n="${hit.at}"]`)!
    const box = element.getBoundingClientRect()
    const tilt: [number, number] = [
      (event.clientX - box.x) / box.width - 0.5,
      (event.clientY - box.y) / box.height - 0.5,
    ]
    stage.setPointer({ ...pointer, hover: wall.ids[hit.at], tilt })
    if (layout) play.current?.show(hit.at, layout.boxes[hit.at])
    if (named) return
    const above = box.bottom + 10 > window.innerHeight - 130
    tip.current?.show({ ...label(hit.at), x: box.x + box.width / 2, y: above ? box.y - 12 : box.bottom + 12, above })
  }

  const onClick = (event: React.MouseEvent) => {
    const hit = placeOf(event.target)
    if (!hit || !wall) return
    setFocused(hit.at)
    onPress(hit.at)
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    const hit = placeOf(event.target)
    const step = STEPS[event.key]
    if (!hit || !step || !layout || event.ctrlKey || event.metaKey || event.altKey) return
    // the arrows are the player's everywhere else
    event.preventDefault()
    event.stopPropagation()
    const to = hit.at + step(layout.cols)
    if (to < 0 || to >= layout.boxes.length) return
    reveal(layout.boxes[to])
    wanted.current = to
    setFocused(to)
  }

  const onFocus = (event: React.FocusEvent) => {
    const hit = placeOf(event.target)
    if (hit && wall && event.target.matches(":focus-visible")) stage.setPointer({ ...NO_HOVER, hover: wall.ids[hit.at] })
  }

  const own = menuProps((on) => {
    const hit = placeOf(on)
    return hit && wall && hit.at < wall.ids.length ? menu(hit.at) : null
  })

  const stand = !wall && gray && frame ? layOut(gray, frame.width, frame.height, frame.head).boxes.filter((box) => box.y < frame.height) : []
  const tabStop = held.includes(focused) ? focused : (held[0] ?? 0)
  return (
    <>
    <div
      ref={view}
      className="mix-wall"
      onScroll={() => {
        tip.current?.hide()
        if (names.current) names.current.style.transform = `translateY(${-view.current!.scrollTop}px)`
        onScroll()
      }}
    >
      <header ref={head} className="mix-head">
        {header}
      </header>
      <div
        className="mix-pad"
        style={
          layout && frame
            ? { height: layout.height, marginTop: SPACE - frame.head }
            : stand.length
              ? { height: frame!.height, marginTop: SPACE - frame!.head, overflow: "hidden" }
              : undefined
        }
        onClick={onClick}
        onContextMenu={(e) => {
          leave()
          own.onContextMenu(e)
        }}
        onKeyDown={(e) => {
          own.onKeyDown(e)
          onKeyDown(e)
        }}
        onPointerMove={(e) => {
          own.onPointerMove(e)
          onPointerMove(e)
        }}
        onPointerUp={own.onPointerUp}
        onPointerCancel={own.onPointerCancel}
        onPointerLeave={leave}
        onPointerDown={(e) => {
          own.onPointerDown(e)
          const hit = placeOf(e.target)
          if (hit && wall) stage.setPress(wall.ids[hit.at])
        }}
        onFocus={onFocus}
        onBlur={leave}
      >
        {stand.map((box, at) => (
          <i key={at} className="wall-gray" aria-hidden="true" style={{ left: box.x, top: box.y, width: box.size, height: box.size }} />
        ))}
        {wall && layout && <Buttons wall={wall} boxes={layout.boxes} held={held} tabStop={tabStop} label={label} menu={menu} song={flat ? song : undefined} />}
        {onPlay && <PlayHere ref={play} label={label} onPlay={onPlay} />}
      </div>
      <Tip ref={tip} />
    </div>
    {named && wall && layout && frame && (
      <div className="wall-names" data-rises={rises || undefined} style={{ top: frame.head }} aria-hidden="true">
        <div ref={names} style={{ top: -frame.head, transform: `translateY(${-memory.read()}px)` }}>
          <Names wall={wall} boxes={layout.boxes} held={held} label={label} />
        </div>
      </div>
    )}
    </>
  )
}
