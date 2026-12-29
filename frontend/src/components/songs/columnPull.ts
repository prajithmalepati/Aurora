import type { ColumnId } from "@/lib/columns"

export interface PullColumn {
  id: ColumnId
  /** as drawn: the title's too, with all the room it has */
  width: number
  min: number
}

export type Widths = Partial<Record<ColumnId, number>>

/** The widths that change when the line at the left edge of `id` is moved `moved` px (to the right is positive).
    `columns` are those drawn, in their order, as they were when the line was taken. To the left, `id` grows and the
    columns before it give, the nearest first; to the right, it shrinks and the one before it grows. What comes after
    the line never moves. The title is left out, as it has whatever the others leave; the number column stays as it is. */
export function pulledWidths(columns: PullColumn[], id: ColumnId, moved: number): Widths {
  const at = columns.findIndex((c) => c.id === id)
  const before = columns.slice(0, Math.max(at, 0)).filter((c) => c.id !== "index").reverse()
  if (!before.length) return {}
  const right = columns[at]
  const now: Widths = {}
  let left = Math.abs(moved)
  if (moved > 0) {
    left = Math.min(left, Math.max(0, right.width - right.min))
    now[before[0].id] = before[0].width + left
    now[id] = right.width - left
  } else {
    let given = 0
    for (const c of before) {
      const gives = Math.min(left - given, Math.max(0, c.width - c.min))
      if (gives > 0) now[c.id] = c.width - gives
      given += gives
    }
    now[id] = right.width + given
  }
  delete now.title
  for (const c of columns) if (now[c.id] === c.width) delete now[c.id]
  return now
}
