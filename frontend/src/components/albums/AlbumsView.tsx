import { useEffect, useState, useCallback } from "react"
import type { AlbumInfo, AlbumDetail, ApiResponse, Song } from "@/types"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"
import { api, getBaseUrl, withToken } from "@/lib/api"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { Disc3, Play, Shuffle, ChevronLeft, Music } from "lucide-react"
import { CoverImage } from "@/components/ui/CoverImage"
import { useListWindow } from "@/lib/listWindow"

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return ""
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s}s`
  return `${s}s`
}

export function AlbumsView() {
  const playSong = usePlayerStore((s) => s.playSong)

  // Albums list state
  const [albums, setAlbums] = useState<AlbumInfo[]>([])
  const [albumsLoading, setAlbumsLoading] = useState(true)
  const [albumsError, setAlbumsError] = useState<string | null>(null)

  // Selected album detail state
  const [selectedAlbum, setSelectedAlbum] = useState<AlbumDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)

  // Fetch albums on mount
  useEffect(() => {
    api
      .get<ApiResponse<AlbumInfo[]>>("/albums")
      .then((res) => {
        setAlbums(res.data)
        setAlbumsLoading(false)
      })
      .catch((err: Error) => {
        setAlbumsError(err.message)
        setAlbumsLoading(false)
      })
  }, [])

  // Fetch album detail
  const fetchAlbumDetail = useCallback((albumName: string) => {
    setDetailLoading(true)
    setDetailError(null)
    const encoded = encodeURIComponent(albumName)
    api
      .get<ApiResponse<AlbumDetail>>(`/albums/${encoded}`)
      .then((res) => {
        setSelectedAlbum(res.data)
        setDetailLoading(false)
      })
      .catch((err: Error) => {
        setDetailError(err.message)
        setDetailLoading(false)
      })
  }, [])

  // Play all songs in an album
  const handlePlayAlbum = useCallback(
    (albumName: string) => {
      const encoded = encodeURIComponent(albumName)
      api
        .get<ApiResponse<AlbumDetail>>(`/albums/${encoded}`)
        .then((res) => {
          const playable = res.data.songs.filter(isPlayable)
          if (playable.length > 0) {
            playSong(playable[0], playable)
          }
        })
        .catch(() => {})
    },
    [playSong]
  )

  // Shuffle play album
  const handleShuffleAlbum = useCallback(
    (albumName: string) => {
      const encoded = encodeURIComponent(albumName)
      api
        .get<ApiResponse<AlbumDetail>>(`/albums/${encoded}`)
        .then((res) => {
          const playable = res.data.songs.filter(isPlayable)
          if (playable.length > 0) {
            const shuffled = [...playable].sort(() => Math.random() - 0.5)
            playSong(shuffled[0], shuffled)
          }
        })
        .catch(() => {})
    },
    [playSong]
  )

  // Album detail view
  if (selectedAlbum) {
    return (
      <AlbumDetail
        album={selectedAlbum}
        loading={detailLoading}
        error={detailError}
        onBack={() => setSelectedAlbum(null)}
        onPlaySong={playSong}
      />
    )
  }

  // Albums grid
  return (
    <div className="p-4 sm:px-10 sm:pt-8 sm:pb-6 max-w-[1400px] mx-auto">
      <div className="flex items-center gap-3 mb-6">
        <Disc3 className="h-5 w-5 text-[var(--night-lit)]" strokeWidth={1.5} />
        <h1 className="view-title text-[var(--text)]">
          Albums
        </h1>
        {!albumsLoading && (
          <span className="text-[13px] font-medium text-[var(--text-2)] ml-auto">
            {albums.length} {albums.length === 1 ? "album" : "albums"}
          </span>
        )}
      </div>

      {albumsLoading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="flex flex-col gap-2">
              <Skeleton className="aspect-square w-full rounded-lg" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-3 w-1/2" />
            </div>
          ))}
        </div>
      ) : albumsError ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3">
          <Music className="h-8 w-8 text-[var(--text-3)]" strokeWidth={1.5} />
          <p className="text-[13px] text-[var(--danger)]">{albumsError}</p>
        </div>
      ) : albums.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3">
          <Music className="h-8 w-8 text-[var(--text-3)]" strokeWidth={1.5} />
          <p className="text-[14px] text-[var(--text-3)]">
            No albums yet — add some songs to get started
          </p>
        </div>
      ) : (
        <AlbumGrid
          albums={albums}
          card={(album) => (
            <AlbumCard
              key={`${album.album_name}-${album.album_artist}`}
              album={album}
              onClick={() => fetchAlbumDetail(album.album_name)}
              onPlay={() => handlePlayAlbum(album.album_name)}
              onShuffle={() => handleShuffleAlbum(album.album_name)}
            />
          )}
        />
      )}
    </div>
  )
}

// ── AlbumGrid ──

const GAP = 16
/** Name, artist and length under a cover. */
const CARD_TEXT = 84

/** A big library has hundreds of albums: the grid is drawn a row at a time, near the view only. */
function AlbumGrid({ albums, card }: { albums: AlbumInfo[]; card: (album: AlbumInfo) => React.ReactNode }) {
  const [width, setWidth] = useState(0)
  const [box, setBox] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!box) return
    const observer = new ResizeObserver(() => setWidth(box.clientWidth))
    observer.observe(box)
    return () => observer.disconnect()
  }, [box])

  const columns = width < 640 ? 2 : width < 760 ? 3 : 4
  const rowHeight = (width - GAP * (columns - 1)) / columns + CARD_TEXT + GAP
  const rows = width > 0 ? Math.ceil(albums.length / columns) : 0
  const { start, before, after, items, virtualizer } = useListWindow({ count: rows, estimateSize: () => rowHeight, getItemKey: (i) => i, overscan: 2 })
  useEffect(() => virtualizer.measure(), [virtualizer, rowHeight])

  return (
    <div ref={setBox}>
      <div ref={start}>
        <div style={{ height: before }} aria-hidden="true" />
        {items.map(({ index, key }) => (
          <div
            key={key}
            className="grid"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gap: GAP, height: rowHeight, paddingBottom: GAP }}
          >
            {albums.slice(index * columns, (index + 1) * columns).map(card)}
          </div>
        ))}
        <div style={{ height: after }} aria-hidden="true" />
      </div>
    </div>
  )
}

// ── AlbumCard ──

interface AlbumCardProps {
  album: AlbumInfo
  onClick: () => void
  onPlay: () => void
  onShuffle: () => void
}

function AlbumCard({ album, onClick, onPlay, onShuffle }: AlbumCardProps) {
  const [hovered, setHovered] = useState(false)
  const coverUrl = album.cover_art_path
    ? withToken(`${getBaseUrl()}/api/album-art/${album.cover_art_path}`)
    : null

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onClick() }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="group relative flex flex-col rounded-xl overflow-hidden text-left cursor-pointer"
      style={{
        background: "var(--fill-soft)",
        ...(album.dominant_color
          ? {
              boxShadow: hovered
                ? `inset 0 -40px 30px -20px color-mix(in oklch, ${album.dominant_color} 25%, transparent)`
                : `inset 0 -40px 30px -20px color-mix(in oklch, ${album.dominant_color} 15%, transparent)`,
              transition: "box-shadow 200ms ease",
            }
          : {}),
      }}
    >
      {/* Composited rim — opacity transition (GPU-composited, no box-shadow jank) */}
      <div
        className="pointer-events-none absolute inset-0 z-10 rounded-xl transition-opacity duration-200"
        style={{
          boxShadow: "inset 0 0 0 1px var(--hair)",
          opacity: hovered ? 1 : 0.6,
        }}
        aria-hidden
      />
      {/* Cover art */}
      <div className="relative aspect-square w-full overflow-hidden">
        <CoverImage
          src={coverUrl}
          alt={album.album_name}
          className="h-full w-full object-cover"
          fallback={
            <div
              className="h-full w-full flex items-center justify-center"
              style={{
                background: album.dominant_color
                  ? `linear-gradient(135deg, ${album.dominant_color}40, ${album.dominant_color}20)`
                  : "var(--fill-soft)",
              }}
            >
              <Disc3
                className="h-12 w-12 text-[var(--text-3)]"
                strokeWidth={1}
              />
            </div>
          }
        />

        {/* Hover overlay with play/shuffle buttons */}
        <div
          className={`absolute inset-0 flex items-center justify-center gap-2 transition-opacity duration-200 ${
            hovered ? "opacity-100" : "opacity-0"
          }`}
          style={{ background: "rgba(0, 0, 0, 0.5)" }}
        >
          <button
            onClick={(e) => {
              e.stopPropagation()
              onPlay()
            }}
            className="h-10 w-10 rounded-full flex items-center justify-center transition-transform duration-150 hover:scale-110"
            style={{
              background: "var(--night-lit)",
              color: "var(--on-lit)",
            }}
            title="Play album"
          >
            <Play className="h-4 w-4 ml-0.5" fill="currentColor" />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              onShuffle()
            }}
            className="h-10 w-10 rounded-full flex items-center justify-center bg-white/20 backdrop-blur-sm text-white transition-transform duration-150 hover:scale-110 hover:bg-white/30"
            title="Shuffle album"
          >
            <Shuffle className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Info */}
      <div className="px-3 py-2.5">
        <p className="text-[13px] font-medium text-[var(--text)] truncate">
          {album.album_name}
        </p>
        <p className="text-[13px] text-[var(--text-2)] truncate mt-0.5">
          {album.album_artist}
        </p>
        <p className="text-[13px] text-[var(--text-3)] tabular-nums mt-1">
          {album.song_count} {album.song_count === 1 ? "song" : "songs"}
          {album.total_duration > 0 && (
            <> · {formatDuration(album.total_duration)}</>
          )}
        </p>
      </div>
    </div>
  )
}

// ── AlbumDetail ──

interface AlbumDetailProps {
  album: AlbumDetail
  loading: boolean
  error: string | null
  onBack: () => void
  onPlaySong: (song: Song, queue: Song[]) => void
}

function AlbumDetail({ album, loading, error, onBack, onPlaySong }: AlbumDetailProps) {
  const playable = album.songs.filter(isPlayable)
  const totalDuration = album.songs.reduce((acc, s) => acc + (s.duration ?? 0), 0)

  return (
    <div className="p-4 sm:px-10 sm:pt-8 sm:pb-6 max-w-[1400px] mx-auto">
      {/* Header with back button */}
      <div className="flex items-center gap-3 mb-6">
        <button
          onClick={onBack}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[13px] text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150"
          style={{ background: "var(--fill-soft)", boxShadow: "inset 0 0 0 1px var(--hair)" }}
        >
          <ChevronLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
          Albums
        </button>
        <div className="flex-1 min-w-0">
          <h1 className="sec-title text-[var(--text)] truncate">
            {album.album_name}
          </h1>
          <p className="text-[13px] text-[var(--text-2)] mt-1">
            {album.songs.length} {album.songs.length === 1 ? "song" : "songs"}
            {totalDuration > 0 && <> · {formatDuration(totalDuration)}</>}
          </p>
        </div>
        {playable.length > 0 && (
          <div className="flex items-center gap-2">
            <button
              onClick={() => onPlaySong(playable[0], playable)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-full text-[13px] text-[var(--text)] transition-colors duration-150"
              style={{ background: "var(--night-lit)", color: "var(--on-lit)" }}
            >
              <Play className="h-3.5 w-3.5" fill="currentColor" />
              Play
            </button>
            <button
              onClick={() => {
                const shuffled = [...playable].sort(() => Math.random() - 0.5)
                onPlaySong(shuffled[0], shuffled)
              }}
              className="flex items-center gap-2 px-3 py-1.5 rounded-full text-[13px] text-[var(--text-2)] hover:text-[var(--text)] transition-colors duration-150"
              style={{ background: "var(--fill-soft)", boxShadow: "inset 0 0 0 1px var(--hair)" }}
            >
              <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
              Shuffle
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-md" />
          ))}
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3">
          <Music className="h-8 w-8 text-[var(--text-3)]" strokeWidth={1.5} />
          <p className="text-[13px] text-[var(--danger)]">{error}</p>
        </div>
      ) : (
        <SongTable
            columnContext="album"
          songs={album.songs}
          loading={false}
          error={null}
          onPlay={(song) => onPlaySong(song, album.songs)}
          showSort={false}
          disableInfiniteScroll
        />
      )}
    </div>
  )
}
