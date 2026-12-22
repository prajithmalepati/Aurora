/* Where the wall's covers stand, which of them are held, and what the stage is told about it. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import type { LibraryIndex } from "@/mix/index"
import type { Wall } from "@/mix/model"
import { useMix } from "@/mix/store"
import { coverSongOf } from "@/mix/wall"
import { stage } from "@/night/appStage"
import { coverId, MAX_COVERS, nearSongs, toSceneCover } from "@/night/covers"
import { wallLayout, type Box } from "@/night/layout"
import type { SceneCover, TargetBox } from "@/night/scene"
import { chooseWindow, movedFar } from "@/night/window"
import { usePlayerStore } from "@/stores/playerStore"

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

export const dockHeight = () =>
  parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--night-dock")) || 102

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
        head: head.current!.offsetHeight + 12,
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

export function useWall(index: LibraryIndex | null, wall: Wall | null) {
  const view = useRef<HTMLDivElement>(null)
  const head = useRef<HTMLElement>(null)
  const frame = useFrame(view, head)
  const layout = useMemo(
    () => (wall && frame ? wallLayout(wall.covers.length, frame.width, frame.height, frame.head) : null),
    [wall, frame],
  )
  const ids = useMemo(() => (index && wall ? Array.from(wall.covers, (c) => index.coverKey[c]) : []), [index, wall])
  const places = useMemo(() => new Map(ids.map((id, at) => [id, at])), [ids])
  const byName = useMemo(() => new Map(index?.coverKey.map((key, cover) => [key, cover])), [index])
  /** the places of the held covers that stand on the wall, in order */
  const [held, setHeld] = useState<number[]>([])
  const last = useRef({ seen: [] as string[], at: 0 })
  const restored = useRef(false)

  const choose = useCallback(() => {
    const element = view.current
    if (!index || !layout || !frame || !element) return
    const scroll = element.scrollTop
    const { queue, queueIndex } = usePlayerStore.getState()
    const near = nearSongs(queue, queueIndex).map(coverId)
    const chosen = chooseWindow({ ids, boxes: layout.boxes, scroll, height: frame.height, seen: last.current.seen, near })
    last.current = { seen: chosen.seen, at: scroll }
    const covers: SceneCover[] = []
    const boxes: TargetBox[] = []
    const stand: number[] = []
    for (const id of chosen.held) {
      const cover = byName.get(id)
      if (cover === undefined) continue
      covers.push(toSceneCover(coverSongOf(index, cover)))
      const at = places.get(id)
      if (at === undefined) continue
      const box = layout.boxes[at]
      boxes.push({ id, x: box.x + frame.left, y: box.y + frame.top, size: box.size })
      stand.push(at)
    }
    stage.setScroll(scroll)
    const head = frame.pinned ? frame.top + frame.head : 0
    stage.setWall(covers, boxes, head, Math.min(MAX_COVERS, index.coverKey.length))
    setHeld(stand.sort((a, b) => a - b))
  }, [index, layout, frame, view, ids, places, byName])

  useLayoutEffect(() => {
    const element = view.current
    if (!element || !layout || !frame) return
    // back where it was left; a shorter mix starts at the top
    if (!restored.current) {
      restored.current = true
      element.scrollTop = useMix.getState().scroll
    } else if (element.scrollTop > layout.height - frame.height) element.scrollTop = 0
    // eslint-disable-next-line react-hooks/set-state-in-effect -- which covers are held follows from the measured layout
    choose()
  }, [layout, frame, view, choose])

  useEffect(
    () => () => {
      stage.clearWall()
      stage.setScroll(0)
    },
    [],
  )

  const onScroll = useCallback(() => {
    const scroll = view.current!.scrollTop
    useMix.setState({ scroll })
    stage.setScroll(scroll)
    if (!frame) return
    if (!frame.pinned) stage.measure()
    if (movedFar(scroll, last.current.at, frame.height)) choose()
  }, [view, frame, choose])

  /** Scroll until the box stands between the header and the player bar. */
  const reveal = useCallback(
    (box: Box) => {
      const element = view.current
      if (!element || !frame) return
      const top = box.y - (frame.pinned ? frame.head : 0) - 10
      const bottom = box.y + box.size - (frame.height - dockHeight()) + 10
      if (element.scrollTop > top) element.scrollTop = top
      else if (element.scrollTop < bottom) element.scrollTop = bottom
    },
    [frame],
  )

  return { view, head, frame, layout, ids, held, onScroll, reveal }
}
