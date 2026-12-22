import type { Song } from "@/types"
import { formatDuration, formatLabel } from "@/lib/utils"
import { displayArtist } from "@/lib/displayArtist"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { Equalizer } from "@/components/ui/Equalizer"
import { AuroraPlayButton } from "@/components/player/AuroraPlayButton"
import { TagList } from "@/components/tags/TagList"
import { Cloud } from "lucide-react"
import type { SortField } from "./SongTable"
import { useAddonStore } from "@/stores/addonStore"
import { addonName } from "@/lib/addonName"
import { formatRelativeTime, formatFullDate } from "@/lib/relativeTime"

// ── Column ID type ──
export type ColumnId = "index" | "title" | "type" | "duration" | "artist" | "album" | "year" | "genre" | "plays" | "last_played" | "tags"

// ── Cell context — everything a cell render function needs ──
export interface CellCtx {
  isCurrentSong: boolean
  isCurrentlyPlaying: boolean
  isSelected: boolean
  index: number
  hasFile: boolean
  isAddon: boolean
  selectMode: boolean
  inQueue: boolean
  // Callbacks
  onPlay: (e?: React.MouseEvent) => void
  onToggleSelect: (shiftKey: boolean, metaKey?: boolean) => void
  onDelete: () => void
  onAddToQueue: (e: React.MouseEvent) => void
  onEditTags: () => void
  onEditSong: () => void
  onPlayNext?: () => void
  onAddToPlaylist?: () => void
  onTrim?: () => void
  onRemoveFromPlaylist?: () => void
}

// ── Column definition ──
export interface ColumnDef {
  id: ColumnId
  label: string
  fixed?: boolean
  sortable?: SortField
  defaultWidth?: number
  minWidth?: number
  headerClassName?: string
  cellClassName?: string
  render: (song: Song, ctx: CellCtx) => React.ReactNode
}

// ── Column registry ──
export const COLUMN_REGISTRY: ColumnDef[] = [
  {
    id: "index",
    label: "#",
    fixed: true,
    defaultWidth: 48,
    minWidth: 40,
    headerClassName: "w-12 text-center",
    cellClassName: "px-4 py-2 w-12 text-center",
    render: (song, ctx) => (
      <>
        <span className="relative z-10 flex items-center justify-center">
          {ctx.isCurrentSong ? (
            <Equalizer playing={ctx.isCurrentlyPlaying} />
          ) : (
            <span className="text-xs tabular-nums transition-opacity duration-150 group-hover:opacity-0 select-none">
              {ctx.index + 1}
            </span>
          )}
        </span>
        {!ctx.isCurrentSong && (
          <span className="absolute inset-0 z-20 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity duration-150">
            <AuroraPlayButton
              variant="row"
              isPlaying={false}
              onClick={(e) => { e.stopPropagation(); ctx.onPlay() }}
              ariaLabel={`Play ${song.title}`}
            />
          </span>
        )}
      </>
    ),
  },
  {
    id: "title",
    label: "Title",
    fixed: true,
    sortable: "title",
    defaultWidth: 300,
    minWidth: 200,
    cellClassName: "px-4 py-2",
    render: (song, ctx) => (
      <>
        <div className="relative z-10 flex items-center gap-3 min-w-0">
          <AlbumArt song={song} size="sm" className="aurora-rim" />
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`truncate text-[14px] font-medium leading-tight ${
                  ctx.isCurrentSong ? "text-white/90" : "text-[var(--aurora-text)]"
                }`}
              >
                {song.title || "Untitled"}
              </span>
              {ctx.isAddon && (
                <span
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[11px] font-medium tracking-wide flex-shrink-0"
                  style={{
                    background: "var(--aurora-surface-inset)",
                    color: "var(--aurora-text-secondary)",
                    border: "1px solid var(--aurora-rim)",
                  }}
                >
                  <Cloud className="h-2.5 w-2.5" />
                  {addonName(song.source, useAddonStore.getState().addons)}
                </span>
              )}
            </div>
            <span className="truncate text-[12px] text-[var(--aurora-text-secondary)] mt-0.5">
              {displayArtist(song)}
            </span>
          </div>
        </div>
      </>
    ),
  },
  {
    id: "type",
    label: "Type",
    sortable: "file_format",
    defaultWidth: 64,
    minWidth: 48,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[12px]",
    render: (song) => (
      <>
        <span className="relative z-10">
          {song.file_format ? (
            <span
              className="inline-block px-1.5 py-0.5 rounded text-[11px] font-medium uppercase tracking-wide"
              style={{
                background: "var(--aurora-surface-inset)",
                color: "var(--aurora-text-secondary)",
                border: "1px solid var(--aurora-rim)",
              }}
            >
              {formatLabel(song.file_format)}
            </span>
          ) : (
            <span className="text-[var(--aurora-text-tertiary)]">—</span>
          )}
        </span>
      </>
    ),
  },
  {
    id: "duration",
    label: "Duration",
    sortable: "duration",
    defaultWidth: 80,
    minWidth: 64,
    headerClassName: "w-20",
    cellClassName: "relative px-4 py-2 w-20 text-[12px] text-[var(--aurora-text-secondary)] tabular-nums",
    render: (_song) => (
      <>
        <span className="relative z-10 tabular-nums whitespace-nowrap">
          {formatDuration(_song.duration)}
        </span>
      </>
    ),
  },
  {
    id: "artist",
    label: "Artist",
    sortable: "artist",
    defaultWidth: 160,
    minWidth: 100,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <>
        <span className="relative z-10 truncate text-[var(--aurora-text-secondary)]">
          {displayArtist(song)}
        </span>
      </>
    ),
  },
  {
    id: "album",
    label: "Album",
    sortable: "album",
    defaultWidth: 160,
    minWidth: 100,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <>
        <span className="relative z-10 inline-block truncate max-w-full text-[var(--aurora-text-secondary)]">
          {song.album || "—"}
        </span>
      </>
    ),
  },
  {
    id: "year",
    label: "Year",
    defaultWidth: 64,
    minWidth: 56,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[12px] text-[var(--aurora-text-secondary)] tabular-nums",
    render: (song) => (
      <span className="relative z-10 tabular-nums whitespace-nowrap">{song.year || "—"}</span>
    ),
  },
  {
    id: "genre",
    label: "Genre",
    defaultWidth: 120,
    minWidth: 80,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <span className="relative z-10 inline-block truncate max-w-full text-[var(--aurora-text-secondary)]">
        {song.genre || "—"}
      </span>
    ),
  },
  {
    id: "plays",
    label: "Plays",
    defaultWidth: 64,
    minWidth: 52,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[12px] text-[var(--aurora-text-secondary)] tabular-nums",
    render: (song) => (
      <span className="relative z-10 tabular-nums whitespace-nowrap">{song.play_count ?? 0}</span>
    ),
  },
  {
    id: "last_played",
    label: "Last played",
    defaultWidth: 104,
    minWidth: 88,
    headerClassName: "whitespace-nowrap",
    cellClassName: "relative px-4 py-2 text-[12px] text-[var(--aurora-text-secondary)] tabular-nums",
    render: (song) => (
      <span
        className="relative z-10 tabular-nums whitespace-nowrap"
        title={formatFullDate(song.last_played_at) || undefined}
      >
        {formatRelativeTime(song.last_played_at)}
      </span>
    ),
  },
  {
    id: "tags",
    label: "Tags",
    defaultWidth: 200,
    minWidth: 100,
    headerClassName: "max-w-[200px]",
    cellClassName: "relative px-4 py-2 max-w-[200px]",
    render: (song) => (
      <>
        <div className="relative z-10">
          <TagList tags={song.tags} />
        </div>
      </>
    ),
  },
]

// ── Helpers ──

const COLUMN_MAP = new Map(COLUMN_REGISTRY.map((c) => [c.id, c]))

/** Get column definition by ID. Throws if not found. */
export function getColumn(id: ColumnId): ColumnDef {
  const col = COLUMN_MAP.get(id)
  if (!col) throw new Error(`Unknown column: ${id}`)
  return col
}

/** All column IDs in registry order. */
export const ALL_COLUMN_IDS: ColumnId[] = COLUMN_REGISTRY.map((c) => c.id)

/** Fixed column IDs (cannot hide or reorder). */
export const FIXED_COLUMN_IDS: ColumnId[] = COLUMN_REGISTRY.filter((c) => c.fixed).map((c) => c.id)

/** Toggleable column IDs (can hide/reorder). */
export const TOGGLEABLE_COLUMN_IDS: ColumnId[] = COLUMN_REGISTRY.filter((c) => !c.fixed).map((c) => c.id)

/** Default column order (all columns, registry order). */
export const DEFAULT_ORDER: ColumnId[] = [...ALL_COLUMN_IDS]

/** Optional columns: hidden until the user turns them on. */
export const OPTIONAL_COLUMN_IDS: ColumnId[] = ["year", "genre", "plays", "last_played"]

/** Default hidden columns (the optional ones). */
export const DEFAULT_HIDDEN: ColumnId[] = [...OPTIONAL_COLUMN_IDS]
