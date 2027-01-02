import type { ColumnId } from "@/lib/columns"

export interface PullColumn {
  id: ColumnId
  /** as drawn: the title's too, with all the room it has */
  width: number
  min: number
}

export type Widths = Partial<Record<ColumnId, number>>

/** The widths that change when the line at the left edge of `id` is moved `moved` px (to the right is positive).
    `columns` are those drawn, in their order, as they were when the line was taken. The column the line moves away
    from grows; those it moves towards give, the nearest first, so it goes on for as long as any of them has room.
    The title is left out, as it has whatever the others leave; the number column stays as it is. */
export function pulledWidths(columns: PullColumn[], id: ColumnId, moved: number): Widths {
  const at = columns.findIndex((c) => c.id === id)
  const before = columns.slice(0, Math.max(at, 0)).filter((c) => c.id !== "index").reverse()
  if (!before.length) return {}
  const [grows, giving] = moved > 0 ? [before[0], columns.slice(at)] : [columns[at], before]
  const now: Widths = {}
  let left = Math.abs(moved)
  for (const c of giving) {
    const gives = Math.min(left, Math.max(0, c.width - c.min))
    now[c.id] = c.width - gives
    left -= gives
  }
  now[grows.id] = grows.width + Math.abs(moved) - left
  delete now.title
  for (const c of columns) if (now[c.id] === c.width) delete now[c.id]
  return now
}
