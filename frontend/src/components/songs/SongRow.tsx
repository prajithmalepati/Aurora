import type { Song } from "@/types"
import { GripVertical } from "lucide-react"
import { useSongStore } from "@/stores/songStore"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { toast } from "@/lib/toast"
import { queueIds } from "@/lib/queueIds"
import { useState, useCallback, useRef, memo } from "react"
import { menuProps } from "@/components/menu/menuProps"
import type { Target } from "@/components/menu/types"
import { TagEditor } from "@/components/tags/TagEditor"
import { EditSongDialog } from "@/components/songs/EditSongDialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import type { ColumnDef, CellCtx } from "./columns"
import { useSortable } from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"

/** What a row asks of its list. */
export interface RowActions {
  /** The list's own way to play, when it has one. */
  play: (song: Song, index: number) => boolean
  toggleSelect: (songId: number, shiftKey: boolean, metaKey?: boolean) => void
  menuTarget: (song: Song, index: number) => Target
  remove: (song: Song) => void
  trim: (songId: number) => void
}

interface SongRowProps {
  song: Song
  index: number
  visibleColumns: ColumnDef[]
  isSelected?: boolean
  selectMode?: boolean
  /** The same object for as long as the list stands, so that a row is left alone while the list moves. */
  actions: RowActions
  // Playlist-mode optional props
  canRemove?: boolean
  canTrim?: boolean
  // Drag-and-drop (dnd-kit)
  isDraggable?: boolean
}

export const SongRow = memo(function SongRow({
  song, index, visibleColumns, isSelected, selectMode, actions, canRemove, canTrim,
  isDraggable,
}: SongRowProps) {
  const menuTarget = () => actions.menuTarget(song, index)
  const onToggleSelect = (shiftKey: boolean, metaKey?: boolean) => actions.toggleSelect(song.id, shiftKey, metaKey)
  const deleteSong = useSongStore((state) => state.deleteSong)
  const playSong = usePlayerStore((state) => state.playSong)
  const isCurrentSong = usePlayerStore(
    (state) => state.currentSong?.id === song.id
  )
  const isCurrentlyPlaying = usePlayerStore(
    (state) => state.isPlaying && state.currentSong?.id === song.id
  )
  const inQueue = usePlayerStore(
    (state) => queueIds(state.queue).has(song.id)
  )
  const addToQueue = usePlayerStore((state) => state.addToQueue)
  // a row's dialogs are made when first asked for: three in every drawn row is most of what a row costs
  const [deleteDialogOpen, setDeleteDialogOpen] = useState<boolean | null>(null)
  const [tagEditorOpen, setTagEditorOpen] = useState<boolean | null>(null)
  const [editDialogOpen, setEditDialogOpen] = useState<boolean | null>(null)
  const rowRef = useRef<HTMLTableRowElement>(null)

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

  const handleDelete = async () => {
    setDeleteDialogOpen(false)
    try {
      await deleteSong(song.id)
      toast.success(`"${song.title}" deleted`)
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "Unknown error"
      toast.error(`Failed to delete song: ${message}`)
    }
  }

  const handleAddToQueue = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    addToQueue(song)
    toast.success(`"${song.title}" added to queue`)
  }, [song, addToQueue])

  const handlePlay = (e?: React.MouseEvent) => {
    if (!isPlayable(song)) return
    // In select mode or when ctrl/meta held, toggle selection instead of playing
    if (selectMode || e?.metaKey || e?.ctrlKey) {
      onToggleSelect(e?.shiftKey ?? false, e?.metaKey || e?.ctrlKey)
      return
    }
    if (!actions.play(song, index)) playSong(song)
  }

  const hasFile = !!song.file_path
  const isAddon = song.source.startsWith("addon:")
  const canPlay = isPlayable(song)

  // Build cell context for registry render functions
  const cellCtx: CellCtx = {
    isCurrentSong,
    isCurrentlyPlaying,
    isSelected: !!isSelected,
    index,
    hasFile,
    isAddon,
    selectMode: !!selectMode,
    inQueue,
    onPlay: handlePlay,
    onToggleSelect,
    onDelete: () => setDeleteDialogOpen(true),
    onAddToQueue: handleAddToQueue,
    onEditTags: () => setTagEditorOpen(true),
    onEditSong: () => setEditDialogOpen(true),
    onPlayNext: () => usePlayerStore.getState().playNext(song),
    onTrim: canTrim ? () => actions.trim(song.id) : undefined,
    onRemoveFromPlaylist: canRemove ? () => actions.remove(song) : undefined,
    menuTarget,
  }

  // Merge refs (rowRef + sortable ref)
  const mergedRef = (el: HTMLTableRowElement | null) => {
    rowRef.current = el
    if (isDraggable) setSortableRef(el)
  }

  return (
    <>
      <tr
        ref={mergedRef}
        onClick={(e) => handlePlay(e)}
        {...menuProps(menuTarget)}
        data-at={index}
        data-current={isCurrentSong || undefined}
        data-selected={isSelected || undefined}
        className={`song-row group has-more relative transition-opacity duration-100 ${
          canPlay ? "cursor-pointer" : "cursor-not-allowed opacity-40"
        }`}
        style={{
          ...sortableStyle,
        }}
      >
        {/* Drag handle cell (playlist mode — outside registry) */}
        {isDraggable && (
          <td
            className="py-2 w-4 text-center cursor-grab active:cursor-grabbing"
            {...attributes}
            {...listeners}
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

      {/* Delete confirmation */}
      {deleteDialogOpen !== null && <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{song.title}"?</AlertDialogTitle>
            <AlertDialogDescription>
              The song leaves your library, playlists and tags. Files on disk are not touched. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={handleDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}

      {tagEditorOpen !== null && <TagEditor
        songId={song.id}
        songTitle={song.title}
        currentTags={song.tags}
        open={tagEditorOpen}
        onOpenChange={setTagEditorOpen}
      />}

      {editDialogOpen !== null && <EditSongDialog
        song={song}
        open={editDialogOpen}
        onOpenChange={setEditDialogOpen}
      />}
    </>
  )
})
