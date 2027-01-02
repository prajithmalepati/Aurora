import type { Song } from "@/types"
import { FIXED_COLUMN_IDS, minWidthOf, type ColumnId } from "@/lib/columns"
import { formatDuration, formatLabel } from "@/lib/utils"
import { displayArtist } from "@/lib/displayArtist"
import { comesWithAurora, OPUS } from "@/lib/songSource"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { SourceMark } from "@/components/songs/SourceMark"
import { Equalizer } from "@/components/ui/Equalizer"
import { AuroraPlayButton } from "@/components/player/AuroraPlayButton"
import { MoreButton } from "@/components/menu/MoreButton"
import type { Target } from "@/lib/menuTarget"
import { TagList } from "@/components/tags/TagList"
import type { SortField } from "./SongTable"
import { formatRelativeTime, formatFullDate } from "@/lib/relativeTime"

// ── Cell context — everything a cell render function needs ──
export interface CellCtx {
  isCurrentSong: boolean
  isCurrentlyPlaying: boolean
  index: number
  onPlay: (e?: React.MouseEvent) => void
  /** then the artist is not said under the title */
  artistShown: boolean
  menuTarget?: () => Target
}

// ── Column definition ──
export interface ColumnDef {
  id: ColumnId
  label: string
  fixed: boolean
  sortable?: SortField
  defaultWidth?: number
  minWidth: number
  headerClassName?: string
  cellClassName?: string
  render: (song: Song, ctx: CellCtx) => React.ReactNode
}

/** What a song is in; one of a source that comes with Aurora is asked for in what this window plays. */
const formatOf = (song: Song) =>
  song.file_format ? formatLabel(song.file_format) : comesWithAurora(song.source) ? (OPUS ? "OPUS" : "AAC") : null

/** A new column in lib/columns.ts does not compile until it has a look here. */
const LOOKS: Record<ColumnId, Omit<ColumnDef, "id" | "fixed" | "minWidth">> = {
  index: {
    label: "#",
    defaultWidth: 48,
    headerClassName: "w-12 text-center",
    cellClassName: "px-4 py-2 w-12 text-center",
    render: (song, ctx) => (
      <>
        <span className="relative z-10 flex items-center justify-center">
          {ctx.isCurrentSong ? (
            <Equalizer playing={ctx.isCurrentlyPlaying} />
          ) : (
            <span className="text-[13px] tabular-nums transition-opacity duration-150 group-hover:opacity-0 select-none">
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
  title: {
    label: "Title",
    sortable: "title",
    defaultWidth: 300,
    cellClassName: "px-4 py-2",
    render: (song, ctx) => (
      <>
        <div className="relative z-10 flex items-center gap-3 min-w-0">
          <AlbumArt song={song} size="sm" className="shadow-[inset_0_0_0_1px_var(--hair)]" />
          <div className="flex flex-col min-w-0">
            <div className="flex items-center gap-1.5">
              <span
                className={`truncate text-[14px] font-medium leading-tight ${
                  ctx.isCurrentSong ? "text-[var(--night-lit)]" : "text-[var(--text)]"
                }`}
              >
                {song.title || "Untitled"}
              </span>
              <SourceMark song={song} />
            </div>
            {(!ctx.artistShown || song.line) && (
              <span className="truncate text-[13px] text-[var(--text-2)] mt-0.5">
                {!ctx.artistShown && displayArtist(song)}
                {song.line && <span className="text-[var(--text-3)]">{ctx.artistShown ? "" : " · "}“{song.line}”</span>}
              </span>
            )}
          </div>
          {ctx.menuTarget && <MoreButton target={ctx.menuTarget} label={`More for ${song.title}`} className="ml-auto" />}
        </div>
      </>
    ),
  },
  type: {
    label: "Type",
    sortable: "file_format",
    defaultWidth: 64,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <>
        <span className="relative z-10">
          {formatOf(song) ? (
            <span
              className="text-[var(--text-2)]"
            >
              {formatOf(song)}
            </span>
          ) : (
            <span className="text-[var(--text-3)]">—</span>
          )}
        </span>
      </>
    ),
  },
  duration: {
    label: "Duration",
    sortable: "duration",
    defaultWidth: 96,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px] text-[var(--text-2)] tabular-nums",
    render: (_song) => (
      <>
        <span className="relative z-10 tabular-nums whitespace-nowrap">
          {formatDuration(_song.duration)}
        </span>
      </>
    ),
  },
  artist: {
    label: "Artist",
    sortable: "artist",
    defaultWidth: 160,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <>
        <span className="relative z-10 block truncate text-[var(--text-2)]">
          {displayArtist(song)}
        </span>
      </>
    ),
  },
  album: {
    label: "Album",
    sortable: "album",
    defaultWidth: 160,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <>
        <span className="relative z-10 block truncate text-[var(--text-2)]">
          {song.album}
        </span>
      </>
    ),
  },
  year: {
    label: "Year",
    defaultWidth: 64,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px] text-[var(--text-2)] tabular-nums",
    render: (song) => (
      <span className="relative z-10 tabular-nums whitespace-nowrap">{song.year || "—"}</span>
    ),
  },
  genre: {
    label: "Genre",
    defaultWidth: 120,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px]",
    render: (song) => (
      <span className="relative z-10 block truncate text-[var(--text-2)]">
        {song.genre || "—"}
      </span>
    ),
  },
  plays: {
    label: "Plays",
    defaultWidth: 64,
    headerClassName: "",
    cellClassName: "relative px-4 py-2 text-[13px] text-[var(--text-2)] tabular-nums",
    render: (song) => (
      <span className="relative z-10 tabular-nums whitespace-nowrap">{song.play_count ?? 0}</span>
    ),
  },
  last_played: {
    label: "Last played",
    defaultWidth: 104,
    headerClassName: "whitespace-nowrap",
    cellClassName: "relative px-4 py-2 text-[13px] text-[var(--text-2)] tabular-nums",
    render: (song) => (
      <span
        className="relative z-10 tabular-nums whitespace-nowrap"
        title={formatFullDate(song.last_played_at) || undefined}
      >
        {formatRelativeTime(song.last_played_at)}
      </span>
    ),
  },
  tags: {
    label: "Tags",
    defaultWidth: 200,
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
}

export const getColumn = (id: ColumnId): ColumnDef => ({ id, ...LOOKS[id], fixed: FIXED_COLUMN_IDS.includes(id), minWidth: minWidthOf(id) })
