import { ViewHeader } from "@/components/layout/ViewHeader"
import { shuffled } from "@/lib/shuffled"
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
import { menuProps } from "@/components/menu/menuProps"
import { MoreButton } from "@/components/menu/MoreButton"
import { useMenu } from "@/components/menu/store"
import { albumTarget, artistTarget } from "@/components/menu/targets"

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

  const visit = useMenu((s) => s.visit)
  useEffect(() => {
    if (!visit || !("album" in visit)) return
    useMenu.setState({ visit: null })
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the menu asked for this album
    fetchAlbumDetail(visit.album)
  }, [visit, fetchAlbumDetail])

  // after the menu changed songs, read again what is shown
  const revision = useMenu((s) => s.revision)
  const openName = selectedAlbum?.album_name
  useEffect(() => {
    if (!revision) return
    api.get<ApiResponse<AlbumInfo[]>>("/albums").then((res) => setAlbums(res.data), () => {})
    if (openName === undefined) return
    api.get<ApiResponse<AlbumDetail>>(`/albums/${encodeURIComponent(openName)}`).then(
      (res) => setSelectedAlbum(res.data),
      () => setSelectedAlbum(null),
    )
  }, [revision, openName])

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
            const mixed = shuffled(playable)
            playSong(mixed[0], mixed)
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
    <div className="pb-4">
      <ViewHeader
        title="Albums"
        count={albumsLoading ? undefined : `${albums.length} ${albums.length === 1 ? "album" : "albums"}`}
      />

      <div className="px-4 md:px-8">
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

  const target = () => albumTarget({ name: album.album_name, artist: album.album_artist })
  const menu = menuProps(target)

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onClick}
      {...menu}
      onKeyDown={(e) => {
        menu.onKeyDown(e)
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) onClick()
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      className="group has-more relative flex flex-col rounded-xl overflow-hidden text-left cursor-pointer"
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
                  ? `color-mix(in oklab, ${album.dominant_color} 25%, var(--panel))`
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

        <MoreButton target={target} label={`More for ${album.album_name}`} className="more-over right-1.5 top-1.5" />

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
            className="btn-go btn-icon !h-10 !w-10"
            title="Play album"
          >
            <Play className="h-4 w-4 ml-0.5" fill="currentColor" />
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation()
              onShuffle()
            }}
            className="btn-sec btn-icon !h-10 !w-10 !bg-[var(--panel)]"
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
        <p {...menuProps(() => artistTarget(album.album_artist))} className="text-[13px] text-[var(--text-2)] truncate mt-0.5">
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
    <div className="pb-4">
      <ViewHeader
        above={
          <button onClick={onBack} className="btn-quiet btn-sm -ml-3 mb-2">
            <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
            Albums
          </button>
        }
        title={album.album_name}
        menu={() =>
          albumTarget({
            name: album.album_name,
            artist: album.songs[0]?.album_artist || album.songs[0]?.artist,
            onAlbumPage: true,
            load: () => Promise.resolve(album.songs),
          })
        }
        count={
          <>
            {album.songs.length} {album.songs.length === 1 ? "song" : "songs"}
            {totalDuration > 0 && <> · {formatDuration(totalDuration)}</>}
          </>
        }
        onPlay={playable.length > 0 ? () => onPlaySong(playable[0], playable) : undefined}
        onShuffle={
          playable.length > 0
            ? () => {
                const mixed = shuffled(playable)
                onPlaySong(mixed[0], mixed)
              }
            : undefined
        }
      />

      <div className="px-4">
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
    </div>
  )
}
