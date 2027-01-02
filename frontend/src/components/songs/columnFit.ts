/* Which of the chosen columns step back while the list is too narrow for all of them. */
import type { ColumnId } from "@/lib/columns"

const STAYS: ColumnId[] = ["index", "title", "duration"]
const FIRST_OUT: ColumnId[] = ["tags", "type", "album", "artist"]

/** The ids to leave out so that `columns`, in the order shown, fit into `room` px. After FIRST_OUT they go
    from the right. */
export function columnsWithoutRoom(columns: { id: ColumnId; width: number }[], room: number): ColumnId[] {
  const rest = columns.map((c) => c.id).filter((id) => !STAYS.includes(id) && !FIRST_OUT.includes(id))
  const queue = [...FIRST_OUT.filter((id) => columns.some((c) => c.id === id)), ...rest.reverse()]
  let needed = columns.reduce((sum, c) => sum + c.width, 0)
  const out: ColumnId[] = []
  for (const id of queue) {
    // pulled widths can add up to a hair more than they were
    if (needed <= room + 0.01) break
    needed -= columns.find((c) => c.id === id)!.width
    out.push(id)
  }
  return out
}
