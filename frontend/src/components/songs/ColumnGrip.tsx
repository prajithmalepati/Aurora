import { useEffect, useRef } from "react"
import { pulledWidth } from "./columnPull"

/** How far one arrow key moves the line. */
const STEP = 16

interface ColumnGripProps {
  label: string
  width: number
  min: number
  max: number
  usual: number
  held: boolean
  onStart: () => void
  /** The width to show while pulling; not kept yet. */
  onPull: (width: number) => void
  /** Ends a change: the width to keep, or null to leave the old one. */
  onEnd: (width: number | null) => void
}

interface Pull {
  pointer: number
  from: number
  x: number
  width: number
  frame: number
  end: (keep: boolean) => void
}

/** The line at a column's left edge. The title, to its left, takes or gives the room. */
export function ColumnGrip({ label, width, min, max, usual, held, onStart, onPull, onEnd }: ColumnGripProps) {
  const pull = useRef<Pull | null>(null)

  useEffect(() => () => pull.current?.end(false), [])

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || !e.isPrimary || pull.current) return
    e.preventDefault()
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)

    // before the app's own keys, so that Escape does nothing else
    const escape = (key: KeyboardEvent) => {
      if (key.key !== "Escape") return
      key.preventDefault()
      key.stopImmediatePropagation()
      pull.current?.end(false)
    }
    const end = (keep: boolean) => {
      const now = pull.current
      if (!now) return
      pull.current = null
      cancelAnimationFrame(now.frame)
      window.removeEventListener("keydown", escape, true)
      const to = pulledWidth(width, now.x - now.from, min, max)
      onEnd(keep && to !== width ? to : null)
    }
    window.addEventListener("keydown", escape, true)
    pull.current = { pointer: e.pointerId, from: e.clientX, x: e.clientX, width, frame: 0, end }
    onStart()
  }

  function handlePointerMove(e: React.PointerEvent) {
    const now = pull.current
    if (!now || e.pointerId !== now.pointer) return
    now.x = e.clientX
    now.frame ||= requestAnimationFrame(() => {
      now.frame = 0
      onPull(pulledWidth(now.width, now.x - now.from, min, max))
    })
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if ((e.key !== "ArrowLeft" && e.key !== "ArrowRight") || e.altKey || e.ctrlKey || e.metaKey) return
    // the arrows seek everywhere else
    e.preventDefault()
    e.stopPropagation()
    onEnd(pulledWidth(width, e.key === "ArrowLeft" ? -STEP : STEP, min, max))
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={`Width of ${label}`}
      aria-valuenow={Math.round(width)}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(Math.max(min, max))}
      tabIndex={0}
      data-grip
      data-pulled={held || undefined}
      className="group/grip absolute inset-y-0 -left-[6px] z-10 flex w-[12px] cursor-col-resize touch-none justify-center opacity-0 focus-visible:opacity-100 group-hover/head:opacity-100 data-[pulled]:opacity-100"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => {
        if (!pull.current || e.pointerId !== pull.current.pointer) return
        pull.current.x = e.clientX
        pull.current.end(true)
      }}
      onPointerCancel={() => pull.current?.end(true)}
      onLostPointerCapture={() => pull.current?.end(true)}
      onDoubleClick={() => onEnd(pulledWidth(usual, 0, min, max))}
      onKeyDown={handleKeyDown}
    >
      <span className="h-3.5 w-px self-center bg-[var(--hair-2)] group-hover/grip:h-5 group-hover/grip:bg-[var(--text-2)] group-focus-visible/grip:h-5 group-focus-visible/grip:bg-[var(--night-lit)] group-data-[pulled]/grip:h-5 group-data-[pulled]/grip:bg-[var(--night-lit)]" />
    </div>
  )
}
