/* The scrolling wall. The stage draws the covers; over them stand the buttons that can be pressed. */
import { Fragment, memo, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react"
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { coverTarget } from "@/components/menu/coverTarget"
import type { LibraryIndex } from "@/mix/index"
import type { Wall as MixWall } from "@/mix/model"
import { coverSongOf, labelOf, type Label } from "@/mix/wall"
import { stage } from "@/night/appStage"
import { Cover } from "@/night/Cover"
import type { Box } from "@/night/layout"
import { useStage } from "@/night/stage"
import { usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import { dockHeight, useWall } from "./useWall"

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

interface ButtonsProps {
  index: LibraryIndex
  wall: MixWall
  boxes: Box[]
  held: number[]
  tabStop: number
  flat: boolean
}

const Buttons = memo(function Buttons({ index, wall, boxes, held, tabStop, flat }: ButtonsProps) {
  return held.map((at) => {
    // the list of held covers can be a step behind a shorter wall
    if (at >= wall.covers.length || at >= boxes.length) return null
    const box = boxes[at]
    const label = labelOf(index, wall, at)
    return (
      <Fragment key={index.coverKey[wall.covers[at]]}>
        <button
          className="mix-hit"
          data-n={at}
          tabIndex={at === tabStop ? 0 : -1}
          aria-label={label.action}
          style={{ left: box.x, top: box.y, width: box.size, height: box.size }}
        >
          {flat && <Cover song={coverSongOf(index, wall.covers[at])} />}
        </button>
        <MoreButton
          className="more-over"
          style={{ left: box.x + box.size - 34, top: box.y + 6 }}
          target={() => coverTarget(index, wall, at)}
          label={`More for ${label.name}`}
          tabIndex={at === tabStop ? 0 : -1}
        />
      </Fragment>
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
  index: LibraryIndex | null
  wall: MixWall | null
  menuOpen: boolean
  header: ReactNode
  onHead: (height: number) => void
  /** play the mix from this place in `wall.songs` */
  onPlay: (from: number) => void
}

export function Wall({ index, wall, menuOpen, header, onHead, onPlay }: WallProps) {
  const tip = useRef<TipHandle>(null)
  const flat = useStage((s) => s.flat)
  const { view, head, frame, layout, ids, held, onScroll, reveal } = useWall(index, wall)
  const [focused, setFocused] = useState(0)
  const wanted = useRef<number | null>(null)
  const scrollToTop = useSongStore((s) => s.scrollToTop)
  const seenTop = useRef(scrollToTop)

  useEffect(() => onHead(frame?.head ?? 0), [frame, onHead])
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
    const button = view.current?.querySelector<HTMLElement>(`[data-n="${wanted.current}"]`)
    if (button) {
      wanted.current = null
      button.focus({ preventScroll: true })
    }
  })

  const leave = () => {
    tip.current?.hide()
    stage.setPointer(NO_HOVER)
  }

  const onPointerMove = (event: React.PointerEvent) => {
    if (event.pointerType === "touch") return
    const overHead = head.current!.contains(event.target as Node)
    const hit = menuOpen ? null : placeOf(event.target)
    const pointer = { x: event.clientX, y: event.clientY, overWall: !overHead && !menuOpen }
    if (!hit || !index || !wall || !frame || hit.at >= wall.covers.length) {
      tip.current?.hide()
      stage.setPointer({ ...pointer, hover: null, tilt: [0, 0] })
      return
    }
    const box = hit.element.getBoundingClientRect()
    const tilt: [number, number] = [
      (event.clientX - box.x) / box.width - 0.5,
      (event.clientY - box.y) / box.height - 0.5,
    ]
    stage.setPointer({ ...pointer, hover: ids[hit.at], tilt })
    const above = box.bottom + 10 > window.innerHeight - 130
    tip.current?.show({ ...labelOf(index, wall, hit.at), x: box.x + box.width / 2, y: above ? box.y - 12 : box.bottom + 12, above })
  }

  const onClick = (event: React.MouseEvent) => {
    const hit = placeOf(event.target)
    if (!hit || !index || !wall) return
    setFocused(hit.at)
    const from = wall.starts[hit.at]
    const player = usePlayerStore.getState()
    if (player.currentSong?.id === index.columns.id[wall.songs[from]]) player.togglePlay()
    else onPlay(from)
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
    if (hit && event.target.matches(":focus-visible")) stage.setPointer({ ...NO_HOVER, hover: ids[hit.at] })
  }

  const menu = menuProps((on) => {
    const hit = placeOf(on)
    return hit && index && wall && hit.at < wall.covers.length ? coverTarget(index, wall, hit.at) : null
  })

  const tabStop = held.includes(focused) ? focused : (held[0] ?? 0)
  return (
    <div
      ref={view}
      className="mix-wall"
      onScroll={() => {
        tip.current?.hide()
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
            ? { height: layout.height + Math.max(0, dockHeight() - 110), marginTop: -frame.head }
            : undefined
        }
        onClick={onClick}
        onContextMenu={(e) => {
          leave()
          menu.onContextMenu(e)
        }}
        onKeyDown={(e) => {
          menu.onKeyDown(e)
          onKeyDown(e)
        }}
        onPointerMove={(e) => {
          menu.onPointerMove(e)
          onPointerMove(e)
        }}
        onPointerUp={menu.onPointerUp}
        onPointerCancel={menu.onPointerCancel}
        onPointerLeave={leave}
        onPointerDown={(e) => {
          menu.onPointerDown(e)
          const hit = placeOf(e.target)
          if (hit) stage.setPress(ids[hit.at])
        }}
        onFocus={onFocus}
        onBlur={leave}
      >
        {index && wall && layout && (
          <Buttons index={index} wall={wall} boxes={layout.boxes} held={held} tabStop={tabStop} flat={flat} />
        )}
      </div>
      <Tip ref={tip} />
    </div>
  )
}
