import type { Song } from "@/types"
import { GripVertical } from "lucide-react"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { memo } from "react"
import { menuProps } from "@/components/menu/menuProps"
import type { Target } from "@/lib/menuTarget"
import type { ColumnDef, CellCtx } from "./columns"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { pressSongs } from "./songDrag"

/** What a row asks of its list. */
export interface RowActions {
  /** The list's own way to play, when it has one. */
  play: (song: Song, index: number) => boolean
  toggleSelect: (songId: number, shiftKey: boolean, metaKey?: boolean) => void
  menuTarget: (song: Song, index: number) => Target
}

interface SongRowProps {
  song: Song
  index: number
  /** Its cover above the list, where that is not `index`. */
  at?: number
  visibleColumns: ColumnDef[]
  isSelected?: boolean
  selectMode?: boolean
  /** The same object for as long as the list stands, so that a row is left alone while the list moves. */
  actions: RowActions
  // Drag-and-drop (dnd-kit)
  isDraggable?: boolean
}

export const SongRow = memo(function SongRow({
  song, index, at = index, visibleColumns, isSelected, selectMode, actions,
  isDraggable,
}: SongRowProps) {
  const menuTarget = () => actions.menuTarget(song, index)
  const onToggleSelect = (shiftKey: boolean, metaKey?: boolean) => actions.toggleSelect(song.id, shiftKey, metaKey)
  const playSong = usePlayerStore((state) => state.playSong)
  const isCurrentSong = usePlayerStore(
    (state) => state.currentSong?.id === song.id
  )
  const isCurrentlyPlaying = usePlayerStore(
    (state) => state.isPlaying && state.currentSong?.id === song.id
  )
  // dnd-kit sortable (only active when isDraggable)
  const {
    attributes,
    listeners,
    setNodeRef: setSortableRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({ id: song.id, disabled: !isDraggable })

  const sortableStyle: React.CSSProperties = isDraggable
    ? {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        ...(isOver && !isDragging ? { borderTop: "2px solid var(--night-lit)", marginTop: -2 } : {}),
      }
    : {}

  const handlePlay = (e?: React.MouseEvent) => {
    // In select mode or when ctrl/meta held, toggle selection instead of playing
    if (selectMode || e?.metaKey || e?.ctrlKey) {
      onToggleSelect(e?.shiftKey ?? false, e?.metaKey || e?.ctrlKey)
      return
    }
    if (isPlayable(song) && !actions.play(song, index)) playSong(song)
  }

  const canPlay = isPlayable(song)
  const menu = menuProps(menuTarget)

  // Build cell context for registry render functions
  const cellCtx: CellCtx = {
    isCurrentSong,
    isCurrentlyPlaying,
    index,
    onPlay: handlePlay,
    artistShown: visibleColumns.some((col) => col.id === "artist"),
    menuTarget,
  }

  // Merge refs (the sortable's own)
  const mergedRef = isDraggable ? setSortableRef : undefined

  return (
      <tr
        ref={mergedRef}
        onClick={(e) => handlePlay(e)}
        {...menu}
        onPointerDown={(e) => {
          menu.onPointerDown(e)
          pressSongs(e, menuTarget)
        }}
        data-at={at}
        data-song-id={song.id}
        data-current={isCurrentSong || undefined}
        data-selected={isSelected || undefined}
        className={`song-row group has-more relative transition-opacity duration-100 ${
          canPlay || selectMode ? "cursor-pointer" : "cursor-not-allowed"
        } ${canPlay ? "" : "opacity-40"}`}
        style={{
          ...sortableStyle,
        }}
      >
        {/* Drag handle cell (playlist mode — outside registry) */}
        {isDraggable && (
          <td
            className="song-grip py-2 w-4 text-center cursor-grab active:cursor-grabbing"
            {...attributes}
            {...listeners}
            aria-label={`Move ${song.title}`}
          >
            <GripVertical className="h-3.5 w-3.5 text-[var(--text-3)] opacity-0 group-hover:opacity-100 transition-opacity duration-150 mx-auto" />
          </td>
        )}
        {/* Checkbox column (select mode only — outside registry) */}
        {selectMode && (
          <td
            className="relative px-2 py-2 w-10 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="relative z-10 flex items-center justify-center">
              <button
                type="button"
                role="checkbox"
                aria-checked={!!isSelected}
                aria-label={`Select ${song.title}`}
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleSelect(e.nativeEvent.shiftKey)
                }}
                className="h-4 w-4 rounded-[3px] flex items-center justify-center transition-[color,background-color,border-color,box-shadow] duration-150"
                style={{
                  background: isSelected ? "var(--night-lit)" : "transparent",
                  border: isSelected
                    ? "1.5px solid var(--night-lit)"
                    : "1.5px solid var(--text-3)",
                }}
              >
                {isSelected && (
                  <svg width="10" height="8" viewBox="0 0 10 8" fill="none" className="text-black">
                    <path d="M1 4L3.5 6.5L9 1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
                  </svg>
                )}
              </button>
            </span>
          </td>
        )}

        {/* Registry-driven cells */}
        {visibleColumns.map((col) => (
          <td key={col.id} className={`relative overflow-hidden ${col.cellClassName ?? ""}`}>
            {col.render(song, cellCtx)}
          </td>
        ))}
      </tr>
  )
})
