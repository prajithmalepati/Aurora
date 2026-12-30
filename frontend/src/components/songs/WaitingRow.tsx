import { memo } from "react"
import { ArrowDownToLine, X } from "lucide-react"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { MoreButton } from "@/components/menu/MoreButton"
import { menuProps } from "@/components/menu/menuProps"
import { songsTarget } from "@/components/menu/targets"
import { AuroraPlayButton } from "@/components/player/AuroraPlayButton"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { Equalizer } from "@/components/ui/Equalizer"
import type { Song, WaitingSong } from "@/types"
import { device } from "@/lib/android"
import { formatDuration } from "@/lib/utils"
import { usePlayed } from "@/stores/playedStore"
import { usePlayerStore } from "@/stores/playerStore"

export interface WaitingActions {
  /** The answer to "Is it this one?". */
  answer: (row: WaitingSong, same: boolean) => void
  remove: (row: WaitingSong) => void
  /** The song from YouTube that plays for the row; `absent` when YouTube does not have it, null when it is not asked. */
  standIn: (row: WaitingSong) => Song | "absent" | null
  play: (song: Song) => void
  /** Opens YouTube to say which song it is; null while it is not asked. */
  choose: ((row: WaitingSong) => void) | null
}

interface WaitingRowProps {
  row: WaitingSong
  /** Its cover above the list. */
  at?: number
  /** Columns before the title, and from it on. */
  before: number
  colSpan: number
  actions: WaitingActions
  /** Songs can be dragged past it; it does not move by itself. */
  isDraggable?: boolean
  selectMode?: boolean
}

const facts = (...parts: (string | null | false)[]) => parts.filter(Boolean).join(" · ")

/** A line of a playlist that has no song yet. */
export const WaitingRow = memo(function WaitingRow({ row, at, before, colSpan, actions, isDraggable, selectMode }: WaitingRowProps) {
  const { setNodeRef, transform, transition, isOver } = useSortable({
    id: -row.id,
    disabled: { draggable: true, droppable: !isDraggable },
  })
  const { maybe } = row
  const kept = usePlayed((s) => s.from.has(row.outside?.id ?? ""))
  const stand = actions.standIn(row)
  const song = stand === "absent" ? null : stand
  const current = usePlayerStore((s) => !!song && s.currentSong?.id === song.id)
  const playing = usePlayerStore((s) => s.isPlaying && !!song && s.currentSong?.id === song.id)
  const choose = maybe || !actions.choose ? undefined : () => actions.choose?.(row)
  const target = (song || choose) && (() => songsTarget(song ? [song] : [], { play: song ? () => actions.play(song) : undefined, choose, guest: true }))
  const found = maybe && facts(maybe.title, maybe.artist, maybe.album, !!maybe.duration && formatDuration(maybe.duration))
  return (
    <tr
      ref={isDraggable ? setNodeRef : undefined}
      data-at={at}
      data-current={current || undefined}
      className={`song-row group has-more h-14 ${song && !selectMode ? "cursor-pointer" : ""}`}
      onClick={song && !selectMode ? () => actions.play(song) : undefined}
      {...(target && menuProps(target))}
      style={isDraggable ? { transform: CSS.Transform.toString(transform), transition, ...(isOver ? { borderTop: "2px solid var(--night-lit)" } : {}) } : undefined}
    >
      {before > 0 && (
        <td colSpan={before} className="relative">
          {song && !selectMode && (
            <span className="absolute inset-y-0 right-0 z-10 flex w-12 items-center justify-center">
              {current ? <Equalizer playing={playing} /> : (
                <span className="opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                  <AuroraPlayButton variant="row" isPlaying={false} ariaLabel={`Play ${row.title}`} onClick={(e) => { e.stopPropagation(); actions.play(song) }} />
                </span>
              )}
            </span>
          )}
        </td>
      )}
      <td colSpan={colSpan} className="px-4 py-2">
        <div className="flex items-center gap-4">
          {song?.artwork_url
            ? <AlbumArt song={song} size="sm" className="-mr-1 shadow-[inset_0_0_0_1px_var(--hair)]" />
            : <div className="-mr-1 h-10 w-10 flex-none rounded-[8px] border border-dashed border-[var(--hair)]" aria-hidden="true" />}
          <div className="min-w-0 flex-1 text-[var(--text-3)]">
            <div className={`truncate text-[14px] ${current ? "text-[var(--night-lit)]" : song ? "text-[var(--text-2)]" : ""}`}>{row.title}</div>
            <div className="truncate text-[13px]">{facts(row.artist, row.album, !!row.duration && formatDuration(row.duration))}</div>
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
            <span className="flex flex-none items-center gap-1.5 text-[13px] text-[var(--text-3)]">
              {song && kept && <ArrowDownToLine className="h-3 w-3" strokeWidth={2} role="img" aria-label={`Kept on this ${device}`} />}
              {song ? "From YouTube" : stand === "absent" ? "Not found on YouTube" : "Not in your library"}
            </span>
          )}
          {target ? <MoreButton target={target} label={`More for ${row.title}`} /> : actions.choose && <span className="w-7 flex-none" />}
          <button
            type="button"
            className="btn-quiet btn-icon flex-none"
            title="Remove from this playlist"
            aria-label={`Remove ${row.title} from this playlist`}
            onClick={(e) => { e.stopPropagation(); actions.remove(row) }}
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </td>
    </tr>
  )
})
