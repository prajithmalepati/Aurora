/* Where a wall's covers stand, which of them are held, and what the stage is told about it. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { stage } from "@/night/appStage"
import { coverId, coverLimit, nearSongs } from "@/night/covers"
import type { Box } from "@/night/layout"
import type { SceneCover, TargetBox } from "@/night/scene"
import { chooseWindow, movedFar } from "@/night/window"
import { usePlayerStore } from "@/stores/playerStore"

/** The covers of a wall, in the order they stand. */
export interface WallOf {
  ids: string[]
  /** also asked for a cover that has just left the wall */
  cover(id: string): SceneCover | undefined
  /** how many covers the wall may come to hold */
  expected: number
  /** what the covers were chosen and ordered by: with another one the wall begins at its top */
  by?: string
}

export type LayOut = (count: number, width: number, height: number, head: number) => { boxes: Box[]; cols: number; height: number }

/** px between the header and the covers */
export const SPACE = 12

export interface Frame {
  /** the view, in the window */
  left: number
  top: number
  width: number
  height: number
  /** the header, with its space below */
  head: number
  /** the header stays while the covers scroll under it */
  pinned: boolean
}

/** The sizes of the view and its header, as they change. */
function useFrame(view: RefObject<HTMLElement | null>, head: RefObject<HTMLElement | null>): Frame | null {
  const [frame, setFrame] = useState<Frame | null>(null)
  useLayoutEffect(() => {
    const measure = () => {
      const box = view.current!.getBoundingClientRect()
      const next: Frame = {
        left: box.x,
        top: box.y,
        width: view.current!.clientWidth,
        height: view.current!.clientHeight,
        head: head.current!.offsetHeight + SPACE,
        pinned: getComputedStyle(head.current!).position === "sticky",
      }
      setFrame((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(view.current!)
    observer.observe(head.current!)
    return () => observer.disconnect()
  }, [view, head])
  return frame
}

/** How far the wall was scrolled, kept while it is away. */
export interface Memory {
  read(): number
  keep(scroll: number): void
}

export function useCoverWall(wall: WallOf | null, layOut: LayOut, memory: Memory) {
  const view = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLDivElement>(null)
  const frame = useFrame(view, head)
  const layout = useMemo(
    () => (wall && frame ? layOut(wall.ids.length, frame.width, frame.height, frame.head) : null),
    [wall, frame, layOut],
  )
  const places = useMemo(() => new Map(wall?.ids.map((id, at) => [id, at])), [wall])
  /** the places of the held covers that stand on the wall, in order */
  const [held, setHeld] = useState<number[]>([])
  const last = useRef({ seen: [] as string[], at: 0 })
  const restored = useRef(false)
  const by = useRef(wall?.by)

  const choose = useCallback(() => {
    const element = view.current
    if (!wall || !layout || !frame || !element) return
    const scroll = element.scrollTop
    const { queue, queueIndex } = usePlayerStore.getState()
    const near = nearSongs(queue, queueIndex).map(coverId)
    const chosen = chooseWindow({ ids: wall.ids, boxes: layout.boxes, scroll, height: frame.height, seen: last.current.seen, near })
    last.current = { seen: chosen.seen, at: scroll }
    const covers: SceneCover[] = []
    const boxes: TargetBox[] = []
    const stand: number[] = []
    for (const id of chosen.held) {
      const cover = wall.cover(id)
      if (!cover) continue
      covers.push(cover)
      const at = places.get(id)
      if (at === undefined) continue
      const box = layout.boxes[at]
      boxes.push({ id, x: box.x + frame.left, y: box.y + frame.top, size: box.size })
      stand.push(at)
    }
    stage.setScroll(scroll)
    const head = frame.pinned ? frame.top + frame.head : 0
    stage.setWall(covers, boxes, head, Math.min(coverLimit(), wall.expected))
    setHeld(stand.sort((a, b) => a - b))
  }, [wall, layout, frame, view, places])

  useLayoutEffect(() => {
    const element = view.current
    if (!element || !layout || !frame) return
    // back where it was left; a shorter mix starts at the top
    if (!restored.current) {
      restored.current = true
      element.scrollTop = memory.read()
    } else if (by.current !== wall?.by || element.scrollTop > layout.height - frame.height) element.scrollTop = 0
    by.current = wall?.by
    choose()
  }, [wall, layout, frame, view, choose, memory])

  useEffect(
    () => () => {
      stage.clearWall()
      stage.setScroll(0)
    },
    [],
  )

  const onScroll = useCallback(() => {
    const scroll = view.current!.scrollTop
    memory.keep(scroll)
    stage.setScroll(scroll)
    if (!frame) return
    if (!frame.pinned) stage.measure()
    if (movedFar(scroll, last.current.at, frame.height)) choose()
  }, [view, frame, choose, memory])

  /** Scroll until the box stands between the header and the player bar. */
  const reveal = useCallback(
    (box: Box) => {
      const element = view.current
      if (!element || !frame) return
      const top = box.y - (frame.pinned ? frame.head : 0) - 10
      const bottom = box.y + box.size - frame.height + 10
      if (element.scrollTop > top) element.scrollTop = top
      else if (element.scrollTop < bottom) element.scrollTop = bottom
    },
    [frame],
  )

  return { view, head, frame, layout, held, onScroll, reveal }
}
