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

  // read in the observer, which runs after the browser has laid the page out: a read at once would lay it out anew
  // in every row. A row without tags reads nothing
  const measuredFor = useRef("")
  useLayoutEffect(() => {
    const element = box.current
    if (!element || !names) return
    const observer = new ResizeObserver(() => {
      setRoom(element.clientWidth)
      if (measuredFor.current === names) return
      measuredFor.current = names
      setMeasured({ tags: names, widths: [...element.children].map((chip) => (chip as HTMLElement).offsetWidth) })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [names])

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
