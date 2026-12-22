import { ViewHeader } from "@/components/layout/ViewHeader"
import { shuffled } from "@/lib/shuffled"
import { useEffect, useState, useMemo, useCallback } from "react"
import type { PlaylistSong, PlaylistDetail as PlaylistDetailType, Song } from "@/types"
import { findSongs } from "@/lib/findSongs"
import { errorMessage } from "@/lib/errorMessage"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSongStore } from "@/stores/songStore"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"

import { buildPlaylistQueue } from "@/lib/playlistQueue"
import { displayArtist } from "@/lib/displayArtist"
import { sortPlaylistSongs, type PlaylistSortField, type SortOrder } from "@/lib/playlistSort"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { Input } from "@/components/ui/input"
import { toast } from "@/lib/toast"
import { Pencil, Trash2, Search, ArrowLeft, AlertTriangle, Download, Plus } from "lucide-react"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useSettingsStore } from "@/stores/settingsStore"
import { Skeleton } from "@/components/ui/skeleton"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { PlaylistImagePicker } from "@/components/playlists/PlaylistImagePicker"
import { WaveformTrimEditor } from "@/components/player/WaveformTrimEditor"
import { api, BASE_URL, dataUrlToBlob, getBaseUrl, getAuroraToken, withToken } from "@/lib/api"
import { SongTable } from "@/components/songs/SongTable"
import { CoverImage } from "@/components/ui/CoverImage"
import { useMenu } from "@/components/menu/store"
import { playlistTarget } from "@/components/menu/targets"

function playlistSongToSong(ps: PlaylistSong): Song {
  return {
    ...ps,
    source: "local",
    playlists: [],
    created_at: "",
    updated_at: "",
  }
}

interface PlaylistDetailProps {
  playlistId: number
}

export function PlaylistDetail({ playlistId }: PlaylistDetailProps) {
  const setView = useSongStore((state) => state.setView)
  const fetchPlaylistDetail = usePlaylistStore((state) => state.fetchPlaylistDetail)
  const deletePlaylist = usePlaylistStore((state) => state.deletePlaylist)
  const removeSongFromPlaylist = usePlaylistStore((state) => state.removeSongFromPlaylist)
  const reorderSongs = usePlaylistStore((state) => state.reorderSongs)
  const addSongToPlaylist = usePlaylistStore((state) => state.addSongToPlaylist)

  const playSong = usePlayerStore((state) => state.playSong)
  const activePlaylist = usePlaylistStore((state) => state.activePlaylist)
  const loading = usePlaylistStore((state) => state.detailLoading)
  const error = usePlaylistStore((state) => state.error)

  const [openTrimId, setOpenTrimId] = useState<number | null>(null)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [editName, setEditName] = useState("")
  const [editColor, setEditColor] = useState("")
  const [editEmoji, setEditEmoji] = useState("")
  const [editImageDataUrl, setEditImageDataUrl] = useState<string | null>(null)
  const [editCrossfadeEnabled, setEditCrossfadeEnabled] = useState(false)
  const [editCrossfadeDuration, setEditCrossfadeDuration] = useState(5)
  const [searchQuery, setSearchQuery] = useState("")
  const [addSongSearch, setAddSongSearch] = useState("")
  const [addSongOpen, setAddSongOpen] = useState(false)
  const [sortField, setSortField] = useState<PlaylistSortField>('position')
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc')

  const handlePlaylistSort = useCallback((field: string, order?: 'asc' | 'desc') => {
    const f = field as typeof sortField
    if (order) {
      setSortField(f)
      setSortOrder(order)
    } else if (f === sortField) {
      setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')
    } else {
      setSortField(f)
      setSortOrder('asc')
    }
  }, [sortField, sortOrder])

  // Track hero header rect for position:fixed bleed overlay
  // Drag state removed — now handled by dnd-kit in SongTable

  useEffect(() => {
    fetchPlaylistDetail(playlistId)
  }, [playlistId, fetchPlaylistDetail])

  const filteredSongs = useMemo(() => {
    if (!activePlaylist) return []
    const q = searchQuery.trim().toLowerCase()
    if (!q) return activePlaylist.songs
    return activePlaylist.songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.artist ?? "").toLowerCase().includes(q)
    )
  }, [activePlaylist, searchQuery])

  const sortedSongs = useMemo(
    () => sortPlaylistSongs(filteredSongs, sortField, sortOrder),
    [filteredSongs, sortField, sortOrder],
  )

  const songsForTable = useMemo(() => sortedSongs.map(playlistSongToSong), [sortedSongs])

  // ── Add song to playlist search ──
  const [addSongResults, setAddSongResults] = useState<Song[] | null>(null)
  const addSongQuery = addSongSearch.trim()
  useEffect(() => {
    if (!addSongQuery) return
    let stale = false
    const timer = setTimeout(async () => {
      const inPlaylist = new Set(activePlaylist?.songs.map((s) => s.id))
      const songs = await findSongs(addSongQuery, inPlaylist).catch((e: unknown) => {
        if (!stale) toast.error(errorMessage(e))
        return []
      })
      if (!stale) setAddSongResults(songs)
    }, 200)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [addSongQuery, activePlaylist])

  const handleAddSongToPlaylist = async (songId: number) => {
    if (!activePlaylist) return
    try {
      await addSongToPlaylist(activePlaylist.id, songId)
      setAddSongSearch("")
      setAddSongResults(null)
    } catch {
      // toast is already in store
    }
  }

  // Server-stored image URL (comes back from the API on every fetchPlaylistDetail)
  const heroImage = activePlaylist?.image_url ? withToken(`${getBaseUrl()}${activePlaylist.image_url}?v=${encodeURIComponent(activePlaylist.updated_at || "")}`) : null

  // The tile without a picture: flat, with a little of the colour the user gave the playlist
  const heroTileColor = activePlaylist?.color
    ? `color-mix(in oklab, ${activePlaylist.color} 30%, var(--panel))`
    : "var(--panel)"

  const totalDuration = useMemo(() => {
    if (!activePlaylist) return 0
    return activePlaylist.songs.reduce((sum, s) => sum + (s.duration ?? 0), 0)
  }, [activePlaylist])

  // 2x2 art grid: first 4 songs with embedded art, shown only when playlist has no custom image
  const songsWithArt = useMemo(
    () =>
      activePlaylist && !activePlaylist.image_url
        ? activePlaylist.songs.filter((s) => s.album_art_path)
        : [],
    [activePlaylist]
  )
  const showArtGrid = songsWithArt.length >= 4
  const gridSongs = showArtGrid ? songsWithArt.slice(0, 4) : []

  const handleExport = async (format: 'm3u' | 'm3u8' | 'json') => {
    if (!activePlaylist) return
    try {
      const response = await fetch(`${BASE_URL()}/playlists/${activePlaylist.id}/export?format=${format}`, { headers: { "X-Aurora-Token": getAuroraToken() ?? "" } })
      if (!response.ok) {
        const err = await response.json().catch(() => ({ detail: 'Export failed' }))
        throw new Error(err.detail || 'Export failed')
      }
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      const ext = format === 'json' ? 'aurora.json' : format
      a.href = url
      a.download = `${activePlaylist.name.replace(/[\\/*?:"<>|]/g, '_')}.${ext}`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Export failed'
      toast.error(message)
    }
  }

  const handleEdit = () => {
    if (activePlaylist) {
      setEditName(activePlaylist.name)
      setEditColor(activePlaylist.color || "")
      setEditEmoji(activePlaylist.emoji || "")
      // Seed picker with the current server URL (displays as <img src>)
      setEditImageDataUrl(activePlaylist.image_url ? withToken(`${getBaseUrl()}${activePlaylist.image_url}?v=${encodeURIComponent(activePlaylist.updated_at || "")}`) : null)
      // Seed crossfade settings
      setEditCrossfadeEnabled(
        activePlaylist.crossfade_enabled !== null && activePlaylist.crossfade_enabled !== undefined
          ? activePlaylist.crossfade_enabled === 1
          : useSettingsStore.getState().crossfadeEnabled
      )
      setEditCrossfadeDuration(
        activePlaylist.crossfade_duration_s ?? useSettingsStore.getState().crossfadeDuration
      )
      setEditDialogOpen(true)
    }
  }

  const handleSaveEdit = async () => {
    if (!activePlaylist) return
    if (!editName.trim()) {
      toast.error("Name is required")
      return
    }
    try {
      const playlistStore = usePlaylistStore.getState()

      if (editImageDataUrl?.startsWith("data:")) {
        // New file was picked — convert base64 preview to Blob and upload
        const blob = dataUrlToBlob(editImageDataUrl)
        const ext =
          blob.type === "image/png" ? "png"
          : blob.type === "image/gif" ? "gif"
          : blob.type === "image/webp" ? "webp"
          : "jpg"
        const formData = new FormData()
        formData.append("file", blob, `image.${ext}`)
        const uploadRes = await api.upload<{ data: { image_url: string } }>(`/playlists/${activePlaylist.id}/image`, formData)
        // Immediately update the store so the hero image refreshes without restart
        const store = usePlaylistStore.getState()
        if (store.activePlaylist?.id === activePlaylist.id) {
          usePlaylistStore.setState({
            activePlaylist: {
              ...store.activePlaylist,
              image_url: uploadRes.data.image_url,
            },
          })
        }
      } else if (editImageDataUrl === null && activePlaylist.image_url) {
        // User removed the existing image
        await api.delete(`/playlists/${activePlaylist.id}/image`)
        // Immediately clear the image in the store
        const store = usePlaylistStore.getState()
        if (store.activePlaylist?.id === activePlaylist.id) {
          usePlaylistStore.setState({
            activePlaylist: { ...store.activePlaylist, image_url: null },
          })
        }
      }

      await playlistStore.updatePlaylist(activePlaylist.id, {
        name: editName.trim(),
        color: editColor.trim() || undefined,
        emoji: editEmoji.trim(),
        crossfade_enabled: editCrossfadeEnabled ? 1 : 0,
        crossfade_duration_s: editCrossfadeEnabled ? editCrossfadeDuration : null,
      })
      setEditDialogOpen(false)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to update playlist"
      toast.error(message)
    }
  }

  const visit = useMenu((s) => s.visit)
  useEffect(() => {
    if (!visit || !("editPlaylist" in visit) || loading || activePlaylist?.id !== visit.editPlaylist) return
    useMenu.setState({ visit: null })
    handleEdit()
  })

  const handleDelete = async () => {
    if (!activePlaylist) return
    try {
      await deletePlaylist(activePlaylist.id)
      toast.success("Playlist deleted")
      setView({ kind: "all-songs" })
      setDeleteDialogOpen(false)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to delete playlist"
      toast.error(message)
      setDeleteDialogOpen(false)
    }
  }

  // ── Single song remove ──

  const handleRemoveSong = async (song: PlaylistSong) => {
    if (!activePlaylist) return
    try {
      await removeSongFromPlaylist(activePlaylist.id, song.id)
      toast.success("Song removed from playlist")
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to remove song"
      toast.error(message)
    }
  }

  // ── Drag-and-drop (dnd-kit) ──

  const isDragEnabled = sortField === 'position'

  const handleReorder = useCallback(async (fromId: number, toId: number) => {
    if (!activePlaylist || fromId === toId || !isDragEnabled) return

    const songs = activePlaylist.songs
    const fromIndex = songs.findIndex(s => s.id === fromId)
    const toIndex = songs.findIndex(s => s.id === toId)
    if (fromIndex === -1 || toIndex === -1) return

    // Compute new order
    const newSongs = [...songs]
    const [moved] = newSongs.splice(fromIndex, 1)
    newSongs.splice(toIndex, 0, moved)
    const newOrderedIds = newSongs.map(s => s.id)

    // Optimistic update
    usePlaylistStore.setState({
      activePlaylist: { ...activePlaylist, songs: newSongs }
    })

    try {
      await reorderSongs(activePlaylist.id, newOrderedIds)
    } catch (err: unknown) {
      // Revert on failure
      const message = err instanceof Error ? err.message : "Failed to reorder songs"
      toast.error(message)
      fetchPlaylistDetail(activePlaylist.id)
    }
  }, [activePlaylist, isDragEnabled, reorderSongs, fetchPlaylistDetail])

  const handlePlaySong = (song: PlaylistSong) => {
    if (!isPlayable(song) || !activePlaylist) return
    const queue = buildPlaylistQueue(sortedSongs)
    const asSong = { ...song, playlists: [], created_at: "", updated_at: "" }
    playSong(asSong, queue, activePlaylist.id)
  }

  if (loading) {
    return (
      <div className="p-10 space-y-6">
        <div className="flex items-end gap-6">
          <Skeleton className="h-40 w-40 rounded-lg" />
          <div className="space-y-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-12 w-64" />
            <Skeleton className="h-4 w-40" />
          </div>
        </div>
        <div className="space-y-2 mt-8">
          {[...Array(5)].map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded" />
          ))}
        </div>
      </div>
    )
  }

  if (!activePlaylist) {
    if (error) {
      return (
        <div className="p-10 flex flex-col items-center justify-center gap-3">
          <AlertTriangle className="h-8 w-8 text-[var(--danger)] opacity-50" />
          <p className="text-[20px] text-[var(--danger)]">
            Failed to load playlist
          </p>
          <p className="text-[13px] text-[var(--text-2)] max-w-xs text-center">
            {error}
          </p>
          <button
            onClick={() => setView({ kind: "all-songs" })}
            className="mt-2 inline-flex items-center gap-1.5 px-4 py-2 rounded-full text-[13px] font-semibold transition-colors duration-150"
            style={{
              background: "var(--fill-soft)",
              color: "var(--text-2)",
              boxShadow: "inset 0 0 0 1px var(--hair)",
            }}
          >
            <ArrowLeft className="h-3 w-3" />
            Go back
          </button>
        </div>
      )
    }
    return (
      <div className="p-10">
        <span className="text-[20px] text-[var(--text-3)]">
          Playlist not found
        </span>
      </div>
    )
  }

  const formatTotal = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
    const hours = Math.floor(mins / 60)
    if (hours > 0) return `${hours} hr ${mins % 60} min`
    return `${mins} min`
  }

  const heroArtGrid = (
    <div className="grid grid-cols-2 w-full h-full">
      {gridSongs.map((s) => (
        <AlbumArt key={s.id} song={s} size="fill" className="rounded-none" />
      ))}
    </div>
  )

  const playable = buildPlaylistQueue(sortedSongs)

  return (
    <div className="pb-4">
      <ViewHeader
        lead={
          <div
            className="relative h-[96px] w-[96px] flex-shrink-0 overflow-hidden rounded-[16px] shadow-[inset_0_0_0_1px_var(--hair)] flex items-center justify-center text-3xl"
            style={{ background: heroImage || showArtGrid ? undefined : heroTileColor }}
          >
            <CoverImage
              src={heroImage}
              alt=""
              className="w-full h-full object-cover"
              fallback={
                showArtGrid ? (
                  heroArtGrid
                ) : (
                  // Paints its own ground: the tile behind it has none when an image was expected
                  <div className="w-full h-full flex items-center justify-center" style={{ background: heroTileColor }}>
                    {activePlaylist.emoji && <span>{activePlaylist.emoji}</span>}
                  </div>
                )
              }
            />
          </div>
        }
        shelf={{
          songs: songsForTable,
          onPlay: (_song, index) => {
            const ps = sortedSongs[index]
            if (ps) handlePlaySong(ps)
          },
        }}
        title={activePlaylist.name}
        menu={() => playlistTarget({ ...activePlaylist, song_count: activePlaylist.songs.length })}
        count={
          `${activePlaylist.songs.length} ${activePlaylist.songs.length === 1 ? "song" : "songs"}` +
          (totalDuration > 0 ? ` · ${formatTotal(totalDuration)}` : "")
        }
        onPlay={playable.length > 0 ? () => playSong(playable[0], playable, activePlaylist.id) : undefined}
        onShuffle={
          playable.length > 0
            ? () => {
                const mixed = shuffled(playable)
                playSong(mixed[0], mixed, activePlaylist.id)
              }
            : undefined
        }
        actions={
          <div className="head-crowd flex items-center gap-1">
            {activePlaylist && (
              <CrossfadeChip playlist={activePlaylist} />
            )}
            <Popover>
              <PopoverTrigger
                title="Export playlist"
                aria-label="Export playlist"
                className="btn-quiet btn-icon"
              >
                <Download className="h-4 w-4" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-44 p-1">
                {([
                  { format: 'm3u8', label: 'M3U8 (UTF-8)' },
                  { format: 'm3u', label: 'M3U' },
                  { format: 'json', label: 'Aurora JSON' },
                ] as const).map(({ format, label }) => (
                  <button
                    key={format}
                    className="w-full text-left px-3 py-1.5 text-[13px] rounded-sm transition-colors duration-100 hover:bg-[var(--fill-soft)] text-[var(--text-2)]"
                    onClick={() => handleExport(format)}
                  >
                    {label}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
            <Popover open={addSongOpen} onOpenChange={setAddSongOpen}>
              <PopoverTrigger
                title="Add song to playlist"
                aria-label="Add song to playlist"
                className="btn-quiet btn-icon"
              >
                <Plus className="h-4 w-4" />
              </PopoverTrigger>
              <PopoverContent align="end" className="w-72 p-0">
                <div className="p-2">
                  <div className="relative">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-3)] pointer-events-none" />
                    <input
                      type="text"
                      placeholder="Search songs to add..."
                      value={addSongSearch}
                      onChange={(e) => {
                        setAddSongSearch(e.target.value)
                        if (!e.target.value.trim()) setAddSongResults(null)
                      }}
                      className="w-full bg-white/[0.04] border border-[var(--hair)] rounded-md pl-8 pr-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--text-3)] outline-none focus:border-[var(--night-lit)]/50"
                      autoFocus
                    />
                  </div>
                </div>
                <div className="max-h-60 overflow-y-auto">
                  {addSongQuery === "" ? (
                    <p className="px-3 py-4 text-[13px] text-[var(--text-3)] text-center ">
                      Type to search your library...
                    </p>
                  ) : addSongResults === null ? null : addSongResults.length === 0 ? (
                    <p className="px-3 py-4 text-[13px] text-[var(--text-3)] text-center ">
                      No matching songs found
                    </p>
                  ) : (
                    addSongResults.map((song) => (
                      <button
                        key={song.id}
                        onClick={() => handleAddSongToPlaylist(song.id)}
                        className="w-full text-left px-3 py-2 text-[13px] hover:bg-white/[0.04] transition-colors flex flex-col gap-0.5"
                      >
                        <span className="text-[var(--text)] font-medium truncate">{song.title}</span>
                        <span className="text-[13px] text-[var(--text-3)] truncate">
                          {displayArtist(song)}{song.album ? ` · ${song.album}` : ""}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </PopoverContent>
            </Popover>
            <button
              onClick={handleEdit}
              title="Edit playlist"
              aria-label="Edit playlist"
              className="btn-quiet btn-icon"
            >
              <Pencil className="h-4 w-4" />
            </button>
            <button
              onClick={() => setDeleteDialogOpen(true)}
              title="Delete playlist"
              aria-label="Delete playlist"
              className="btn-quiet btn-icon head-spare"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        }
        search={
          activePlaylist.songs.length > 0
            ? { value: searchQuery, onChange: setSearchQuery, placeholder: "Search in playlist..." }
            : undefined
        }
      />

      <div className="px-4">
        <SongTable
            columnContext="playlist"
          songs={songsForTable}
          loading={false}
          error={null}
          disableInfiniteScroll
          showSort
          {...(activePlaylist.songs.length
            ? { nothing: { kind: "search", query: searchQuery } as const, onNothing: () => setSearchQuery("") }
            : { nothing: { kind: "playlist" } as const, onNothing: () => setAddSongOpen(true) })}
          sortField={sortField}
          sortOrder={sortOrder}
          onSortChange={handlePlaylistSort}
          onPlay={(_song, index) => {
            const ps = sortedSongs[index]
            if (ps) handlePlaySong(ps)
          }}
          onRemoveFromPlaylist={(song) => {
            const ps = activePlaylist?.songs.find((s) => s.id === song.id)
            if (ps) handleRemoveSong(ps)
          }}
          onTrim={(songId) => setOpenTrimId(openTrimId === songId ? null : songId)}
          isDraggable={isDragEnabled}
          onReorder={handleReorder}
        />
      </div>

      {/* Edit Dialog */}
      <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
        <DialogContent>
          <form onSubmit={(e) => { e.preventDefault(); handleSaveEdit(); }}>
            <DialogHeader>
              <DialogTitle>Edit playlist</DialogTitle>
            </DialogHeader>

            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <label htmlFor="playlist-name" className="text-[13px] font-medium">Name</label>
                <Input
                  id="playlist-name"
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  autoFocus
                />
              </div>

              <div className="space-y-2">
                <span className="text-[13px] font-medium">Cover</span>
                <PlaylistImagePicker
                  name={editName}
                  imageDataUrl={editImageDataUrl}
                  onImageChange={setEditImageDataUrl}
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="playlist-color" className="text-[13px] font-medium">Color (optional)</label>
                <Input
                  id="playlist-color"
                  type="text"
                  value={editColor}
                  onChange={(e) => setEditColor(e.target.value)}
                  placeholder="#5eead4"
                />
              </div>

              <div className="space-y-2">
                <label htmlFor="playlist-emoji" className="text-[13px] font-medium">Emoji (optional)</label>
                <div className="relative">
                  <Input
                    id="playlist-emoji"
                    type="text"
                    value={editEmoji}
                    onChange={(e) => setEditEmoji(e.target.value)}
                    placeholder="🎸"
                    className="pr-20"
                  />
                  {editEmoji && (
                    <button
                      type="button"
                      onClick={() => setEditEmoji("")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-[13px] font-medium text-[var(--text-3)] hover:text-[var(--danger)] px-2 py-1 rounded transition-colors duration-150"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              {/* Crossfade settings */}
              <div className="space-y-3 pt-2 border-t border-[var(--hair)]">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-[13px] font-medium">Crossfade</p>
                    <p className="text-[13px] text-[var(--text-2)] mt-0.5">
                      Blend songs during transitions
                    </p>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={editCrossfadeEnabled}
                    onClick={() => setEditCrossfadeEnabled(!editCrossfadeEnabled)}
                    className="switch"
                  />
                </div>
                <div
                  className="transition-opacity duration-200"
                  style={{ opacity: editCrossfadeEnabled ? 1 : 0.35, pointerEvents: editCrossfadeEnabled ? "auto" : "none" }}
                >
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-[13px] text-[var(--text-2)]">Duration</span>
                    <span className="text-[13px] tabular-nums text-[var(--text)]">{editCrossfadeDuration.toFixed(1)}s</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={10}
                    step={0.5}
                    value={editCrossfadeDuration}
                    onChange={(e) => setEditCrossfadeDuration(Number(e.target.value))}
                    className="range w-full"
                    style={{ ["--pct" as string]: `${(editCrossfadeDuration / 10) * 100}%` }}
                  />
                  <div className="flex justify-between mt-1">
                    <span className="text-[13px] text-[var(--text-3)]">0s</span>
                    <span className="text-[13px] text-[var(--text-3)]">10s</span>
                  </div>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="ghost"
                onClick={() => setEditDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="primary">
                Save
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <AlertDialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="sec-title">
              Delete "{activePlaylist.name}"?
            </AlertDialogTitle>
            <AlertDialogDescription>
              Its songs stay in your library. This cannot be undone.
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
      </AlertDialog>

      {/* Waveform Trim Editor */}
      {openTrimId !== null && activePlaylist && (() => {
        const trimSong = activePlaylist.songs.find((s) => s.id === openTrimId)
        if (!trimSong) return null
        return (
          <WaveformTrimEditor
            song={trimSong}
            playlistId={playlistId}
            open={true}
            onClose={() => setOpenTrimId(null)}
            onSaved={(startMs, endMs) =>
              usePlaylistStore.getState().updateSongTiming(trimSong.id, startMs, endMs)
            }
          />
        )
      })()}
    </div>
  )
}




// ── CrossfadeChip ──

interface CrossfadeChipProps {
  playlist: PlaylistDetailType
}

function CrossfadeChip({ playlist }: CrossfadeChipProps) {
  const globalEnabled = useSettingsStore((s) => s.crossfadeEnabled)
  const globalDuration = useSettingsStore((s) => s.crossfadeDuration)
  const updatePlaylist = usePlaylistStore((s) => s.updatePlaylist)

  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<"inherit" | "on" | "off">(
    playlist.crossfade_enabled === null || playlist.crossfade_enabled === undefined
      ? "inherit"
      : playlist.crossfade_enabled === 0
      ? "off"
      : "on"
  )
  const [duration, setDuration] = useState(playlist.crossfade_duration_s ?? globalDuration)
  const [saving, setSaving] = useState(false)

  // Sync local state when playlist data changes (e.g. after save + refetch)
  useEffect(() => {
    setMode(
      playlist.crossfade_enabled === null || playlist.crossfade_enabled === undefined
        ? "inherit"
        : playlist.crossfade_enabled === 0
        ? "off"
        : "on"
    )
    setDuration(playlist.crossfade_duration_s ?? globalDuration)
  }, [playlist.crossfade_enabled, playlist.crossfade_duration_s, globalDuration])

  const resolvedDuration =
    mode === "inherit" ? globalDuration : duration

  function label() {
    if (mode === "off") return "Gapless"
    return `Crossfade ${resolvedDuration}s`
  }

  async function handleSave() {
    setSaving(true)
    try {
      await updatePlaylist(playlist.id, {
        crossfade_enabled: mode === "inherit" ? null : mode === "on" ? 1 : 0,
        crossfade_duration_s: mode === "on" ? duration : null,
      })
      setOpen(false)
    } catch {
      toast.error("Failed to save crossfade settings")
    } finally {
      setSaving(false)
    }
  }

  const durPct = ((duration - 1) / 11) * 100

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className="flex items-center gap-1.5 h-9 px-3 rounded-md text-[13px] text-[var(--text-2)] hover:text-[var(--text)] hover:bg-white/[0.04] transition-[color,background-color] duration-150"
        title="Crossfade settings"
      >
        <span>{label()}</span>
      </PopoverTrigger>
      <PopoverContent
        className="w-64 p-4 space-y-4"
        style={{
          background: "var(--panel)",
          border: "1px solid var(--hair)",
        }}
        align="end"
      >
        <p className="text-[13px] font-medium">Crossfade</p>

        <div className="space-y-1">
          {(["inherit", "on", "off"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`w-full text-left px-3 py-2 rounded-md text-[13px] transition-colors duration-150 ${
                mode === m
                  ? "bg-[var(--night-lit)]/15 text-[var(--night-lit)]"
                  : "text-[var(--text-2)] hover:bg-white/[0.04] hover:text-[var(--text)]"
              }`}
            >
              {m === "inherit"
                ? `Inherit global (${globalEnabled ? globalDuration + "s" : "off"})`
                : m === "on"
                ? "On"
                : "Gapless (off)"}
            </button>
          ))}
        </div>

        {mode === "on" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-[var(--text-2)]">Duration</span>
              <span className="text-[13px] tabular-nums text-[var(--text)]">{duration}s</span>
            </div>
            <input
              type="range"
              min={1}
              max={12}
              step={1}
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="range w-full"
              style={{ ["--pct" as string]: `${durPct}%` }}
            />
          </div>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            onClick={() => setOpen(false)}
            className="text-[13px] px-3 py-1.5 rounded text-[var(--text-2)] hover:text-[var(--text)] transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleSave}
            disabled={saving}
            className="text-[13px] px-3 py-1.5 rounded bg-[var(--night-lit)] text-black font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
          >
            Save
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
