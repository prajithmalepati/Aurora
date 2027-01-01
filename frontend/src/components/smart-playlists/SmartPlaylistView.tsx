import { ViewHeader } from "@/components/layout/ViewHeader"
import { useEffect, useState, useCallback, useMemo } from "react"
import type { SmartPlaylistDefinition, ApiResponse, Song } from "@/types"
import type { ListReadyState } from "@/stores/smartPlaylistStore"
import { usePlayerStore } from "@/stores/playerStore"
import { buildSmartPlaylistQueue } from "@/lib/smartPlaylistQueue"
import { useSorted } from "@/lib/useSorted"
import { api } from "@/lib/api"
import { shuffled } from "@/lib/shuffled"
import { SongTable } from "@/components/songs/SongTable"
import { Skeleton } from "@/components/ui/skeleton"
import { Pencil } from "lucide-react"
import { Nothing } from "@/components/ui/Nothing"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { ruleInWords } from "@/mix/words"
import { useFilterStore } from "@/stores/filterStore"
import { useSongStore } from "@/stores/songStore"
import { useLearnt } from "@/stores/soughtStore"
import { useMenu } from "@/stores/menuStore"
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
  const [given, setSongs] = useState<Song[]>([])
  const { songs, sorting } = useSorted(useLearnt(given), playlistId)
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
  const [openedAt] = useState(revision)
  useEffect(() => {
    if (revision === openedAt) return
    let cancelled = false
    api.get<ApiResponse<Song[]>>(`/smart-playlists/${playlistId}/songs`).then((res) => {
      if (!cancelled) setSongs(res.data)
    }, () => {})
    return () => { cancelled = true }
  }, [revision, openedAt, playlistId])

  const playable = buildSmartPlaylistQueue(songs)
  const from = useMemo(() => ({ kind: "smart", id: playlistId }) as const, [playlistId])
  const tags = useTagStore((s) => s.tags)
  const playlists = usePlaylistStore((s) => s.playlists)
  const words = definition && ruleInWords(definition.query, tags.map((t) => t.name), playlists.map((p) => p.name))

  const handlePlay = useCallback(() => {
    if (playable.length > 0) {
      playSong(playable[0], playable, playlistId, undefined, from)
    }
  }, [playable, playSong, playlistId, from])

  const handleShuffle = useCallback(() => {
    if (playable.length > 0) {
      const mixed = shuffled(playable)
      playSong(mixed[0], mixed, playlistId, undefined, from)
    }
  }, [playable, playSong, playlistId, from])

  const handlePlaySong = useCallback(
    (song: Song) => {
      if (!playable.some((s) => s.id === song.id)) return
      playSong(song, playable, playlistId, undefined, from)
    },
    [playSong, playable, playlistId, from],
  )

  return (
    <div className="pb-4">
      <ViewHeader
        shelf={{ songs, onPlay: handlePlaySong }}
        pending={loading}
        title={`${definition?.emoji ? `${definition.emoji} ` : ""}${definition?.name ?? "Smart Playlist"}`}
        menu={definition ? () => smartTarget(definition) : undefined}
        count={
          <>
            {!loading && !error && `${songs.length} ${songs.length === 1 ? "song" : "songs"}`}
            {definition && !loading && !error && " · "}
            {definition && (words ?? <code className="font-mono text-[13px]">{definition.query}</code>)}
            {definition && " · Updates by itself"}
          </>
        }
        onPlay={!loading && !error && playable.length > 0 ? handlePlay : undefined}
        onShuffle={!loading && !error && playable.length > 0 ? handleShuffle : undefined}
        actions={
          definition && !loading && !error && songs.length > 0 ? (
            <button onClick={handleEditInMix} title="Edit in Mix" className="btn-sec btn-sm">
              <Pencil className="h-4 w-4" strokeWidth={1.5} />
              <span className="head-word">Edit in Mix</span>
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
        <Nothing place={{ kind: "unreadable", what: "smart playlist" }} />
      ) : songs.length === 0 ? (
        <Nothing place={{ kind: "smart" }} onAction={definition ? handleEditInMix : undefined} />
      ) : (
        <SongTable
          songs={songs}
          loading={false}
          error={null}
          onPlay={handlePlaySong}
          {...sorting}
          columnContext="all-songs"
          showSort={false}
          disableInfiniteScroll
        />
      )}
      </div>
    </div>
  )
}
