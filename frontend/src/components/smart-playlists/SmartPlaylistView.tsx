import { ViewHeader } from "@/components/layout/ViewHeader"
import { useEffect, useState, useCallback } from "react"
import type { SmartPlaylistDefinition, ApiResponse, Song } from "@/types"
import type { ListReadyState } from "@/stores/smartPlaylistStore"
import { usePlayerStore } from "@/stores/playerStore"
import { buildSmartPlaylistQueue } from "@/lib/smartPlaylistQueue"
import { api } from "@/lib/api"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { ListFilter, AlertCircle, Pencil } from "lucide-react"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useFilterStore } from "@/stores/filterStore"
import { useSongStore } from "@/stores/songStore"
import { useMenu } from "@/components/menu/store"
import { smartTarget } from "@/components/menu/targets"

// ── Pure reconciliation helper (exported for testing) ───────────────────

export type ReconcileAction =
  | { kind: "none" }
  | { kind: "update-definition"; definition: SmartPlaylistDefinition }
  | { kind: "navigate-away" }

/**
 * Decide what to do when the store's authoritative smart-playlist list
 * changes while a SmartPlaylistView is mounted.
 *
 * First-fetch safety: before the list is successfully fetched (idle or
 * error), we never infer deletion — an empty array could be a loading
 * state or a transient failure, not a confirmed absence.
 */
// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function reconcileActiveSmartPlaylist(
  activePlaylistId: number,
  activeDefinition: SmartPlaylistDefinition | null,
  smartPlaylists: SmartPlaylistDefinition[],
  listReady: ListReadyState,
): ReconcileAction {
  // Only reconcile after a successful list fetch
  if (listReady !== "ready") return { kind: "none" }

  const storeDefinition = smartPlaylists.find((sp) => sp.id === activePlaylistId)

  if (!storeDefinition) {
    // Confirmed absent from a successful fetch → route away
    return { kind: "navigate-away" }
  }

  // Present in list — check if definition changed
  if (activeDefinition && definitionChanged(activeDefinition, storeDefinition)) {
    return { kind: "update-definition", definition: storeDefinition }
  }

  return { kind: "none" }
}

/** Compare the fields the view header displays; ignore timestamps. */
function definitionChanged(
  local: SmartPlaylistDefinition,
  store: SmartPlaylistDefinition,
): boolean {
  return (
    local.name !== store.name ||
    local.color !== store.color ||
    local.emoji !== store.emoji ||
    local.query !== store.query
  )
}

// ── Component ───────────────────────────────────────────────────────────

interface SmartPlaylistViewProps {
  playlistId: number
}

export function SmartPlaylistView({ playlistId }: SmartPlaylistViewProps) {
  const playSong = usePlayerStore((s) => s.playSong)
  const beginEditing = useSmartPlaylistStore((s) => s.beginEditing)
  const setQuery = useFilterStore((s) => s.setQuery)
  const setIsQuickTagView = useFilterStore((s) => s.setIsQuickTagView)
  const setTyping = useFilterStore((s) => s.setTyping)

  const [definition, setDefinition] = useState<SmartPlaylistDefinition | null>(null)
  const [songs, setSongs] = useState<Song[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  // Subscribe to store's authoritative list + readiness
  const smartPlaylists = useSmartPlaylistStore((s) => s.smartPlaylists)
  const listReady = useSmartPlaylistStore((s) => s.listReady)

  // Reconcile active view when store list changes
  useEffect(() => {
    const action = reconcileActiveSmartPlaylist(
      playlistId,
      definition,
      smartPlaylists,
      listReady,
    )

    if (action.kind === "navigate-away") {
      useSongStore.getState().setView({ kind: "all-songs" })
    } else if (action.kind === "update-definition") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror the store-authoritative definition into local state
      setDefinition(action.definition)
    }
  }, [playlistId, definition, smartPlaylists, listReady])

  const handleEditInMix = useCallback(() => {
    if (!definition) return
    setQuery(definition.query)
    setIsQuickTagView(false)
    beginEditing(definition)
    setTyping(true)
    useSongStore.getState().setView({ kind: "filter" })
  }, [definition, setQuery, setIsQuickTagView, setTyping, beginEditing])

  // Fetch definition + resolved songs on mount / ID change
  useEffect(() => {
    let cancelled = false
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset view state when the playlist id changes
    setLoading(true)
    setError(null)
    setDefinition(null)
    setSongs([])

    Promise.all([
      api.get<ApiResponse<SmartPlaylistDefinition>>(`/smart-playlists/${playlistId}`),
      api.get<ApiResponse<Song[]>>(`/smart-playlists/${playlistId}/songs`),
    ])
      .then(([defRes, songsRes]) => {
        if (cancelled) return
        setDefinition(defRes.data)
        setSongs(songsRes.data)
        setLoading(false)
      })
      .catch((err: Error) => {
        if (cancelled) return
        setError(err.message)
        setLoading(false)
      })

    return () => { cancelled = true }
  }, [playlistId])

  // after the menu changed songs, read the matches again
  const revision = useMenu((s) => s.revision)
  useEffect(() => {
    if (!revision) return
    api.get<ApiResponse<Song[]>>(`/smart-playlists/${playlistId}/songs`).then((res) => setSongs(res.data), () => {})
  }, [revision, playlistId])

  const playable = buildSmartPlaylistQueue(songs)

  const handlePlay = useCallback(() => {
    if (playable.length > 0) {
      playSong(playable[0], playable, playlistId)
    }
  }, [playable, playSong, playlistId])

  const handleShuffle = useCallback(() => {
    if (playable.length > 0) {
      const shuffled = [...playable].sort(() => Math.random() - 0.5)
      playSong(shuffled[0], shuffled, playlistId)
    }
  }, [playable, playSong, playlistId])

  const handlePlaySong = useCallback(
    (song: Song) => {
      if (!playable.some((s) => s.id === song.id)) return
      playSong(song, playable, playlistId)
    },
    [playSong, playable, playlistId],
  )

  return (
    <div className="pb-4">
      <ViewHeader
        shelf={{ songs, onPlay: handlePlaySong }}
        title={`${definition?.emoji ? `${definition.emoji} ` : ""}${definition?.name ?? "Smart Playlist"}`}
        menu={definition ? () => smartTarget(definition) : undefined}
        count={
          <>
            {!loading && !error && `${songs.length} ${songs.length === 1 ? "match" : "matches"}`}
            {definition && <code className="block truncate font-mono text-[13px] text-[var(--text-3)]">{definition.query}</code>}
          </>
        }
        onPlay={!loading && !error && playable.length > 0 ? handlePlay : undefined}
        onShuffle={!loading && !error && playable.length > 0 ? handleShuffle : undefined}
        actions={
          definition && !loading && !error && songs.length > 0 ? (
            <button onClick={handleEditInMix} className="btn-sec">
              <Pencil className="h-4 w-4" strokeWidth={1.5} />
              Edit in Mix
            </button>
          ) : undefined
        }
      />

      <div className="px-4">
      {/* Content */}
      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full rounded-md" />
          ))}
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3">
          <AlertCircle className="h-8 w-8 text-[var(--text-3)]" strokeWidth={1.5} />
          <p className="text-[13px] text-[var(--danger)]">
            Failed to load smart playlist
          </p>
        </div>
      ) : songs.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3">
          <ListFilter className="h-8 w-8 text-[var(--text-3)]" strokeWidth={1.5} />
          <p className="text-[14px] text-[var(--text-3)]">
            No songs match this query
          </p>
          {definition && (
            <code className="text-[13px] font-mono text-[var(--text-3)]">
              {definition.query}
            </code>
          )}
          {definition && (
            <button
              onClick={handleEditInMix}
              className="btn-sec mt-2"
            >
              <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
              Edit in Mix
            </button>
          )}
        </div>
      ) : (
        <SongTable
          songs={songs}
          loading={false}
          error={null}
          onPlay={handlePlaySong}
          columnContext="all-songs"
          showSort={false}
          disableInfiniteScroll
        />
      )}
      </div>
    </div>
  )
}
