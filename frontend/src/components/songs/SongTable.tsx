import { useState, useRef, useEffect, useCallback, useMemo } from "react"
import { createPortal } from "react-dom"
import { useListWindow } from "@/lib/listWindow"
import { useSongStore } from "@/stores/songStore"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { useColumnStore, type ColumnContext } from "@/stores/columnStore"
import type { Song } from "@/types"
import { SongRow } from "./SongRow"
import { getColumn, type ColumnId, type ColumnDef, DEFAULT_ORDER } from "./columns"

import { Skeleton } from "@/components/ui/skeleton"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { toast } from "@/lib/toast"
import { api } from "@/lib/api"
import { formatDuration } from "@/lib/utils"
import { EditSongDialog } from "@/components/songs/EditSongDialog"
import { TagEditor } from "@/components/tags/TagEditor"
import { ColumnPicker } from "./ColumnPicker"
import { AlbumArt } from "./AlbumArt"
import { Music, ChevronUp, ChevronDown, AlertTriangle, RefreshCw, ListPlus, Tag as TagIcon, X, Trash2, Pencil, Scissors } from "lucide-react"
import {
  DndContext,
  type DndContextProps,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core"
import {
  SortableContext,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { columnsWithoutRoom } from "./columnFit"
import { useListWidth } from "./useListWidth"

interface SongTableProps {
  songs: Song[]
  loading?: boolean
  error?: string | null
  onPlay?: (song: Song, index: number) => void
  animKey?: number
  showSort?: boolean
  columnContext?: ColumnContext
  /** When true, songs are the complete set (no pagination). Disables "Load more" and shows songs.length as total. */
  disableInfiniteScroll?: boolean
  // Playlist-mode optional props (passed through to SongRow)
  onRemoveFromPlaylist?: (song: Song) => void
  onTrim?: (songId: number) => void
  /** Optional empty-state override (e.g. search-aware message). Falls back to default. */
  emptyTitle?: string
  emptyHint?: string
  // Drag-and-drop (dnd-kit)
  isDraggable?: boolean
  onReorder?: (fromId: number, toId: number) => void
  // External sort control (playlist mode — overrides global songStore sort)
  sortField?: string
  sortOrder?: "asc" | "desc"
  onSortChange?: (field: string, order?: "asc" | "desc") => void
}

const HEADER_CLASS =
  "px-4 py-2 text-left text-[13px] font-medium text-[var(--text-3)] whitespace-nowrap"

export type SortField = "title" | "artist" | "album" | "duration" | "created_at" | "file_format"

// ── Checkbox (matches PlaylistDetail pattern) ──

interface CheckboxProps {
  checked: boolean
  indeterminate?: boolean
  onChange: () => void
  ariaLabel: string
}

function Checkbox({ checked, indeterminate, onChange, ariaLabel }: CheckboxProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={ariaLabel}
      onClick={(e) => { e.stopPropagation(); onChange() }}
      className="h-4 w-4 rounded-[3px] flex items-center justify-center transition-[color,background-color,border-color,box-shadow] duration-150"
      style={{
        background: checked || indeterminate ? "var(--night-lit)" : "transparent",
        border: checked || indeterminate ? "1.5px solid var(--night-lit)" : "1.5px solid var(--text-3)",
      }}
    >
      {checked && !indeterminate && (
        <svg width="10" height="8" viewBox="0 0 10 8" fill="none" className="text-black">
          <path d="M1 4L3.5 6.5L9 1" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      )}
      {indeterminate && (
        <svg width="8" height="2" viewBox="0 0 8 2" fill="none" className="text-black">
          <path d="M0 1H8" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
        </svg>
      )}
    </button>
  )
}

// ── TableHeader ──

interface TableHeaderProps {
  visibleColumns: ColumnDef[]
  sortField: SortField
  sortOrder: "asc" | "desc"
  onSort: (field: SortField) => void
  showCheckbox: boolean
  isAllSelected: boolean
  isIndeterminate: boolean
  onSelectAll: () => void
  isDraggable?: boolean
  onResize?: (id: ColumnId, width: number) => void
  columnWidths?: Partial<Record<ColumnId, number>>
}

function Draggable({ when, overlay, children, ...handlers }: DndContextProps & { when?: boolean; overlay: React.ReactNode }) {
  if (!when) return children
  return (
    <DndContext collisionDetection={closestCenter} {...handlers}>
      {children}
      {overlay}
    </DndContext>
  )
}

/** Moves a menu opened near the bottom up until all of it is on screen. */
const keepOnScreen = (menu: HTMLDivElement | null) => {
  if (!menu) return
  const lowest = window.innerHeight - menu.offsetHeight - 8
  if (menu.offsetTop > lowest) menu.style.top = `${Math.max(8, lowest)}px`
}

function TableHeader({ visibleColumns, sortField, sortOrder, onSort, showCheckbox, isAllSelected, isIndeterminate, onSelectAll, isDraggable, onResize, columnWidths }: TableHeaderProps) {
  const SortArrow = sortOrder === "asc" ? ChevronUp : ChevronDown

  // Resize state
  const resizingRef = useRef<{ id: ColumnId; startX: number; startWidth: number } | null>(null)

  const handleResizeStart = useCallback((e: React.MouseEvent, col: ColumnDef) => {
    e.preventDefault()
    e.stopPropagation()
    const startWidth = columnWidths?.[col.id] ?? col.defaultWidth ?? 100
    resizingRef.current = { id: col.id, startX: e.clientX, startWidth }

    const handleMouseMove = (ev: MouseEvent) => {
      if (!resizingRef.current) return
      const delta = ev.clientX - resizingRef.current.startX
      const newWidth = Math.max(resizingRef.current.startWidth + delta, col.minWidth ?? 48)
      onResize?.(resizingRef.current.id, newWidth)
    }

    const handleMouseUp = () => {
      resizingRef.current = null
      document.removeEventListener("mousemove", handleMouseMove)
      document.removeEventListener("mouseup", handleMouseUp)
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
    }

    document.addEventListener("mousemove", handleMouseMove)
    document.addEventListener("mouseup", handleMouseUp)
    document.body.style.cursor = "col-resize"
    document.body.style.userSelect = "none"
  }, [columnWidths, onResize])

  const handleDoubleClick = useCallback((col: ColumnDef) => {
    if (col.fixed || !onResize) return
    onResize(col.id, col.defaultWidth ?? 100)
  }, [onResize])

  return (
    <thead>
      <tr>
        {isDraggable && (
          <th className="song-head sticky top-0 z-[25] py-2 w-4" />
        )}
        {showCheckbox && (
          <th className="song-head sticky top-0 z-[25] px-2 py-2 w-10 text-center">
            <Checkbox
              checked={isAllSelected}
              indeterminate={isIndeterminate}
              onChange={onSelectAll}
              ariaLabel="Select all songs"
            />
          </th>
        )}
        {visibleColumns.map((col) => {
          const active = col.sortable && sortField === col.sortable
          const isSortable = !!col.sortable
          const isResizable = !!onResize && !col.fixed
          return (
            <th
              key={col.id}
              className={`${HEADER_CLASS} ${isSortable ? "cursor-pointer select-none hover:text-[var(--text-2)] hover:bg-[var(--fill-soft)] transition-[background-color,color] duration-150" : ""} ${active ? "!text-[var(--text)]" : ""} ${col.headerClassName ?? ""} song-head sticky top-0 z-[25] group/th`}
              onClick={isSortable ? () => onSort(col.sortable!) : undefined}
            >
              {isSortable ? (
                <span className="inline-flex items-center gap-0.5">
                  {col.label}
                  <SortArrow className={`h-2.5 w-2.5 transition-opacity duration-200 ${active ? "opacity-100" : "opacity-0"}`} />
                </span>
              ) : (
                col.label
              )}
              {/* Resize handle */}
              {isResizable && (
                <div
                  className="absolute right-0 top-0 bottom-0 w-[6px] cursor-col-resize opacity-0 pointer-events-none group-hover/th:opacity-60 group-hover/th:pointer-events-auto hover:!opacity-100 transition-opacity z-10"
                  style={{ background: "var(--night-lit)" }}
                  onMouseDown={(e) => handleResizeStart(e, col)}
                  onDoubleClick={() => handleDoubleClick(col)}
                  onClick={(e) => e.stopPropagation()}
                />
              )}
            </th>
          )
        })}
      </tr>
    </thead>
  )
}

// ── BulkTagDialog ──

interface BulkTagDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  songIds: number[]
  onComplete: () => void
}

function BulkTagDialog({ open, onOpenChange, songIds, onComplete }: BulkTagDialogProps) {
  const [inputValue, setInputValue] = useState("")
  const inputRef = useRef<HTMLInputElement>(null)
  const allTags = useTagStore((s) => s.tags)
  const fetchTags = useTagStore((s) => s.fetchTags)

  useEffect(() => {
    if (open) {
      fetchTags()
      setTimeout(() => inputRef.current?.focus(), 100)
    }
  }, [open, fetchTags])

  const filteredTags = allTags.filter(
    (t) => !inputValue || t.name.toLowerCase().includes(inputValue.toLowerCase())
  )

  const handleAddTag = async (name: string) => {
    const trimmed = name.trim().toLowerCase()
    if (!trimmed) return
    try {
      await Promise.all(songIds.map(id => api.post(`/songs/${id}/tags`, { tag_names: [trimmed] })))
      await fetchTags()
      await useSongStore.getState().refetchSongs()
      setInputValue("")
      toast.success(`Tag "${trimmed}" added to ${songIds.length} song${songIds.length === 1 ? "" : "s"}`)
      onComplete()
    } catch {
      toast.error("Failed to add tag")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="sec-title">
            Tag selected songs
          </DialogTitle>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            {songIds.length} song{songIds.length === 1 ? "" : "s"} selected
          </p>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          <div>
            <p className="text-[13px] font-medium mb-2.5">Add tag</p>
            <Input
              ref={inputRef}
              value={inputValue}
              onChange={(e) => setInputValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === ",") {
                  e.preventDefault()
                  handleAddTag(inputValue)
                }
              }}
              placeholder="Type and press Enter..."
            />
          </div>

          {filteredTags.length > 0 && (
            <div
              className="max-h-[180px] overflow-y-auto rounded-md"
              style={{
                boxShadow: "inset 0 0 0 1px var(--hair)",
                background: "var(--fill-soft)",
              }}
            >
              {filteredTags.map((tag) => (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => handleAddTag(tag.name)}
                  className="w-full px-3 py-2 text-[13px] text-[var(--text)] cursor-pointer hover:bg-white/[0.03] transition-colors duration-150 flex items-center justify-between"
                >
                  <span>{tag.name}</span>
                  <span className="text-[13px] text-[var(--text-3)] tabular-nums">
                    {tag.song_count}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ── AddToPlaylistDialog ──

interface AddToPlaylistDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  songIds: number[]
  onComplete: () => void
}

function AddToPlaylistDialog({ open, onOpenChange, songIds, onComplete }: AddToPlaylistDialogProps) {
  const [searchValue, setSearchValue] = useState("")
  const searchRef = useRef<HTMLInputElement>(null)
  const playlists = usePlaylistStore((s) => s.playlists)
  const fetchPlaylists = usePlaylistStore((s) => s.fetchPlaylists)
  const addSongToPlaylist = usePlaylistStore((s) => s.addSongToPlaylist)

  useEffect(() => {
    if (open) {
      fetchPlaylists()
      setTimeout(() => searchRef.current?.focus(), 100)
    }
  }, [open, fetchPlaylists])

  const filtered = playlists.filter(
    (p) => !searchValue || p.name.toLowerCase().includes(searchValue.toLowerCase())
  )

  const handleAdd = async (playlistId: number, playlistName: string) => {
    try {
      for (const songId of songIds) {
        await addSongToPlaylist(playlistId, songId)
      }
      toast.success(`${songIds.length} song${songIds.length === 1 ? "" : "s"} added to "${playlistName}"`)
      onOpenChange(false)
      onComplete()
    } catch {
      toast.error("Failed to add songs to playlist")
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="sec-title">
            Add to playlist
          </DialogTitle>
          <p className="text-[13px] text-[var(--text-2)] mt-0.5">
            {songIds.length} song{songIds.length === 1 ? "" : "s"}
          </p>
        </DialogHeader>

        <div className="space-y-4 pt-2">
          <div>
            <Input
              ref={searchRef}
              value={searchValue}
              onChange={(e) => setSearchValue(e.target.value)}
              placeholder="Search playlists..."
            />
          </div>

          {filtered.length > 0 ? (
            <div
              className="max-h-[240px] overflow-y-auto rounded-md"
              style={{
                boxShadow: "inset 0 0 0 1px var(--hair)",
                background: "var(--fill-soft)",
              }}
            >
              {filtered.map((playlist) => (
                <button
                  key={playlist.id}
                  type="button"
                  onClick={() => handleAdd(playlist.id, playlist.name)}
                  className="w-full px-3 py-2.5 text-[13px] text-[var(--text)] cursor-pointer hover:bg-white/[0.03] transition-colors duration-150 flex items-center gap-2.5"
                >
                  <span
                    className="w-[6px] h-[6px] rounded-sm flex-shrink-0"
                    style={{ backgroundColor: "var(--night-lit)" }}
                  />
                  <span className="flex-1 text-left truncate">{playlist.name}</span>
                  <span className="text-[13px] text-[var(--text-3)] tabular-nums">
                    {playlist.song_count} song{playlist.song_count === 1 ? "" : "s"}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="text-[13px] text-[var(--text-3)] text-center py-4">
              No playlists found
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ── SortDropdown ──
const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "position-asc", label: "Default order" },
  { value: "title-asc", label: "Title A–Z" },
  { value: "title-desc", label: "Title Z–A" },
  { value: "artist-asc", label: "Artist A–Z" },
  { value: "artist-desc", label: "Artist Z–A" },
  { value: "album-asc", label: "Album A–Z" },
  { value: "album-desc", label: "Album Z–A" },
  { value: "duration-asc", label: "Duration ↑" },
  { value: "duration-desc", label: "Duration ↓" },
  { value: "created_at-desc", label: "Newest first" },
  { value: "created_at-asc", label: "Oldest first" },
  { value: "file_format-asc", label: "Type A–Z" },
  { value: "file_format-desc", label: "Type Z–A" },
]

function SortDropdown({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent) => {
      if (
        panelRef.current && !panelRef.current.contains(e.target as Node) &&
        buttonRef.current && !buttonRef.current.contains(e.target as Node)
      ) {
        setOpen(false)
      }
    }
    document.addEventListener("mousedown", handler)
    return () => document.removeEventListener("mousedown", handler)
  }, [open])

  useEffect(() => {
    if (!open) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    document.addEventListener("keydown", handler)
    return () => document.removeEventListener("keydown", handler)
  }, [open])

  const currentLabel = SORT_OPTIONS.find((o) => o.value === value)?.label ?? value

  return (
    <div className="relative">
      <button
        ref={buttonRef}
        onClick={() => setOpen(!open)}
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 ${
          open
            ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
            : "text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-white/[0.04]"
        }`}
      >
        {currentLabel}
        <ChevronDown className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          ref={panelRef}
          className="absolute right-0 top-full mt-1 z-50 min-w-[180px] py-1.5 rounded-lg shadow-xl border"
          style={{
            background: "var(--panel)",
            borderColor: "var(--hair)",
            boxShadow: "0 8px 30px rgba(0,0,0,0.5)",
          }}
        >
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => { onChange(opt.value); setOpen(false) }}
              className={`w-full text-left px-3 py-1.5 text-[13px] rounded-sm transition-colors duration-100 ${
                value === opt.value
                  ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
                  : "text-[var(--text-2)] hover:bg-white/[0.04] hover:text-[var(--text)]"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ── SongTable ──

const ROW_HEIGHT = 56
const OVERSCAN = 10

export function SongTable({
  songs, loading = false, error = null, onPlay, animKey, showSort = true, columnContext: _columnContext, disableInfiniteScroll = false,
  onRemoveFromPlaylist, onTrim,
  emptyTitle = "Nothing here yet",
  emptyHint = "Scan a folder or add a song to begin.",
  isDraggable, onReorder,
  sortField: externalSortField, sortOrder: externalSortOrder, onSortChange,
}: SongTableProps) {
  const storeSortField = useSongStore((state) => state.sortField)
  const storeSortOrder = useSongStore((state) => state.sortOrder)
  const sortSongs = useSongStore((state) => state.sortSongs)
  // Use external sort when provided (playlist mode), otherwise store
  const sortField = (externalSortField ?? storeSortField) as SortField
  const sortOrder = externalSortOrder ?? storeSortOrder
  const storeTotalCount = useSongStore((state) => state.totalCount)
  const storeHasMore = useSongStore((state) => state.hasMore)
  const fetchMore = useSongStore((state) => state.fetchMore)
  const totalCount = disableInfiniteScroll ? songs.length : storeTotalCount
  const hasMore = disableInfiniteScroll ? false : storeHasMore

  const playSong = usePlayerStore((s) => s.playSong)
  const addToQueue = usePlayerStore((s) => s.addToQueue)
  const deleteSong = useSongStore((s) => s.deleteSong)
  const allTags = useTagStore((s) => s.tags)

  // Multi-select state
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const lastSelectedIndexRef = useRef<number | null>(null)
  const [selectMode, setSelectMode] = useState(false)

  // dnd-kit sensors (for playlist drag reorder)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  // DragOverlay state
  const [activeDragId, setActiveDragId] = useState<number | null>(null)
  const activeDragSong = activeDragId != null ? songs.find((s) => s.id === activeDragId) ?? null : null

  const handleDragStart = useCallback((event: DragStartEvent) => {
    setActiveDragId(event.active.id as number)
  }, [])

  const handleDragCancel = useCallback(() => {
    setActiveDragId(null)
  }, [])

  // Column state from persistent store (or defaults if no context)
  const columnContext = _columnContext ?? "all-songs"
  const columnConfig = useColumnStore((s) => s.getConfig(columnContext))
  const setColumnWidth = useColumnStore((s) => s.setWidth)

  const handleDragEnd = useCallback((event: DragEndEvent) => {
    setActiveDragId(null)
    const { active, over } = event
    if (!over || active.id === over.id || !onReorder) return
    onReorder(active.id as number, over.id as number)
  }, [onReorder])

  // The columns the user chose, and of those the ones there is room for
  const chosenColumns = useMemo(() => {
    const order = columnConfig.order.length > 0 ? columnConfig.order : DEFAULT_ORDER
    const hidden = new Set(columnConfig.hidden)
    return order
      .filter((id) => !hidden.has(id))
      .map((id) => getColumn(id))
  }, [columnConfig])

  const widthOf = (col: ColumnDef) =>
    col.id === "title" ? (col.minWidth ?? 200) : (columnConfig.widths[col.id] ?? col.defaultWidth ?? 100)
  const [listRef, listWidth] = useListWidth()
  // the drag handle and the checkbox, which are no columns of the user's
  const extraWidth = (isDraggable ? 16 : 0) + (selectMode ? 40 : 0)
  const noRoom = listWidth === null
    ? ""
    : columnsWithoutRoom(chosenColumns.map((col) => ({ id: col.id, width: widthOf(col) })), listWidth - extraWidth).join()
  // the same array until the set changes, so that the rows are left alone
  const visibleColumns = useMemo(() => {
    const out = new Set(noRoom.split(","))
    return chosenColumns.filter((col) => !out.has(col.id))
  }, [chosenColumns, noRoom])

  // below this width the container scrolls
  const tableMinWidth = visibleColumns.reduce((sum, col) => sum + widthOf(col), extraWidth)

  // Compute colspan from visible columns + drag + checkbox
  const tableColspan = visibleColumns.length + (isDraggable ? 1 : 0) + (selectMode ? 1 : 0)

  // a column is dragged no wider than the list has room for, or it would step back under the pointer
  const handleResize = (id: ColumnId, width: number) => {
    const free = listWidth === null ? Infinity : Math.max(0, listWidth - tableMinWidth)
    setColumnWidth(columnContext, id, Math.min(width, widthOf(getColumn(id)) + free))
  }

  // Context menu state (lifted from SongRow — selection-aware)
  const [contextMenu, setContextMenu] = useState<{
    x: number; y: number; song: Song; songIndex: number
  } | null>(null)
  const [contextTagSearch, setContextTagSearch] = useState("")

  // Bulk dialog state
  const [bulkTagDialogOpen, setBulkTagDialogOpen] = useState(false)
  const [addToPlaylistDialogOpen, setAddToPlaylistDialogOpen] = useState(false)
  // what was right-clicked, kept for the dialog after the menu has closed
  const [playlistTargets, setPlaylistTargets] = useState<number[]>([])
  // Single-song edit dialog state (for right-click Edit Song / Edit Tags)
  const [contextEditSong, setContextEditSong] = useState<Song | null>(null)
  const [contextTagSong, setContextTagSong] = useState<Song | null>(null)

  // Only clear selection when songs are replaced (first ID changes), not when appended
  const firstId = songs[0]?.id ?? null
  const [seenFirstId, setSeenFirstId] = useState(firstId)
  if (firstId !== seenFirstId) {
    setSeenFirstId(firstId)
    setSelectedIds(new Set())
    setSelectMode(false)
  }
  useEffect(() => {
    lastSelectedIndexRef.current = null
  }, [seenFirstId])

  // Esc exits select mode
  useEffect(() => {
    if (!selectMode) return
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectMode(false)
        setSelectedIds(new Set())
        lastSelectedIndexRef.current = null
      }
    }
    window.addEventListener("keydown", handler)
    return () => window.removeEventListener("keydown", handler)
  }, [selectMode])

  const isAllSelected = songs.length > 0 && songs.every((s) => selectedIds.has(s.id))

  const toggleSelectAll = () => {
    if (isAllSelected) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(songs.map((s) => s.id)))
    }
    lastSelectedIndexRef.current = null
  }

  const toggleSelectOne = useCallback((songId: number, shiftKey: boolean, metaKey?: boolean) => {
    // Auto-enter select mode on ctrl/cmd-click so selection is visible
    if (!selectMode && metaKey) {
      setSelectMode(true)
    }
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (shiftKey && lastSelectedIndexRef.current !== null) {
        const currIndex = songs.findIndex((s) => s.id === songId)
        const lastIndex = lastSelectedIndexRef.current
        if (currIndex !== -1 && lastIndex !== -1) {
          const [from, to] = lastIndex < currIndex ? [lastIndex, currIndex] : [currIndex, lastIndex]
          for (let i = from; i <= to; i++) {
            next.add(songs[i].id)
          }
        } else {
          if (next.has(songId)) next.delete(songId)
          else next.add(songId)
        }
      } else {
        if (next.has(songId)) next.delete(songId)
        else next.add(songId)
      }
      return next
    })
    const index = songs.findIndex((s) => s.id === songId)
    lastSelectedIndexRef.current = index
  }, [songs, selectMode])

  const selectedIdsArray = useMemo(() => Array.from(selectedIds), [selectedIds])

  // Determine if right-clicked song is part of the current selection
  const contextTargets = useMemo((): Song[] => {
    if (!contextMenu) return []
    // If the right-clicked song is in a multi-selection, act on all selected
    if (selectedIds.size > 1 && selectedIds.has(contextMenu.song.id)) {
      return songs.filter((s) => selectedIds.has(s.id))
    }
    // Otherwise act on the single clicked song only
    return [contextMenu.song]
  }, [contextMenu, selectedIds, songs])

  const handleContextMenuEvent = useCallback((e: React.MouseEvent, song: Song, songIndex: number) => {
    e.preventDefault()
    e.stopPropagation()
    const x = Math.min(e.clientX, window.innerWidth - 220)
    const y = e.clientY
    setContextMenu({ x, y, song, songIndex })
    setContextTagSearch("")
  }, [])

  const closeContextMenu = useCallback(() => {
    setContextMenu(null)
    setContextTagSearch("")
  }, [])

  /** After an action on `ids`: a selection it was about is done with, any other stays. */
  const releaseSelection = useCallback((ids: number[]) => {
    setSelectedIds((prev) => {
      if (!ids.some((id) => prev.has(id))) return prev
      lastSelectedIndexRef.current = null
      return new Set()
    })
  }, [])

  // Context menu actions (operate on contextTargets)
  const ctxPlayNow = useCallback(() => {
    const targets = contextTargets.filter(isPlayable)
    if (targets.length === 0) { toast.error("No playable files"); return }
    playSong(targets[0], targets.length > 1 ? targets : songs)
    closeContextMenu()
  }, [contextTargets, songs, playSong, closeContextMenu])

  const ctxPlayNext = useCallback(() => {
    const targets = contextTargets.filter(isPlayable)
    if (targets.length === 0) { toast.error("No playable files"); return }
    // Insert in reverse so the first selected song ends up first in queue
    for (const s of [...targets].reverse()) usePlayerStore.getState().playNext(s)
    toast.success(`${targets.length === 1 ? `"${targets[0].title}" will play next` : `${targets.length} songs queued next`}`)
    closeContextMenu()
  }, [contextTargets, closeContextMenu])

  const ctxAddToQueue = useCallback(() => {
    const targets = contextTargets.filter(isPlayable)
    if (targets.length === 0) { toast.error("No playable files"); return }
    for (const s of targets) addToQueue(s)
    toast.success(`${targets.length} song${targets.length === 1 ? "" : "s"} added to queue`)
    closeContextMenu()
  }, [contextTargets, addToQueue, closeContextMenu])

  const ctxDelete = useCallback(async () => {
    const targets = [...contextTargets]
    closeContextMenu()
    for (const s of targets) {
      try { await deleteSong(s.id) } catch { toast.error(`Failed to delete "${s.title}"`) }
    }
    if (targets.length > 0) toast.success(`${targets.length} song${targets.length === 1 ? "" : "s"} deleted`)
    releaseSelection(targets.map((s) => s.id))
  }, [contextTargets, closeContextMenu, deleteSong, releaseSelection])

  const ctxAddTag = useCallback(async (tagName: string) => {
    const trimmed = tagName.trim().toLowerCase()
    if (!trimmed) return
    const ids = contextTargets.map((s) => s.id)
    try {
      await Promise.all(ids.map((id) => api.post(`/songs/${id}/tags`, { tag_names: [trimmed] })))
      await useTagStore.getState().fetchTags()
      await useSongStore.getState().refetchSongs()
      toast.success(`Tag "${trimmed}" added to ${ids.length} song${ids.length === 1 ? "" : "s"}`)
    } catch {
      toast.error("Failed to add tag")
    }
    closeContextMenu()
  }, [contextTargets, closeContextMenu])

  const ctxRemoveFromPlaylist = useCallback(async () => {
    if (!onRemoveFromPlaylist) return
    const targets = [...contextTargets]
    closeContextMenu()
    for (const s of targets) onRemoveFromPlaylist(s)
  }, [contextTargets, onRemoveFromPlaylist, closeContextMenu])

  function handleColumnSort(field: SortField) {
    if (onSortChange) {
      onSortChange(field)
    } else if (field === sortField) {
      sortSongs(field, sortOrder === "asc" ? "desc" : "asc")
    } else {
      sortSongs(field, "asc")
    }
  }

  function handleSortSelect(value: string) {
    const parts = value.split("-")
    const field = parts[0]
    const order = (parts[1] ?? "asc") as "asc" | "desc"
    if (onSortChange) {
      onSortChange(field, order)
    } else if (field !== "position") {
      sortSongs(field as SortField, order)
    }
  }

  const sortDropdownValue = `${sortField}-${sortOrder}`

  const toolbar = (
    (showSort || selectMode) ? (
    <div className="flex items-center justify-between px-4 pb-2 shrink-0">
      {/* Select mode toggle */}
      <button
        onClick={() => {
          if (selectMode) {
            setSelectMode(false)
            setSelectedIds(new Set())
            lastSelectedIndexRef.current = null
          } else {
            setSelectMode(true)
          }
        }}
        className={`-ml-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[13px] font-medium transition-colors duration-150 ${
          selectMode
            ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
            : "text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-white/[0.04]"
        }`}
      >
        {selectMode ? "Done" : "Select"}
      </button>
      {showSort && (
      <div className="flex items-center gap-2">
        <span className="text-[13px] text-[var(--text-3)]">Sort</span>
        <SortDropdown value={sortDropdownValue} onChange={handleSortSelect} />
        <ColumnPicker columnContext={columnContext} noRoom={noRoom.split(",")} />
      </div>
      )}
    </div>
    ) : null
  )

  // ── Only the rows near the view are drawn ──
  const { start: rowsStart, scroller, virtualizer: rowVirtualizer, items: virtualItems, before: topSpacerHeight, after: bottomSpacerHeight } =
    useListWindow({
      count: songs.length,
      estimateSize: () => ROW_HEIGHT,
      getItemKey: (index) => songs[index]?.id ?? `idx-${index}`,
      overscan: OVERSCAN,
      keep: activeDragId == null ? -1 : songs.findIndex((s) => s.id === activeDragId),
    })

  // ── Auto-scroll to current song when it changes (G9) ──
  const currentSongId = usePlayerStore((s) => s.currentSong?.id)
  const prevCurrentIdRef = useRef<number | undefined>(undefined)

  useEffect(() => {
    if (currentSongId === prevCurrentIdRef.current) return
    prevCurrentIdRef.current = currentSongId
    if (currentSongId === undefined) return

    const index = songs.findIndex((s) => s.id === currentSongId)
    if (index === -1) return // current song not in this list — no-op

    // Respect reduced motion
    const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    // Small delay to let the view settle; only then is it known what is on screen
    const timer = setTimeout(() => {
      const shown = rowVirtualizer.range
      if (shown && index >= shown.startIndex && index <= shown.endIndex) return
      rowVirtualizer.scrollToIndex(index, {
        align: "center",
        behavior: prefersReduced ? "auto" : "smooth",
      })
    }, 100)
    return () => clearTimeout(timer)
  }, [currentSongId, songs, rowVirtualizer])

  // ── Infinite scroll: the next page when the end comes near ──
  const [sentinel, setSentinel] = useState<HTMLDivElement | null>(null)

  // observed again after each page, so that a view still at the end asks for the next one
  useEffect(() => {
    if (!sentinel || !scroller) return

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting && useSongStore.getState().hasMore && !useSongStore.getState().loading) {
          fetchMore()
        }
      },
      { root: scroller, rootMargin: "0px 0px 600px 0px" },
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [fetchMore, sentinel, scroller, songs.length])

  // the headings get a ground under them only while they stand over rows
  const [headEdge, setHeadEdge] = useState<HTMLDivElement | null>(null)
  const [stuck, setStuck] = useState(false)
  useEffect(() => {
    const root = headEdge?.closest("[data-scroll-main]")
    if (!root) return
    const observer = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < e.rootBounds!.top + 1), {
      root,
      // under a head that stays, and a little early: the ground has to be there before the first row is
      rootMargin: root.querySelector(".shelf-head") ? "-86px 0px 0px" : "0px",
    })
    observer.observe(headEdge!)
    return () => observer.disconnect()
  }, [headEdge])

  // ── Loading state ──
  if (loading && songs.length === 0) {
    return (
      <div ref={listRef} className="w-full overflow-auto @container">
        {toolbar}
        <table className="w-full border-separate border-spacing-0">
          <TableHeader
            visibleColumns={visibleColumns}
            sortField={sortField}
            sortOrder={sortOrder}
            onSort={handleColumnSort}
            showCheckbox={false}
            isAllSelected={false}
            isIndeterminate={false}
            onSelectAll={toggleSelectAll}
            isDraggable={isDraggable}
          />
          <tbody>
            {[...Array(6)].map((_, i) => (
              <tr key={i}>
                <td className="px-4 py-3">
                  <Skeleton className="h-4 w-4 mx-auto" />
                </td>
                <td className="px-4 py-3">
                  <div className="space-y-2">
                    <Skeleton className="h-4 w-48" />
                    <Skeleton className="h-3 w-32" />
                  </div>
                </td>
                <td className="px-4 py-3 hidden @xl:table-cell">
                  <Skeleton className="h-3 w-10" />
                </td>
                <td className="px-4 py-3 hidden @xl:table-cell">
                  <Skeleton className="h-3 w-20" />
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-1.5">
                    <Skeleton className="h-5 w-14 rounded-full" />
                    <Skeleton className="h-5 w-10 rounded-full" />
                  </div>
                </td>
                <td className="px-4 py-3">
                  <div className="flex gap-1 justify-end">
                    <Skeleton className="h-7 w-7 rounded-md" />
                    <Skeleton className="h-7 w-7 rounded-md" />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  // ── Error state ──
  if (error) {
    return (
      <div ref={listRef} className="w-full">
        {toolbar}
        <table className="w-full border-separate border-spacing-0">
          <TableHeader
            visibleColumns={visibleColumns}
            sortField={sortField}
            sortOrder={sortOrder}
            onSort={handleColumnSort}
            showCheckbox={false}
            isAllSelected={false}
            isIndeterminate={false}
            onSelectAll={toggleSelectAll}
            isDraggable={isDraggable}
          />
        </table>
        <div className="py-20 flex flex-col items-center justify-center gap-3">
          <AlertTriangle className="h-8 w-8 text-[var(--danger)] opacity-50" />
          <p className="text-[20px] text-[var(--danger)]">
            Failed to load songs
          </p>
          <p className="text-[13px] text-[var(--text-2)] max-w-xs text-center">
            {error}
          </p>
          <button
            onClick={() => useSongStore.getState().refetchSongs()}
            className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-semibold transition-colors duration-150"
            style={{
              background: "var(--fill-soft)",
              color: "var(--text-2)",
              boxShadow: "inset 0 0 0 1px var(--hair)",
            }}
          >
            <RefreshCw className="h-3 w-3" />
            Retry
          </button>
        </div>
      </div>
    )
  }

  // ── Empty state ──
  if (songs.length === 0) {
    return (
      <div ref={listRef} className="w-full">
        {toolbar}
        <table className="w-full border-separate border-spacing-0">
          <TableHeader
            visibleColumns={visibleColumns}
            sortField={sortField}
            sortOrder={sortOrder}
            onSort={handleColumnSort}
            showCheckbox={false}
            isAllSelected={false}
            isIndeterminate={false}
            onSelectAll={toggleSelectAll}
            isDraggable={isDraggable}
          />
        </table>
        <div className="py-20 flex flex-col items-center justify-center gap-3">
          <Music className="h-8 w-8 text-[var(--text-3)]" />
          <p className="text-[22px] text-[var(--text-3)]">
            {emptyTitle}
          </p>
          <p className="text-[13px] text-[var(--text-3)]">
            {emptyHint}
          </p>
        </div>
      </div>
    )
  }

  // ── Virtualized render ──
  const isLoadingMore = loading && songs.length > 0

  return (
    <div ref={listRef}>
      {/* above the rows and the headings, for its menus */}
      <div className="sticky left-0 z-30 @container">{toolbar}</div>
      <div ref={setHeadEdge} aria-hidden="true" />
      {/* the handle for dragging hangs in the margin, so that every list starts at the same edge */}
      <div className="song-list" data-stuck={stuck || undefined} style={{ minWidth: tableMinWidth, marginLeft: isDraggable ? -16 : undefined }}>
        <Draggable when={isDraggable} sensors={sensors} onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}
          overlay={
                    <DragOverlay dropAnimation={null}>
                      {activeDragSong ? (
                        <table
                          className="menu max-w-[480px] cursor-grabbing border-separate border-spacing-0"
                        >
                          <tbody>
                            <tr>
                              <td className="px-2 py-1.5">
                                <AlbumArt song={activeDragSong} size="sm" className="!w-12 !h-12 rounded-[6px]" />
                              </td>
                              <td className="px-2 py-1.5 pr-3">
                                <div className="text-[13px] font-medium text-[var(--text)] truncate max-w-[280px]">
                                  {activeDragSong.title}
                                </div>
                                <div className="text-[13px] text-[var(--text-2)] truncate max-w-[280px]">
                                  {activeDragSong.artist}{activeDragSong.album ? ` · ${activeDragSong.album}` : ""}
                                </div>
                              </td>
                              <td className="px-3 py-1.5 text-right text-[13px] text-[var(--text-3)] tabular-nums whitespace-nowrap">
                                {formatDuration(activeDragSong.duration)}
                              </td>
                            </tr>
                          </tbody>
                        </table>
                      ) : null}
                    </DragOverlay>
          }
        >
        <table className="w-full border-separate border-spacing-0" style={{ tableLayout: "fixed", minWidth: tableMinWidth }}>
          <colgroup>
            {isDraggable && <col style={{ width: 16 }} />}
            {selectMode && <col style={{ width: 40 }} />}
            {visibleColumns.map((col) => (
              <col
                key={col.id}
                style={{ width: col.id === "title" ? undefined : (columnConfig.widths[col.id] ?? col.defaultWidth) }}
              />
            ))}
          </colgroup>
          <TableHeader
            visibleColumns={visibleColumns}
            sortField={sortField}
            sortOrder={sortOrder}
            onSort={handleColumnSort}
            showCheckbox={selectMode}
            isAllSelected={isAllSelected}
            isIndeterminate={!isAllSelected && selectedIds.size > 0}
            onSelectAll={toggleSelectAll}
            isDraggable={isDraggable}
            onResize={handleResize}
            columnWidths={columnConfig.widths}
          />
          <tbody key={animKey} ref={rowsStart}>
            {/* Top spacer */}
            {topSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={tableColspan}
                  style={{ height: topSpacerHeight, padding: 0, border: 0, lineHeight: 0 }}
                />
              </tr>
            )}
            {/* Visible rows — wrapped in dnd-kit context when draggable */}
            {(() => {
              const rowContent = virtualItems.map((virtualRow) => {
                const song = songs[virtualRow.index]
                if (!song) return null
                return (
                  <SongRow
                    key={song.id}
                    song={song}
                    index={virtualRow.index}
                    visibleColumns={visibleColumns}
                    onPlay={onPlay}
                    isSelected={selectedIds.has(song.id) || contextMenu?.song.id === song.id}
                    onToggleSelect={(shiftKey, metaKey) => toggleSelectOne(song.id, shiftKey, metaKey)}
                    onContextMenu={(e) => handleContextMenuEvent(e, song, virtualRow.index)}
                    selectMode={selectMode}
                    onPlayNext={() => usePlayerStore.getState().playNext(song)}
                    onRemoveFromPlaylist={onRemoveFromPlaylist ? () => onRemoveFromPlaylist(song) : undefined}
                    onTrim={onTrim ? () => onTrim(song.id) : undefined}
                    isDraggable={isDraggable}
                  />
                )
              })

              if (isDraggable) {
                return (
                  <SortableContext items={songs.map(s => s.id)} strategy={verticalListSortingStrategy}>
                    {rowContent}
                  </SortableContext>
                )
              }
              return rowContent
            })()}
            {/* Bottom spacer */}
            {bottomSpacerHeight > 0 && (
              <tr aria-hidden="true">
                <td
                  colSpan={tableColspan}
                  style={{ height: bottomSpacerHeight, padding: 0, border: 0, lineHeight: 0 }}
                />
              </tr>
            )}
            {/* Load-more row */}
            {isLoadingMore && (
              <tr>
                <td colSpan={tableColspan} className="text-center py-4">
                  <span className="inline-flex items-center gap-2 text-[13px] text-[var(--text-3)]">
                    Loading more songs...
                  </span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </Draggable>

        {/* Load More — sentinel for IntersectionObserver + visible fallback button */}
        {hasMore && (
          <div className="py-3 flex flex-col items-center gap-2">
            <div ref={setSentinel} aria-hidden="true" className="h-px w-full" />
            {!loading && songs.length < totalCount && (
              <button
                type="button"
                onClick={() => fetchMore()}
                className="btn-sec btn-sm"
              >
                Load more ({songs.length} of {totalCount.toLocaleString()})
              </button>
            )}
          </div>
        )}

        {/* Song count footer */}
        <div className="text-center py-2.5 text-[13px] text-[var(--text-3)] ">
          Showing {songs.length} of {totalCount.toLocaleString()}
        </div>
      </div>

      <BulkTagDialog
        open={bulkTagDialogOpen}
        onOpenChange={setBulkTagDialogOpen}
        songIds={selectedIdsArray}
        onComplete={() => { setSelectedIds(new Set()); lastSelectedIndexRef.current = null }}
      />

      <AddToPlaylistDialog
        open={addToPlaylistDialogOpen}
        onOpenChange={setAddToPlaylistDialogOpen}
        songIds={playlistTargets}
        onComplete={() => releaseSelection(playlistTargets)}
      />

      {/* ── Selection-aware context menu (lifted from SongRow) ── */}
      {contextMenu && createPortal(
        <>
          <div
            className="fixed inset-0 z-40"
            onClick={closeContextMenu}
            onContextMenu={(e) => { e.preventDefault(); closeContextMenu() }}
          />
          <div
            ref={keepOnScreen}
            className="menu fixed z-50 min-w-[200px] max-w-[260px] py-1.5 max-h-[calc(100vh-16px)] overflow-y-auto"
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          >
            {/* Header: selection count */}
            {selectedIds.size > 1 && selectedIds.has(contextMenu.song.id) && (
              <div className="px-3.5 py-1.5 border-b border-[var(--hair)] mb-1">
                <span className="text-[13px] font-medium text-[var(--text-2)] tabular-nums">
                  {selectedIds.size} songs
                </span>
              </div>
            )}

            {/* Play Now */}
            <button
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
              onClick={ctxPlayNow}
            >
              <span className="w-4 h-4 flex items-center justify-center text-[var(--night-lit)]">▶</span>
              Play Now
            </button>

            {/* Play Next */}
            <button
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
              onClick={ctxPlayNext}
            >
              <span className="w-4 h-4 flex items-center justify-center text-[var(--text-2)]">↳</span>
              Play Next
            </button>

            {/* Add to Queue */}
            <button
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
              onClick={ctxAddToQueue}
            >
              <ListPlus className="h-3.5 w-3.5 text-[var(--text-2)]" />
              Add to Queue
            </button>

            <div className="h-px my-1 bg-[var(--hair)]" />

            {/* Add to Playlist */}
            <button
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
              onClick={() => {
                setPlaylistTargets(contextTargets.map((s) => s.id))
                closeContextMenu()
                setAddToPlaylistDialogOpen(true)
              }}
            >
              <ListPlus className="h-3.5 w-3.5 text-[var(--text-2)]" />
              Add to Playlist
            </button>

            {/* Add Tag — inline picker */}
            <div className="px-3.5 py-2">
              <div className="flex items-center gap-2 mb-1.5">
                <TagIcon className="h-3.5 w-3.5 text-[var(--text-2)]" />
                <span className="text-[13px] text-[var(--text)]">Add Tag</span>
              </div>
              <input
                value={contextTagSearch}
                onChange={(e) => setContextTagSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === ",") {
                    e.preventDefault()
                    ctxAddTag(contextTagSearch)
                  }
                  if (e.key === "Escape") closeContextMenu()
                }}
                placeholder="Type and press Enter…"
                className="w-full text-[13px] px-2.5 py-1.5 rounded-md bg-transparent border border-[var(--hair)] text-[var(--text)] placeholder:text-[var(--text-3)] focus:outline-none focus:border-[var(--night-lit)]"
                onClick={(e) => e.stopPropagation()}
                autoFocus
              />
              {/* Quick-pick existing tags */}
              {contextTagSearch === "" && (
                <div className="mt-1.5 max-h-[100px] overflow-y-auto">
                  {allTags.slice(0, 8).map((tag) => (
                    <button
                      key={tag.id}
                      className="w-full text-left px-2 py-1 text-[13px] text-[var(--text-2)] hover:bg-[var(--fill-soft)] rounded transition-colors"
                      onClick={(e) => { e.stopPropagation(); ctxAddTag(tag.name) }}
                    >
                      {tag.name}
                      <span className="ml-1 text-[var(--text-3)] tabular-nums">{tag.song_count}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Remove from Playlist (playlist view only) */}
            {onRemoveFromPlaylist && (
              <>
                <div className="h-px my-1 bg-[var(--hair)]" />
                <button
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--danger)] hover:bg-[var(--danger)]/10 transition-colors text-left"
                  onClick={ctxRemoveFromPlaylist}
                >
                  <X className="h-3.5 w-3.5" />
                  Remove from Playlist
                </button>
              </>
            )}

            {/* Edit Tags / Edit Song (single-song actions) */}
            {contextTargets.length === 1 && (
              <>
                <div className="h-px my-1 bg-[var(--hair)]" />
                <button
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
                  onClick={() => { const song = contextTargets[0]; closeContextMenu(); setContextEditSong(song) }}
                >
                  <Pencil className="h-3.5 w-3.5 text-[var(--text-2)]" />
                  Edit Song
                </button>
                <button
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
                  onClick={() => { const song = contextTargets[0]; closeContextMenu(); setContextTagSong(song) }}
                >
                  <TagIcon className="h-3.5 w-3.5 text-[var(--text-2)]" />
                  Edit Tags
                </button>
                {onTrim && (
                  <button
                    className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--text)] hover:bg-[var(--fill-soft)] transition-colors text-left"
                    onClick={() => { const song = contextTargets[0]; closeContextMenu(); onTrim(song.id) }}
                  >
                    <Scissors className="h-3.5 w-3.5 text-[var(--text-2)]" />
                    Trim
                  </button>
                )}
              </>
            )}

            {/* Delete */}
            <div className="h-px my-1 bg-[var(--hair)]" />
            <button
              className="w-full flex items-center gap-2.5 px-3.5 py-2 text-[13px] text-[var(--danger)] hover:bg-[var(--danger)]/10 transition-colors text-left"
              onClick={ctxDelete}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Delete
            </button>
          </div>
        </>,
        document.body,
      )}

      {/* Edit Song dialog (from right-click context menu) */}
      {contextEditSong && (
        <EditSongDialog
          song={contextEditSong}
          open={true}
          onOpenChange={(open) => { if (!open) setContextEditSong(null) }}
        />
      )}

      {/* Tag Editor dialog (from right-click context menu) */}
      {contextTagSong && (
        <TagEditor
          songId={contextTagSong.id}
          songTitle={contextTagSong.title}
          // the list's own copy, which gets the new tags
          currentTags={songs.find((s) => s.id === contextTagSong.id)?.tags ?? contextTagSong.tags}
          open={true}
          onOpenChange={(open) => { if (!open) setContextTagSong(null) }}
        />
      )}
    </div>
  )
}
