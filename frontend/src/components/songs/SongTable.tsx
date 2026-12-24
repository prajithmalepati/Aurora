import { useState, useRef, useEffect, useLayoutEffect, useCallback, useMemo } from "react"
import { bringIn, useListWindow } from "@/lib/listWindow"
import { useSongStore } from "@/stores/songStore"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { songsTarget } from "@/components/menu/targets"
import { MoreButton } from "@/components/menu/MoreButton"
import { useColumnStore, type ColumnContext } from "@/stores/columnStore"
import type { Song } from "@/types"
import { SongRow, type RowActions } from "./SongRow"
import { getColumn, type ColumnId, type ColumnDef, DEFAULT_ORDER } from "./columns"

import { Skeleton } from "@/components/ui/skeleton"
import { formatDuration } from "@/lib/utils"
import { ColumnPicker } from "./ColumnPicker"
import { AlbumArt } from "./AlbumArt"
import { ChevronUp, ChevronDown } from "lucide-react"
import { Nothing } from "@/components/ui/Nothing"
import type { Place } from "@/lib/emptyPlace"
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
import { useShownRow } from "./useShownRow"

interface SongTableProps {
  songs: Song[]
  loading?: boolean
  error?: string | null
  onPlay?: (song: Song, index: number) => void
  animKey?: number
  /** The page's own controls, on the line with Select and Sort. */
  tools?: React.ReactNode
  showSort?: boolean
  columnContext?: ColumnContext
  /** When true, songs are the complete set (no pagination). Disables "Load more" and shows songs.length as total. */
  disableInfiniteScroll?: boolean
  // Playlist-mode optional props (passed through to SongRow)
  onRemoveFromPlaylist?: (songs: Song[]) => void
  onTrim?: (songId: number) => void
  /** What the list says when it holds no song, and what its button does. */
  nothing?: Place
  onNothing?: () => void
  /** Reads the songs again after they could not be read; the library's list when not given. */
  onRetry?: () => void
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

function TableHeader({ visibleColumns, sortField, sortOrder, onSort, showCheckbox, isAllSelected, isIndeterminate, onSelectAll, isDraggable, onResize, columnWidths }: TableHeaderProps) {
  const SortArrow = sortOrder === "asc" ? ChevronUp : ChevronDown

  // Resize state
  const [pulled, setPulled] = useState<ColumnId | null>(null)
  const resizingRef = useRef<{ id: ColumnId; startX: number; startWidth: number } | null>(null)

  const handleResizeStart = useCallback((e: React.MouseEvent, col: ColumnDef) => {
    e.preventDefault()
    e.stopPropagation()
    const startWidth = columnWidths?.[col.id] ?? col.defaultWidth ?? 100
    resizingRef.current = { id: col.id, startX: e.clientX, startWidth }
    setPulled(col.id)

    const handleMouseMove = (ev: MouseEvent) => {
      if (!resizingRef.current) return
      const delta = ev.clientX - resizingRef.current.startX
      const newWidth = Math.max(resizingRef.current.startWidth + delta, col.minWidth ?? 48)
      onResize?.(resizingRef.current.id, newWidth)
    }

    const handleMouseUp = () => {
      resizingRef.current = null
      setPulled(null)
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
      <tr className="group/head">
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
          const active = !!col.sortable && sortField === col.sortable
          const isResizable = !!onResize && !col.fixed
          return (
            <th
              key={col.id}
              className={`${HEADER_CLASS} ${col.headerClassName ?? ""} song-head sticky top-0 z-[25]`}
              aria-sort={active ? (sortOrder === "asc" ? "ascending" : "descending") : undefined}
            >
              {col.sortable ? (
                /* the arrow has its place right behind the word, shown or not, so that nothing shifts */
                <button
                  type="button"
                  onClick={() => onSort(col.sortable!)}
                  className={`group/sort relative -my-1 -ml-2 cursor-pointer select-none rounded-[10px] py-1 pl-2 pr-[18px] font-medium transition-colors duration-150 hover:bg-[var(--fill-soft)] focus-visible:bg-[var(--fill-soft)] ${active ? "text-[var(--text)]" : "hover:text-[var(--text-2)]"}`}
                >
                  {col.label}
                  <SortArrow
                    aria-hidden="true"
                    className={`absolute right-1 top-1/2 h-3 w-3 -translate-y-1/2 ${active ? "" : "opacity-0 group-hover/sort:opacity-50 group-focus-visible/sort:opacity-50"}`}
                  />
                </button>
              ) : (
                col.label
              )}
              {/* The width's grip: a hairline, with more room than that to take hold of */}
              {isResizable && (
                <div
                  data-grip
                  data-pulled={pulled === col.id || undefined}
                  className="group/grip absolute inset-y-0 right-0 z-10 flex w-2 cursor-col-resize justify-center opacity-0 group-hover/head:opacity-100 data-[pulled]:opacity-100"
                  onMouseDown={(e) => handleResizeStart(e, col)}
                  onDoubleClick={() => handleDoubleClick(col)}
                >
                  <span className="h-3.5 w-px self-center bg-[var(--hair-2)] group-data-[pulled]/grip:bg-[var(--night-lit)]" />
                </div>
              )}
            </th>
          )
        })}
      </tr>
    </thead>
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

/** Only a playlist has an order of its own, and it does not know when its songs were added. */
const sortsHere = (value: string, context: ColumnContext) =>
  value.startsWith("position") ? context === "playlist" : !value.startsWith("created_at") || context !== "playlist"

function SortDropdown({ value, onChange, context }: { value: string; onChange: (v: string) => void; context: ColumnContext }) {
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
        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-[13px] font-medium transition-colors duration-150 ${
          open
            ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
            : "text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-[var(--fill-soft)]"
        }`}
      >
        {currentLabel}
        <ChevronDown className="h-3.5 w-3.5" />
      </button>

      {open && (
        <div
          ref={panelRef}
          className="menu absolute right-0 top-full mt-1 z-50 min-w-[180px] max-h-[min(420px,44vh)] overflow-y-auto p-1.5"
        >
          {SORT_OPTIONS.filter((opt) => sortsHere(opt.value, context)).map((opt) => (
            <button
              key={opt.value}
              onClick={() => { onChange(opt.value); setOpen(false) }}
              className="menu-item !min-h-[30px] !text-[13px]"
              data-on={value === opt.value || undefined}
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
  songs, loading = false, error = null, onPlay, animKey, tools, showSort = true, columnContext: _columnContext, disableInfiniteScroll = false,
  onRemoveFromPlaylist, onTrim,
  nothing = { kind: "library" }, onNothing, onRetry,
  isDraggable, onReorder,
  sortField: externalSortField, sortOrder: externalSortOrder, onSortChange,
}: SongTableProps) {
  const storeSortField = useSongStore((state) => state.sortField)
  const storeSortOrder = useSongStore((state) => state.sortOrder)
  const sortSongs = useSongStore((state) => state.sortSongs)
  const askedSort = useSongStore((state) => state.asked)
  const storeOffset = useSongStore((state) => state.offset)
  // the library's list is being read again (not its next page)
  const rereading = useSongStore((state) => state.loading && state.offset === 0) && !disableInfiniteScroll
  // Use external sort when provided (playlist mode), otherwise store
  const sortField = (externalSortField ?? storeSortField) as SortField
  const sortOrder = externalSortOrder ?? storeSortOrder
  const storeTotalCount = useSongStore((state) => state.totalCount)
  const storeHasMore = useSongStore((state) => state.hasMore)
  const fetchMore = useSongStore((state) => state.fetchMore)
  const totalCount = disableInfiniteScroll ? songs.length : storeTotalCount
  const hasMore = disableInfiniteScroll ? false : storeHasMore

  const playSong = usePlayerStore((s) => s.playSong)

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

  /** After an action on `ids`: a selection it was about is done with, any other stays. */
  const releaseSelection = (ids: number[]) => {
    setSelectedIds((prev) => {
      if (!ids.some((id) => prev.has(id))) return prev
      lastSelectedIndexRef.current = null
      return new Set()
    })
  }

  /** What a row's menu is about: the selection when the row is in it, else the row's song. */
  const menuTarget = (song: Song, index: number) => {
    const several = selectedIds.size > 1 && selectedIds.has(song.id)
    const targets = several ? songs.filter((s) => selectedIds.has(s.id)) : [song]
    let play: (() => void) | undefined
    if (!several && isPlayable(song)) play = onPlay ? () => onPlay(song, index) : () => playSong(song, songs)
    return songsTarget(targets, {
      onAlbumPage: columnContext === "album",
      play,
      removeFromPlaylist: onRemoveFromPlaylist,
      trim: onTrim && (() => onTrim(song.id)),
      done: () => releaseSelection(targets.map((s) => s.id)),
    })
  }

  // the rows get these once; what they reach is looked up when a row asks
  const latest = useRef({ onPlay, toggleSelectOne, menuTarget })
  useLayoutEffect(() => {
    latest.current = { onPlay, toggleSelectOne, menuTarget }
  })
  const [rowActions] = useState<RowActions>(() => ({
    play: (song, index) => {
      latest.current.onPlay?.(song, index)
      return latest.current.onPlay !== undefined
    },
    toggleSelect: (songId, shiftKey, metaKey) => latest.current.toggleSelectOne(songId, shiftKey, metaKey),
    menuTarget: (song, index) => latest.current.menuTarget(song, index),
  }))
  const songIds = useMemo(() => (isDraggable ? songs.map((s) => s.id) : []), [isDraggable, songs])

  function handleColumnSort(field: SortField) {
    if (onSortChange) {
      onSortChange(field)
    } else if (field === (askedSort?.field ?? sortField)) {
      // a second press before the answer is about the order asked for
      sortSongs(field, (askedSort?.order ?? sortOrder) === "asc" ? "desc" : "asc")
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

  // with several ticked, the menu of any of them is the menu of all
  const ticked = selectMode ? songs.findIndex((s) => selectedIds.has(s.id)) : -1

  const toolbar = (
    (showSort || selectMode) ? (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 pb-2 shrink-0">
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
        className={`-ml-2.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[10px] text-[13px] font-medium transition-colors duration-150 ${
          selectMode
            ? "text-[var(--night-lit)] bg-[var(--night-lit)]/10"
            : "text-[var(--text-3)] hover:text-[var(--text-2)] hover:bg-[var(--fill-soft)]"
        }`}
      >
        {selectMode ? "Done" : "Select"}
      </button>
      {ticked >= 0 && (
        <div className="-ml-2 flex items-center gap-1">
          <span className="text-[13px] tabular-nums text-[var(--text-2)]" aria-live="polite">{selectedIds.size} selected</span>
          <MoreButton target={() => menuTarget(songs[ticked], ticked)} label="More for the selection" className="!opacity-100" />
        </div>
      )}
      {tools && <div className="mr-auto flex items-center gap-4">{tools}</div>}
      {showSort && (
      <div className="ml-auto flex items-center gap-2">
        <span className="text-[13px] text-[var(--text-3)]">Sort</span>
        <SortDropdown value={sortDropdownValue} onChange={handleSortSelect} context={columnContext} />
        <ColumnPicker columnContext={columnContext} noRoom={noRoom.split(",")} />
      </div>
      )}
    </div>
    ) : null
  )

  // ── Only the rows near the view are drawn ──
  const { start: rowsStart, anchor, scroller, virtualizer: rowVirtualizer, items: virtualItems, before: topSpacerHeight, after: bottomSpacerHeight } =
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
      const row = rowVirtualizer.measurementsCache[index]
      if (!row || !scroller) return
      const covered = parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
      const top = bringIn(row, { top: scroller.scrollTop, height: scroller.clientHeight, covered })
      if (top === null) return
      // The browser's own scroll, not the list's `scrollToIndex`: that one is held on to for five seconds when the user
      // scrolls during it, and takes them back to the song as soon as the list moves (a panel opens). A long way is
      // jumped: WebKit ends a smooth scroll early when rows are drawn during it
      const near = Math.abs(top - scroller.scrollTop) < scroller.clientHeight
      scroller.scrollTo({ top, behavior: near && !prefersReduced ? "smooth" : "auto" })
    }, 100)
    return () => clearTimeout(timer)
  }, [currentSongId, songs, rowVirtualizer, scroller])

  useShownRow({ songs, loading, paged: !disableInfiniteScroll, virtualizer: rowVirtualizer, scroller, anchor })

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
      // under a head that stays
      rootMargin: root.querySelector(".shelf-head") ? "-68px 0px 0px" : "0px",
    })
    observer.observe(headEdge!)
    return () => observer.disconnect()
  }, [headEdge])

  // A new order in a list that was scrolled past its top begins at the top: before it is painted
  const sortedBy = `${sortField} ${sortOrder}`
  const wasSortedBy = useRef(sortedBy)
  useLayoutEffect(() => {
    if (sortedBy === wasSortedBy.current) return
    wasSortedBy.current = sortedBy
    const scroll = headEdge?.closest("[data-scroll-main]")
    const head = headEdge?.parentElement?.querySelector("thead th")
    if (!scroll || !head) return
    const past = head.getBoundingClientRect().top - headEdge!.getBoundingClientRect().top
    if (past > 1) scroll.scrollTop -= past
  }, [sortedBy, headEdge])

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
            {/* in the shape of the rows to come: the cover and two lines under the title, a short line elsewhere */}
            {[...Array(6)].map((_, i) => (
              <tr key={i} className="h-14">
                {isDraggable && <td />}
                {visibleColumns.map((col) => (
                  <td key={col.id} className="px-4 py-2">
                    {col.id === "title" ? (
                      <div className="flex items-center gap-3">
                        <Skeleton className="h-10 w-10 flex-none rounded-md" />
                        <div className="space-y-2">
                          <Skeleton className="h-3.5 w-48 max-w-full" />
                          <Skeleton className="h-3 w-32 max-w-full" />
                        </div>
                      </div>
                    ) : (
                      <Skeleton className={`h-3 ${col.id === "index" ? "mx-auto w-3" : "w-3/5"}`} />
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    )
  }

  // with nothing to show, the headings and the tools go
  if (error || songs.length === 0) {
    return (
      <div ref={listRef}>
        {tools && <div className="flex flex-wrap items-center gap-4 px-4 pb-2">{tools}</div>}
        {error ? (
          <Nothing place={{ kind: "unreadable", what: "songs" }} onAction={onRetry ?? (() => void useSongStore.getState().refetchSongs())} />
        ) : (
          <Nothing place={nothing} onAction={onNothing} />
        )}
      </div>
    )
  }

  // ── Virtualized render ──
  const isLoadingMore = loading && songs.length > 0 && storeOffset > 0

  return (
    <div ref={listRef}>
      {/* above the rows and the headings, for its menus */}
      <div className="song-tools sticky left-0 z-30 @container">{toolbar}</div>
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
          {/* the same rows until the new ones are here; a slow answer dims them */}
          <tbody key={animKey} ref={rowsStart} data-waiting={rereading || undefined}>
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
                    isSelected={selectedIds.has(song.id)}
                    selectMode={selectMode}
                    actions={rowActions}
                    isDraggable={isDraggable}
                  />
                )
              })

              if (isDraggable) {
                return (
                  <SortableContext items={songIds} strategy={verticalListSortingStrategy}>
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

      </div>

    </div>
  )
}
