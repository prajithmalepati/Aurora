import { memo, type ReactNode } from "react"
import { X } from "lucide-react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import type { ColumnDef } from "@/components/songs/columns"
import type { ColumnId } from "@/lib/columns"
import type { WaitingSong } from "@/types"
import { formatDuration } from "@/lib/utils"

export interface WaitingActions {
  /** The answer to "Is it this one?". */
  answer: (row: WaitingSong, same: boolean) => void
  remove: (row: WaitingSong) => void
}

interface WaitingRowProps {
  row: WaitingSong
  columns: ColumnDef[]
  /** Cells of the table before its columns. */
  before: number
  actions: WaitingActions
  /** Songs can be dragged past it; it does not move by itself. */
  isDraggable?: boolean
}

const facts = (...parts: (string | null | false)[]) => parts.filter(Boolean).join(" · ")

/** A line of a playlist that has no song yet. */
export const WaitingRow = memo(function WaitingRow({ row, columns, before, actions, isDraggable }: WaitingRowProps) {
  const { setNodeRef, transform, transition, isOver } = useSortable({
    id: -row.id,
    disabled: { draggable: true, droppable: !isDraggable },
  })
  const { maybe } = row
  const title = columns.findIndex((col) => col.id === "title")
  const artistShown = !maybe && columns.some((col) => col.id === "artist")
  const found = maybe && facts(maybe.title, maybe.artist, maybe.album, !!maybe.duration && formatDuration(maybe.duration))

  const name = (
    <div className="flex items-center gap-3">
      <div className="h-10 w-10 flex-none rounded-[8px] border border-dashed border-[var(--hair)]" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px]">{row.title}</div>
        {!artistShown && (
          <div className="truncate text-[13px]">{maybe ? facts(row.artist, row.album, !!row.duration && formatDuration(row.duration)) : row.artist}</div>
        )}
      </div>
      {maybe ? (
        <>
          <div className="min-w-0 flex-1 text-[13px]">
            <div className="text-[var(--text-2)]">Is it this one?</div>
            <div className="truncate text-[var(--text)]" title={found ?? undefined}>{found}</div>
          </div>
          <div className="flex flex-none gap-1">
            <button type="button" className="btn-sec btn-sm" aria-label={`Yes, ${row.title} is this one`} onClick={() => actions.answer(row, true)}>Yes</button>
            <button type="button" className="btn-quiet btn-sm" aria-label={`No, ${row.title} is another one`} onClick={() => actions.answer(row, false)}>No</button>
          </div>
        </>
      ) : (
        <span className="min-w-0 shrink-[1000] truncate text-[13px]">Not in your library</span>
      )}
      <button
        type="button"
        className="btn-quiet btn-icon flex-none"
        title="Remove from this playlist"
        aria-label={`Remove ${row.title} from this playlist`}
        onClick={() => actions.remove(row)}
      >
        <X className="h-4 w-4" strokeWidth={1.75} />
      </button>
    </div>
  )
  const known: Partial<Record<ColumnId, ReactNode>> = {
    title: name,
    artist: row.artist,
    album: row.album,
    duration: row.duration ? formatDuration(row.duration) : null,
  }
  // the question needs the room of all columns after the title
  const cells = maybe ? columns.slice(0, title + 1) : columns
  return (
    <tr
      ref={isDraggable ? setNodeRef : undefined}
      className="song-row group h-14 text-[var(--text-3)]"
      style={isDraggable ? { transform: CSS.Transform.toString(transform), transition, ...(isOver ? { borderTop: "2px solid var(--night-lit)" } : {}) } : undefined}
    >
      {before > 0 && <td colSpan={before} />}
      {cells.map(({ id }) => (
        <td key={id} colSpan={maybe && id === "title" ? columns.length - title : undefined} className="truncate px-4 py-2 text-[13px] tabular-nums">
          {known[id]}
        </td>
      ))}
    </tr>
  )
})
