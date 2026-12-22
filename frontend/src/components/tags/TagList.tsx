/* A row's tags on one line: as many as fit whole, then how many more, with their names. */
import { useLayoutEffect, useRef, useState } from "react"
import { chipsThatFit } from "@/lib/chipsThatFit"
import { TagChip } from "./TagChip"

const GAP = 4
/** the width of the "+12" chip */
const MORE = 44

export function TagList({ tags }: { tags: string[] }) {
  const box = useRef<HTMLDivElement>(null)
  const [room, setRoom] = useState(0)
  // measured while all are drawn, before anything is painted
  const [measured, setMeasured] = useState<{ tags: string; widths: number[] } | null>(null)
  const names = tags.join()
  const widths = measured?.tags === names ? measured.widths : null

  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    setRoom(element.clientWidth)
    const observer = new ResizeObserver(() => setRoom(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (widths || !box.current) return
    setMeasured({ tags: names, widths: [...box.current.children].map((chip) => (chip as HTMLElement).offsetWidth) })
  }, [names, widths])

  const fit = widths && room ? chipsThatFit(widths, room, GAP, MORE) : tags.length
  const rest = tags.slice(fit)

  return (
    <div ref={box} className="flex gap-1 overflow-hidden">
      {tags.slice(0, fit).map((tag) => (
        <TagChip key={tag} name={tag} />
      ))}
      {rest.length > 0 && (
        <span className="chip flex-none cursor-default text-[var(--text-2)]" title={rest.join(", ")} aria-label={`and ${rest.join(", ")}`}>
          +{rest.length}
        </span>
      )}
    </div>
  )
}
