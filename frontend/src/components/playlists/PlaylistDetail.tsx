import { ViewHeader } from "@/components/layout/ViewHeader"
import { shuffled } from "@/lib/shuffled"
import { useEffect, useState, useMemo, useCallback } from "react"
import type { PlaylistSong, PlaylistDetail as PlaylistDetailType, Song } from "@/types"
import { findSongs } from "@/lib/findSongs"
import { leftOutOfList } from "@/lib/leftOut"
import { errorMessage } from "@/lib/errorMessage"
import { usePlaylistStore } from "@/stores/playlistStore"
import { stage } from "@/night/appStage"
import { useSongStore } from "@/stores/songStore"
import { usePlayerStore } from "@/stores/playerStore"
import { isPlayable } from "@/stores/playerStore"

import { buildPlaylistQueue, coversOf, keptBy, playlistSongToSong, standIn } from "@/lib/playlistQueue"
import { displayArtist } from "@/lib/displayArtist"
import { sortPlaylistSongs, type PlaylistSortField, type SortOrder } from "@/lib/playlistSort"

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
import { toast } from "@/lib/toast"
import { Pencil, Trash2, Search, ArrowLeft, AlertTriangle, Download, Plus } from "lucide-react"

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { useSettingsStore } from "@/stores/settingsStore"
import { Skeleton } from "@/components/ui/skeleton"
import { AlbumArt } from "@/components/songs/AlbumArt"
import { CoverStack } from "@/components/playlists/CoverStack"
import { FindMissing } from "@/components/playlists/FindMissing"
import { EditPlaylistDialog } from "@/components/playlists/EditPlaylistDialog"
import { fadeWords } from "@/components/playlists/betweenSongs"
import { onAndroid } from "@/lib/android"
import { WaveformTrimEditor } from "@/components/player/WaveformTrimEditor"
import { getBaseUrl, withToken } from "@/lib/api"
import { playlistThumbnail } from "@/lib/playlistImage"
import { savePlaylist } from "@/lib/savePlaylist"
import { heldAs, isWaiting, lineId, linesOf, moveLine, orderOf, waitingAt } from "@/lib/waiting"
import { SongTable } from "@/components/songs/SongTable"
import type { WaitingActions } from "@/components/songs/WaitingRow"
import { useOutside } from "@/stores/outsideStore"
import { usePlayed } from "@/stores/playedStore"
import { useReveal } from "@/stores/revealStore"
import { chooseOnYouTube, useRowSource } from "@/stores/youtubeStore"
import { CoverImage } from "@/components/ui/CoverImage"
import { KeptCount } from "@/components/kept/KeptCount"
import { useMenu } from "@/stores/menuStore"
import { playlistTarget } from "@/components/menu/targets"

interface PlaylistDetailProps {
  playlistId: number
}

export function PlaylistDetail({ playlistId }: PlaylistDetailProps) {
  const setView = useSongStore((state) => state.setView)
  const fetchPlaylistDetail = usePlaylistStore((state) => state.fetchPlaylistDetail)
  const deletePlaylist = usePlaylistStore((state) => state.deletePlaylist)
  const removeSongsFromPlaylist = usePlaylistStore((state) => state.removeSongsFromPlaylist)
  const reorderSongs = usePlaylistStore((state) => state.reorderSongs)
  const answerWaiting = usePlaylistStore((state) => state.answerWaiting)
  const removeWaiting = usePlaylistStore((state) => state.removeWaiting)
  const addSongToPlaylist = usePlaylistStore((state) => state.addSongToPlaylist)

  const playSong = usePlayerStore((state) => state.playSong)
  const activePlaylist = usePlaylistStore((state) => state.activePlaylist)
  const loading = usePlaylistStore((state) => state.detailLoading)
  const error = usePlaylistStore((state) => state.error)

  const [openTrimId, setOpenTrimId] = useState<number | null>(null)
  const [editDialogOpen, setEditDialogOpen] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState("")
  // "Show in list" is not to find its row searched away
  useEffect(() => useReveal.subscribe(({ reveal }) => void (reveal && setSearchQuery(""))), [])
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
    void fetchPlaylistDetail(playlistId)
  }, [playlistId, fetchPlaylistDetail])

  // a playlist that cannot be shown has no covers either
  useEffect(() => {
    const { detailLoading, activePlaylist } = usePlaylistStore.getState()
    if (!detailLoading && !activePlaylist) stage.expect("none")
  }, [loading, activePlaylist])

  const lines = useMemo(() => {
    if (!activePlaylist) return []
    const q = searchQuery.trim().toLowerCase()
    const all = linesOf(activePlaylist)
    const found = q ? all.filter((s) => s.title.toLowerCase().includes(q) || (s.artist ?? "").toLowerCase().includes(q)) : all
    return sortPlaylistSongs(found, sortField, sortOrder)
  }, [activePlaylist, searchQuery, sortField, sortOrder])
  const sortedSongs = useMemo(() => lines.filter((line): line is PlaylistSong => !isWaiting(line)), [lines])
  const waiting = useMemo(() => waitingAt(lines), [lines])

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


  // 2x2 art grid: first 4 songs with embedded art, shown only when playlist has no custom image
  const songsWithArt = useMemo(
    () =>
      activePlaylist && !activePlaylist.image_url
        ? activePlaylist.songs.filter((s) => s.album_art_path || s.artwork_url)
        : [],
    [activePlaylist]
  )
  const showArtGrid = songsWithArt.length >= 4
  const gridSongs = showArtGrid ? songsWithArt.slice(0, 4) : []

  const handleExport = async (format: 'm3u' | 'm3u8' | 'json' | 'missing') => {
    if (!activePlaylist || !(await savePlaylist(activePlaylist, format)) || format === 'missing') return
    const left = leftOutOfList(format, linesOf(activePlaylist))
    if (left) toast(left, { duration: 6000 })
  }

  const handleEdit = () => {
    if (activePlaylist) setEditDialogOpen(true)
  }

  const visit = useMenu((s) => s.visit)
  // "Edit" picked in a menu: the dialog opens once the playlist is there, and the wish is used up
  const asked = !!visit && "editPlaylist" in visit && !loading && activePlaylist?.id === visit.editPlaylist
  if (asked && !editDialogOpen) setEditDialogOpen(true)
  useEffect(() => {
    if (asked) useMenu.setState({ visit: null })
  }, [asked])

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

  // ── Remove songs ──

  const handleRemoveSongs = async (songs: Song[]) => {
    if (!activePlaylist) return
    try {
      await removeSongsFromPlaylist(activePlaylist.id, songs.map((s) => s.id))
    } catch {
      // toast is already in store
    }
  }

  // ── Drag-and-drop (dnd-kit) ──

  const isDragEnabled = sortField === 'position'

  const handleReorder = useCallback(async (fromId: number, toId: number) => {
    if (!activePlaylist || fromId === toId || !isDragEnabled) return

    const moved = moveLine(linesOf(activePlaylist), fromId, toId)
    if (!moved) return

    // Optimistic update
    usePlaylistStore.setState({ activePlaylist: { ...activePlaylist, ...heldAs(moved) } })

    try {
      const order = orderOf(moved.map(lineId))
      await reorderSongs(activePlaylist.id, order.songIds, order.waiting)
    } catch (err: unknown) {
      // Revert on failure
      const message = err instanceof Error ? err.message : "Failed to reorder songs"
      toast.error(message)
      void fetchPlaylistDetail(activePlaylist.id)
    }
  }, [activePlaylist, isDragEnabled, reorderSongs, fetchPlaylistDetail])

  const youTube = useRowSource()
  const known = useOutside((s) => s.known)
  const kept = usePlayed((s) => s.from)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- what YouTube turned out not to have is left out
  const playable = useMemo(() => buildPlaylistQueue(lines, youTube), [lines, youTube, known, kept])
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a cover that YouTube turned out to have comes in
  const covers = useMemo(() => coversOf(lines, youTube), [lines, youTube, known, kept])

  const waitingActions = useMemo<WaitingActions>(() => ({
    answer: (row, same) => void (row.maybe && answerWaiting(playlistId, row.id, row.maybe.id, same)),
    remove: (row) => void removeWaiting(playlistId, row.id),
    standIn: (row) => standIn(row, youTube),
    play: (song) => playSong(song, playable, playlistId),
    choose: youTube ? (row) => chooseOnYouTube(playlistId, row) : null,
  }), [playlistId, answerWaiting, removeWaiting, youTube, playSong, playable])

  const handlePlaySong = (song: PlaylistSong) => {
    if (!isPlayable(song) || !activePlaylist) return
    playSong(playlistSongToSong(song), playable, activePlaylist.id)
  }

  // until it has been asked for, what is in the store is the playlist seen before
  if (loading || (activePlaylist && activePlaylist.id !== playlistId)) {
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
          {Array.from({ length: 5 }, (_, i) => (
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

  const missing = activePlaylist.waiting?.length ?? 0
  // while gray rows can play they count as songs, as in the side bar
  const there = (activePlaylist.waiting ?? []).filter((row) => youTube || keptBy(row))
  const counted = [...activePlaylist.songs, ...there]
  const lacking = missing - there.length
  const totalDuration = counted.reduce((sum, s) => sum + (s.duration ?? 0), 0)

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

  // without songs it has the color it has in the side bar
  const ground = activePlaylist.songs.length ? "var(--panel)" : playlistThumbnail(activePlaylist.name)
  const heroFallback = showArtGrid ? (
    heroArtGrid
  ) : (
    // Paints its own ground: the tile behind it has none when an image was expected
    <div className="w-full h-full flex items-center justify-center" style={{ background: ground }}>
      {activePlaylist.emoji && <span>{activePlaylist.emoji}</span>}
    </div>
  )
  // without the grid, the covers there are stand as in the side bar, also when the picture was just removed
  const editFallback = showArtGrid || !activePlaylist.songs.some((s) => s.album_art_path || s.artwork_url) ? heroFallback : (
    <div className="w-full h-full flex items-center justify-center" style={{ background: "var(--panel)" }}>
      <CoverStack kind="playlists" id={activePlaylist.id}>{null}</CoverStack>
    </div>
  )

  return (
    <div className="pb-4">
      <ViewHeader
        lead={
          <div
            className="relative h-14 w-14 flex-shrink-0 overflow-hidden rounded-[10px] shadow-[inset_0_0_0_1px_var(--hair)] flex items-center justify-center text-2xl"
            style={{ background: heroImage || showArtGrid ? undefined : "var(--panel)" }}
          >
            <CoverImage
              src={heroImage}
              alt=""
              className="w-full h-full object-cover"
              fallback={
                heroFallback
              }
            />
          </div>
        }
        shelf={{
          songs: covers.songs,
          onPlay: (song) => {
            if (isPlayable(song)) void playSong(song, playable, playlistId)
          },
        }}
        title={activePlaylist.name}
        menu={() => playlistTarget({ ...activePlaylist, song_count: activePlaylist.songs.length, waiting_count: missing })}
        count={
          <>
            {`${counted.length} ${counted.length === 1 ? "song" : "songs"}`}
            {totalDuration > 0 && <span className="count-length"> · {formatTotal(totalDuration)}</span>}
            {lacking > 0 && <span className="count-more" title={`${lacking} not in your library`}> · {lacking} missing</span>}
            <KeptCount of={{ playlist: activePlaylist.id }} />
          </>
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
            {!onAndroid && <FadeChip playlist={activePlaylist} onPress={handleEdit} />}
            {/* the window of a phone saves no files */}
            {!onAndroid && (
              <Popover>
                <PopoverTrigger
                  title="Export playlist"
                  aria-label="Export playlist"
                  className="btn-quiet btn-icon"
                >
                  <Download className="h-4 w-4" />
                </PopoverTrigger>
                <PopoverContent align="end" className={missing > 0 ? "w-60 p-1" : "w-44 p-1"}>
                  {([
                    { format: 'm3u8', label: 'M3U8 (UTF-8)' },
                    { format: 'm3u', label: 'M3U' },
                    { format: 'json', label: 'Aurora JSON' },
                    ...(missing > 0 ? [{ format: 'missing', label: 'Save missing songs as a list' } as const] : []),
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
            )}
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
          activePlaylist.songs.length + missing > 0
            ? { value: searchQuery, onChange: setSearchQuery, placeholder: "Search in playlist..." }
            : undefined
        }
      />

      <div className="px-4">
        {youTube && missing > 0 && <FindMissing playlistId={activePlaylist.id} rows={activePlaylist.waiting ?? []} source={youTube} />}
        <SongTable
            columnContext="playlist"
          songs={songsForTable}
          waiting={waiting}
          waitingActions={waitingActions}
          coverAt={covers.at}
          loading={false}
          error={null}
          disableInfiniteScroll
          showSort
          {...(activePlaylist.songs.length + missing
            ? { nothing: { kind: "search", query: searchQuery } as const, onNothing: () => setSearchQuery("") }
            : { nothing: { kind: "playlist" } as const, onNothing: () => setAddSongOpen(true) })}
          sortField={sortField}
          sortOrder={sortOrder}
          onSortChange={handlePlaylistSort}
          onPlay={(_song, index) => {
            const ps = sortedSongs[index]
            if (ps) handlePlaySong(ps)
          }}
          onRemoveFromPlaylist={(songs) => void handleRemoveSongs(songs)}
          onTrim={(songId) => setOpenTrimId(openTrimId === songId ? null : songId)}
          isDraggable={isDragEnabled}
          onReorder={handleReorder}
        />
      </div>

      {editDialogOpen && (
        <EditPlaylistDialog playlist={activePlaylist} fallback={editFallback} onClose={() => setEditDialogOpen(false)} />
      )}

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
              usePlaylistStore.getState().updateSongTiming(playlistId, trimSong.id, startMs, endMs)
            }
          />
        )
      })()}
    </div>
  )
}

/** How this playlist's songs follow each other; a press changes it. */
function FadeChip({ playlist, onPress }: { playlist: PlaylistDetailType; onPress: () => void }) {
  const enabled = useSettingsStore((s) => s.crossfadeEnabled)
  const duration = useSettingsStore((s) => s.crossfadeDuration)
  const curve = useSettingsStore((s) => s.crossfadeCurve)
  const words = fadeWords(playlist, { enabled, duration, curve })
  return (
    <button type="button" className="btn-quiet btn-sm head-spare" title="Between songs" aria-label={`Between songs: ${words}`} onClick={onPress}>
      {words}
    </button>
  )
}
