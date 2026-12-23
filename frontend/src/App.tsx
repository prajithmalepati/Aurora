import { playAllSongs } from "@/mix/play"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { isPlayable } from "@/stores/playerStore"
import { useEffect, useState, useRef, lazy, Suspense, type ComponentType, type ReactNode } from "react"
import { useImportStore } from "@/stores/importStore"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { useAddonStore } from "@/stores/addonStore"
import { useServerStore } from "@/stores/serverStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts"
import { useMediaSession } from "@/hooks/useMediaSession"
import { AppMenu } from "@/components/menu/AppMenu"
import { ScanDialog } from "@/components/scanner/ScanDialog"
import { KeyboardShortcutsOverlay } from "@/components/ui/KeyboardShortcutsOverlay"
import { AppShell } from "@/components/layout/AppShell"
import { Sidebar } from "@/components/layout/Sidebar"
import { PlayerBar } from "@/components/layout/PlayerBar"
import { ErrorBoundary } from "@/components/ui/ErrorBoundary"
import { Toaster } from "sonner"
import { ToastClickDismiss } from "@/components/ui/ToastClickDismiss"
import { AnimatePresence, motion } from "motion/react-sync"
import { WelcomeOverlay, dismissWelcome, isWelcomeDismissed } from "@/components/welcome/WelcomeOverlay"
import { Cloud, HardDrive } from "lucide-react"
import type { Song } from "@/types"
import type { Place } from "@/lib/emptyPlace"
import { scheduleStartupUpdateCheck } from "@/lib/updater"

// Lazy-loaded views — only one renders at a time
const fetches: (() => Promise<unknown>)[] = []
/** A page that comes with its first visit, or before it. Once it is here React gets it without a pause:
    any pause, however short, shows an empty page for 300 ms. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as in React's own type of lazy
function page<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let here: { default: T } | undefined
  const fetch = async () => (here = await load())
  const ready = { then: (done: (m: typeof here) => void) => done(here) } as unknown as Promise<{ default: T }>
  fetches.push(fetch)
  return lazy(() => (here ? ready : fetch()))
}
const OnlineResults = page(() => import("@/components/songs/OnlineResults").then(m => ({ default: m.OnlineResults })))
const SongTable = page(() => import("@/components/songs/SongTable").then(m => ({ default: m.SongTable })))
const PlaylistDetail = page(() => import("@/components/playlists/PlaylistDetail").then(m => ({ default: m.PlaylistDetail })))
const MixScreen = page(() => import("@/components/mix/MixScreen").then(m => ({ default: m.MixScreen })))
const SettingsView = page(() => import("@/components/settings/SettingsView").then(m => ({ default: m.SettingsView })))
const AlbumsView = page(() => import("@/components/albums/AlbumsView").then(m => ({ default: m.AlbumsView })))
const FoldersView = page(() => import("@/components/folders/FoldersView").then(m => ({ default: m.FoldersView })))
const HistoryView = page(() => import("@/components/history/HistoryView").then(m => ({ default: m.HistoryView })))
const SmartPlaylistView = page(() => import("@/components/smart-playlists/SmartPlaylistView").then(m => ({ default: m.SmartPlaylistView })))
const fetchViews = () => fetches.forEach((fetch) => void fetch().catch(() => {}))

/** One key per screen: each keeps its own scroll position. */
const viewKey = (v: ReturnType<typeof useSongStore.getState>["view"]) =>
  v.kind === "playlist" || v.kind === "smart-playlist" ? `${v.kind}-${v.playlistId}` : v.kind

function App() {
  const [searchQuery, setSearchQuery] = useState("")

  const fetchSongs = useSongStore((state) => state.fetchSongs)
  const songs = useSongStore((state) => state.songs)
  const songsLoading = useSongStore((state) => state.loading)
  const songsError = useSongStore((state) => state.error)
  const lastSearch = useSongStore((state) => state.lastSearch)
  const totalCount = useSongStore((state) => state.totalCount)
  const view = useSongStore((state) => state.view)
  const setView = useSongStore((state) => state.setView)
  const sourceFilter = useSongStore((state) => state.sourceFilter)
  const setSourceFilter = useSongStore((state) => state.setSourceFilter)
  const addons = useAddonStore((state) => state.addons)
  const fetchAddons = useAddonStore((state) => state.fetchAddons)
  const fetchServers = useServerStore((state) => state.fetchServers)
  const fetchSmartPlaylists = useSmartPlaylistStore((state) => state.fetchSmartPlaylists)
  const fetchPlaylists = usePlaylistStore((state) => state.fetchPlaylists)
  const fetchTags = useTagStore((state) => state.fetchTags)
  const playSong = usePlayerStore((state) => state.playSong)
  const restoreQueueFromServer = usePlayerStore((state) => state.restoreQueueFromServer)

  useEffect(() => {
    const id = window.setTimeout(fetchViews, 1200)
    return () => window.clearTimeout(id)
  }, [])

  useEffect(() => {
    fetchSongs()
    fetchPlaylists()
    fetchTags()
    fetchAddons()
    void fetchServers()
    fetchSmartPlaylists()
  }, [fetchSongs, fetchPlaylists, fetchTags, fetchAddons, fetchServers, fetchSmartPlaylists])

  // One-shot queue restore from saved ids (independent of the songs list)
  useEffect(() => {
    restoreQueueFromServer()
  }, [restoreQueueFromServer])

  // One-shot update check 10s after mount + apply saved zoom
  useEffect(() => {
    scheduleStartupUpdateCheck()
    useSettingsStore.getState().applyZoom()
  }, [])

  // Debounced search handler
  const activeSearch = view.kind === "recently-added" ? "" : searchQuery.trim()
  useEffect(() => {
    const timer = setTimeout(() => fetchSongs(activeSearch || undefined), 300)
    return () => clearTimeout(timer)
  }, [activeSearch, fetchSongs])

  const isPlaying = usePlayerStore((state) => state.isPlaying)

  // Wake lock — prevent tab suspension while audio plays
  useEffect(() => {
    let wakeLock: WakeLockSentinel | null = null

    async function requestWakeLock() {
      if ("wakeLock" in navigator && isPlaying) {
        try {
          wakeLock = await navigator.wakeLock.request("screen")
        } catch {
          // Wake lock request can fail (e.g. tab not visible)
        }
      }
    }

    if (isPlaying) {
      requestWakeLock()
    }

    return () => {
      wakeLock?.release()
    }
  }, [isPlaying])

  // Dismiss welcome overlay once songs exist
  useEffect(() => {
    if (songs.length > 0 && !songsLoading) {
      dismissWelcome()
    }
  }, [songs.length, songsLoading])

  const scrollToTop = useSongStore((state) => state.scrollToTop)
  const prevViewRef = useRef(view)

  // Save the scroll position of the view being left, while it is still on screen; ViewFrame restores it
  useEffect(() => {
    const prevKey = viewKey(prevViewRef.current)
    if (prevKey !== viewKey(view)) {
      const el = document.querySelector("[data-scroll-main]") as HTMLElement | null
      if (el) {
        const positions = useSongStore.getState().scrollPositions
        useSongStore.setState({ scrollPositions: { ...positions, [prevKey]: el.scrollTop } })
      }
    }
    prevViewRef.current = view
  }, [view])

  // Same-nav click: scroll to top
  useEffect(() => {
    if (scrollToTop === 0) return
    const el = document.querySelector("[data-scroll-main]") as HTMLElement | null
    if (el) {
      el.scrollTo({ top: 0, behavior: "smooth" })
    }
  }, [scrollToTop])

  // Global keyboard shortcuts
  const { isOverlayOpen, closeOverlay } = useKeyboardShortcuts()
  useMediaSession()

  // All Songs and Recently Added play the whole list, of which `songs` is only the loaded part
  const playAll = (how: { from?: Song; shuffle?: boolean }) => {
    const { lastSearch, lastSourceFilter, sortField, sortOrder } = useSongStore.getState()
    void playAllSongs({ search: lastSearch, source: lastSourceFilter, sort: sortField, order: sortOrder }, how)
  }

  const handlePlaySong = (song: Song) => {
    // a song that cannot play goes to the player, which says why
    if (isPlayable(song)) playAll({ from: song })
    else playSong(song, songs)
  }

  const songCount = `${totalCount} ${totalCount === 1 ? "song" : "songs"}`
  const listHeader = {
    count: songCount,
    onPlay: songs.length ? () => playAll({}) : undefined,
    onShuffle: songs.length ? () => playAll({ shuffle: true }) : undefined,
  }

  const addFolder = () => useImportStore.getState().openDialog(() => void useSongStore.getState().refetchSongs())
  const clearSearch = () => {
    setSearchQuery("")
    document.querySelector<HTMLInputElement>(".view-search input")?.focus()
  }
  // what All Songs says when it has no song to show
  const none: { nothing?: Place; onNothing: () => void } = lastSearch?.trim()
    ? { nothing: { kind: "search", query: lastSearch }, onNothing: clearSearch }
    : sourceFilter
      ? { nothing: { kind: "source" }, onNothing: () => setSourceFilter(null) }
      : { onNothing: addFolder }

  const importing = useImportStore((s) => s.welcoming && (s.running || s.result !== null || s.error !== null) && s.folderPath !== "")

  const renderMainContent = () => {
    // Show welcome overlay when library is empty and not yet dismissed
    // it stays while the import it began brings in the first songs
    if (importing || (songs.length === 0 && !songsLoading && !isWelcomeDismissed())) {
      return <WelcomeOverlay />
    }

    let content: ReactNode
    if (view.kind === "all-songs") {
      // Server-backed source filter — songs already filtered by API
      content = (
        <div className="pb-4">
          <ViewHeader
            title="All Songs"
            {...listHeader}
            shelf={{ songs, onPlay: handlePlaySong }}
            shuffleLabel="Shuffle all songs"
            search={{ value: searchQuery, onChange: setSearchQuery, placeholder: "Search titles, artists, albums..." }}
          />
          <div className="px-4 md:px-4">
          {/* Source filter chips — visible when addons exist or filter is active */}
          {(addons.length > 0 || sourceFilter !== null) && (
            <div className="flex items-center gap-2 px-4 mb-4 flex-wrap">
              <SourceFilterChip
                label="All Sources"
                active={sourceFilter === null}
                onClick={() => setSourceFilter(null)}
              />
              <SourceFilterChip
                label="Offline"
                icon={<HardDrive className="h-3 w-3" />}
                active={sourceFilter === "offline"}
                onClick={() => setSourceFilter("offline")}
              />
              {addons.filter((a) => a.enabled).map((addon) => (
                <SourceFilterChip
                  key={addon.id}
                  label={addon.name ?? addon.id}
                  icon={<Cloud className="h-3 w-3" />}
                  active={sourceFilter === `addon:${addon.id}`}
                  onClick={() => setSourceFilter(`addon:${addon.id}`)}
                />
              ))}
            </div>
          )}
          <OnlineResults searchQuery={searchQuery} />
          <SongTable
            songs={songs}
            // typing on from nothing found: what it says stays until the answer is there
            loading={songsLoading && !lastSearch}
            error={songsError}
            onPlay={handlePlaySong}
            columnContext="all-songs"
            {...none}
          />
          </div>
        </div>
      )
    } else if (view.kind === "recently-added") {
      content = (
        <div className="pb-4">
          <ViewHeader title="Recently Added" {...listHeader} shelf={{ songs, onPlay: handlePlaySong }} />
          <div className="px-4">
            <SongTable
              songs={songs}
              loading={songsLoading}
              error={songsError}
              onPlay={handlePlaySong}
              columnContext="all-songs"
              nothing={{ kind: "recent" }}
              onNothing={addFolder}
            />
          </div>
        </div>
      )
    } else if (view.kind === "history") {
      content = <HistoryView />
    } else if (view.kind === "filter") {
      content = <MixScreen />
    } else if (view.kind === "playlist") {
      content = <PlaylistDetail key={view.playlistId} playlistId={view.playlistId} />
    } else if (view.kind === "smart-playlist") {
      content = <SmartPlaylistView key={view.playlistId} playlistId={view.playlistId} />
    } else if (view.kind === "folders") {
      content = <FoldersView />
    } else if (view.kind === "albums") {
      content = <AlbumsView />
    } else {
      content = <SettingsView />
    }

    return (
      <AnimatePresence mode="wait">
        <Suspense fallback={
          <div className="h-64" />
        }>
          <motion.div
            key={viewKey(view)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            <ViewFrame viewKey={viewKey(view)}>{content}</ViewFrame>
          </motion.div>
        </Suspense>
      </AnimatePresence>
    )
  }

  return (
    <>
      <ErrorBoundary
        fallback={
          <div className="flex flex-col items-center justify-center h-screen gap-4 p-10 bg-[var(--ground)]">
            <p className="sec-title text-[var(--text)]">
              Something went wrong
            </p>
            <p className="text-[13px] text-[var(--text-2)]">
              An unexpected error occurred. Please reload the app.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="btn-go mt-2"
            >
              Reload App
            </button>
          </div>
        }
      >
        <AppShell
          children={{
            sidebar: <Sidebar currentView={view} onViewChange={setView} />,
            main: <ErrorBoundary>{renderMainContent()}</ErrorBoundary>,
            playerBar: <PlayerBar />,
          }}
        />
      </ErrorBoundary>
      <Toaster
        position="bottom-right"
        theme="dark"
        offset={{ bottom: "calc(var(--night-dock, 88px) + 16px)", right: 16 }}
        toastOptions={{
          style: { background: "var(--panel)", color: "var(--text)", fontFamily: "inherit" },
          actionButtonStyle: { height: 30, padding: "0 12px", borderRadius: 15, fontSize: 13, fontWeight: 600, background: "var(--fill-2)", color: "var(--text)" },
        }}
      />
      <ToastClickDismiss />
      <ScanDialog />
      <AppMenu />
      <KeyboardShortcutsOverlay
        open={isOverlayOpen}
        onOpenChange={(open) => {
          if (!open) closeOverlay()
        }}
      />
    </>
  )
}

/** Puts a view back where it was left, once it has been drawn: all views share one scroller. */
function ViewFrame({ viewKey, children }: { viewKey: string; children: ReactNode }) {
  useEffect(() => {
    // two frames: a long list takes its height on the second
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        const el = document.querySelector("[data-scroll-main]")
        if (el) el.scrollTop = useSongStore.getState().scrollPositions[viewKey] ?? 0
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [viewKey])
  return children
}

// ── Source filter chip (All Songs view) ──────────────────────────────────

interface SourceFilterChipProps {
  label: string
  icon?: React.ReactNode
  active: boolean
  onClick: () => void
}

function SourceFilterChip({ label, icon, active, onClick }: SourceFilterChipProps) {
  return (
    <button onClick={onClick} aria-pressed={active} className="chip">
      {icon}
      <span>{label}</span>
    </button>
  )
}

export default App
