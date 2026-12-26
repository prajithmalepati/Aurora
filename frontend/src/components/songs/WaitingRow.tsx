import { memo } from "react"
import { X } from "lucide-react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import type { WaitingSong } from "@/types"
import { formatDuration } from "@/lib/utils"

export interface WaitingActions {
  /** The answer to "Is it this one?". */
  answer: (row: WaitingSong, same: boolean) => void
  remove: (row: WaitingSong) => void
}

interface WaitingRowProps {
  row: WaitingSong
  /** Columns before the title, and from it on. */
  before: number
  colSpan: number
  /** The cell of the Artist column, -1 while it is not shown. */
  artistAt: number
  actions: WaitingActions
  /** Songs can be dragged past it; it does not move by itself. */
  isDraggable?: boolean
}

const facts = (...parts: (string | null | false)[]) => parts.filter(Boolean).join(" · ")

/** A line of a playlist that has no song yet. */
export const WaitingRow = memo(function WaitingRow({ row, before, colSpan, artistAt, actions, isDraggable }: WaitingRowProps) {
  const { setNodeRef, transform, transition, isOver } = useSortable({
    id: -row.id,
    disabled: { draggable: true, droppable: !isDraggable },
  })
  const { maybe } = row
  const found = maybe && facts(maybe.title, maybe.artist, maybe.album, !!maybe.duration && formatDuration(maybe.duration))
  const under = facts(artistAt < 0 && row.artist, row.album, !!row.duration && formatDuration(row.duration))
  const gap = (cells: number) => cells > 0 && <td colSpan={cells} />
  const artist = (
    <td className="px-4 py-2 text-[13px] text-[var(--text-3)]">
      <div className="truncate">{row.artist}</div>
    </td>
  )
  const artistFirst = artistAt >= 0 && artistAt < before
  const artistLater = artistAt >= before
  return (
    <tr
      ref={isDraggable ? setNodeRef : undefined}
      className="song-row group h-14"
      style={isDraggable ? { transform: CSS.Transform.toString(transform), transition, ...(isOver ? { borderTop: "2px solid var(--night-lit)" } : {}) } : undefined}
    >
      {artistFirst ? <>{gap(artistAt)}{artist}{gap(before - artistAt - 1)}</> : gap(before)}
      <td colSpan={artistLater ? artistAt - before : colSpan} className="px-4 py-2">
        <div className="flex items-center gap-4">
          <div className="-mr-1 h-10 w-10 flex-none rounded-[8px] border border-dashed border-[var(--hair)]" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-[var(--text-3)]">
            <div className="truncate text-[14px]">{row.title}</div>
            {under && <div className="truncate text-[13px]">{under}</div>}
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
            <span className="flex-none text-[13px] text-[var(--text-3)]">Not in your library</span>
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
      </td>
      {artistLater && <>{artist}{gap(before + colSpan - artistAt - 1)}</>}
    </tr>
  )
})
