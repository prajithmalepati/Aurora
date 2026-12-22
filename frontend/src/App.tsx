import { useEffect, useState, useRef, lazy, Suspense, type ReactNode } from "react"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { useAddonStore } from "@/stores/addonStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts"
import { useMediaSession } from "@/hooks/useMediaSession"
import { KeyboardShortcutsOverlay } from "@/components/ui/KeyboardShortcutsOverlay"
import { AppShell } from "@/components/layout/AppShell"
import { Sidebar } from "@/components/layout/Sidebar"
import { PlayerBar } from "@/components/layout/PlayerBar"
import { ErrorBoundary } from "@/components/ui/ErrorBoundary"
import { Toaster } from "sonner"
import { ToastClickDismiss } from "@/components/ui/ToastClickDismiss"
import { AnimatePresence, motion } from "motion/react-sync"
import { AuroraColorBridge } from "@/components/aurora/AuroraColorBridge"
import { WelcomeOverlay, dismissWelcome, isWelcomeDismissed } from "@/components/welcome/WelcomeOverlay"
import { Search, Shuffle, Cloud, HardDrive } from "lucide-react"
import type { Song } from "@/types"
import { scheduleStartupUpdateCheck } from "@/lib/updater"

// Lazy-loaded views — only one renders at a time
const OnlineResults = lazy(() => import("@/components/songs/OnlineResults").then(m => ({ default: m.OnlineResults })))
const SongTable = lazy(() => import("@/components/songs/SongTable").then(m => ({ default: m.SongTable })))
const PlaylistDetail = lazy(() => import("@/components/playlists/PlaylistDetail").then(m => ({ default: m.PlaylistDetail })))
const QueryBuilder = lazy(() => import("@/components/filter/QueryBuilder").then(m => ({ default: m.QueryBuilder })))
const SettingsView = lazy(() => import("@/components/settings/SettingsView").then(m => ({ default: m.SettingsView })))
const AlbumsView = lazy(() => import("@/components/albums/AlbumsView").then(m => ({ default: m.AlbumsView })))
const FoldersView = lazy(() => import("@/components/folders/FoldersView").then(m => ({ default: m.FoldersView })))
const AboutView = lazy(() => import("@/components/about/AboutView").then(m => ({ default: m.AboutView })))
const HistoryView = lazy(() => import("@/components/history/HistoryView").then(m => ({ default: m.HistoryView })))
const SmartPlaylistView = lazy(() => import("@/components/smart-playlists/SmartPlaylistView").then(m => ({ default: m.SmartPlaylistView })))

function App() {
  const [searchQuery, setSearchQuery] = useState("")

  const fetchSongs = useSongStore((state) => state.fetchSongs)
  const songs = useSongStore((state) => state.songs)
  const songsLoading = useSongStore((state) => state.loading)
  const songsError = useSongStore((state) => state.error)
  const totalCount = useSongStore((state) => state.totalCount)
  const view = useSongStore((state) => state.view)
  const setView = useSongStore((state) => state.setView)
  const sourceFilter = useSongStore((state) => state.sourceFilter)
  const setSourceFilter = useSongStore((state) => state.setSourceFilter)
  const addons = useAddonStore((state) => state.addons)
  const fetchAddons = useAddonStore((state) => state.fetchAddons)
  const fetchSmartPlaylists = useSmartPlaylistStore((state) => state.fetchSmartPlaylists)
  const fetchPlaylists = usePlaylistStore((state) => state.fetchPlaylists)
  const fetchTags = useTagStore((state) => state.fetchTags)
  const playSong = usePlayerStore((state) => state.playSong)
  const restoreQueueFromServer = usePlayerStore((state) => state.restoreQueueFromServer)

  useEffect(() => {
    fetchSongs()
    fetchPlaylists()
    fetchTags()
    fetchAddons()
    fetchSmartPlaylists()
  }, [fetchSongs, fetchPlaylists, fetchTags, fetchAddons, fetchSmartPlaylists])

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
  useEffect(() => {
    const timer = setTimeout(() => {
      if (searchQuery.trim()) {
        fetchSongs(searchQuery)
      } else {
        fetchSongs()
      }
    }, 300)

    return () => clearTimeout(timer)
  }, [searchQuery, fetchSongs])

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

  // Helper: get a stable key for a view
  const viewKey = (v: typeof view) =>
    v.kind === "playlist" || v.kind === "smart-playlist" ? `${v.kind}-${v.playlistId}` : v.kind

  // Save scroll position of old view, restore for new view
  useEffect(() => {
    const prev = prevViewRef.current
    const prevKey = viewKey(prev)
    const nextKey = viewKey(view)

    if (prevKey !== nextKey) {
      // Save position of the view we're leaving
      const el = document.querySelector("[data-scroll-main]") as HTMLElement | null
      if (el) {
        const positions = useSongStore.getState().scrollPositions
        useSongStore.setState({
          scrollPositions: { ...positions, [prevKey]: el.scrollTop },
        })
      }
      // Restore after the new view mounts (next frame)
      requestAnimationFrame(() => {
        const scrollEl = document.querySelector("[data-scroll-main]") as HTMLElement | null
        if (scrollEl) {
          const saved = useSongStore.getState().scrollPositions[nextKey] ?? 0
          scrollEl.scrollTop = saved
        }
      })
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

  const handlePlaySong = (song: Song) => {
    playSong(song, songs)
  }

  const renderMainContent = () => {
    // Show welcome overlay when library is empty and not yet dismissed
    if (songs.length === 0 && !songsLoading && !isWelcomeDismissed()) {
      return <WelcomeOverlay />
    }

    let content: ReactNode
    if (view.kind === "all-songs") {
      // Server-backed source filter — songs already filtered by API
      content = (
        <div className="p-4 sm:px-10 sm:pt-8 sm:pb-6 max-w-[1800px] mx-auto h-full flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-6">
            <h1 className="font-display text-[28px] leading-none tracking-tight text-[var(--aurora-text)]">
              All Songs
            </h1>
            <button
              onClick={() => {
                const shuffled = [...songs].sort(() => Math.random() - 0.5)
                if (shuffled.length > 0) {
                  usePlayerStore.getState().playSong(shuffled[0], shuffled)
                }
              }}
              className="flex items-center gap-2 px-3 py-1.5 rounded-full text-[12px] text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)] transition-colors duration-150"
              style={{ background: "var(--aurora-surface)", boxShadow: "inset 0 0 0 1px var(--aurora-rim)" }}
              aria-label="Shuffle all songs"
            >
              <Shuffle className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>Shuffle</span>
            </button>
            <span className="label-micro text-[var(--aurora-text-secondary)]">
              {totalCount} {totalCount === 1 ? "song" : "songs"}
            </span>
          </div>
          <div
            className="search-shell relative flex items-center rounded-full mb-4 transition-[box-shadow] duration-200"
            style={{
              background: "rgba(255, 255, 255, 0.06)",
            }}
          >
            <Search
              className="absolute left-4 h-3.5 w-3.5 text-[var(--aurora-text-tertiary)] pointer-events-none"
              strokeWidth={2}
            />
            <input
              type="text"
              placeholder="Search titles, artists, albums..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-transparent border-0 outline-none pl-11 pr-5 py-2.5 text-[13px] text-[var(--aurora-text)] placeholder:text-[var(--aurora-text-tertiary)] placeholder:font-display-italic placeholder:text-[14px] focus-visible:shadow-none"
            />
          </div>
          {/* Source filter chips — visible when addons exist or filter is active */}
          {(addons.length > 0 || sourceFilter !== null) && (
            <div className="flex items-center gap-2 mb-4 flex-wrap">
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
            loading={songsLoading}
            error={songsError}
            onPlay={handlePlaySong}
            columnContext="all-songs"
            fillHeight
            emptyTitle={searchQuery.trim() ? "No results" : undefined}
            emptyHint={searchQuery.trim() ? `Nothing matches "${searchQuery.trim()}"` : undefined}
          />
        </div>
      )
    } else if (view.kind === "recently-added") {
      content = (
        <div className="p-4 sm:px-10 sm:pt-8 sm:pb-6 max-w-[1800px] mx-auto h-full flex flex-col min-h-0">
          <div className="flex items-center justify-between mb-6">
            <h1 className="font-display text-[28px] leading-none tracking-tight text-[var(--aurora-text)]">
              Recently Added
            </h1>
            <span className="label-micro text-[var(--aurora-text-secondary)]">
              {totalCount} {totalCount === 1 ? "song" : "songs"}
            </span>
          </div>
          <SongTable
            songs={songs}
            loading={songsLoading}
            error={songsError}
            onPlay={handlePlaySong}
            columnContext="all-songs"
            fillHeight
          />
        </div>
      )
    } else if (view.kind === "history") {
      content = <HistoryView />
    } else if (view.kind === "filter") {
      content = <QueryBuilder />
    } else if (view.kind === "playlist") {
      content = <PlaylistDetail key={view.playlistId} playlistId={view.playlistId} />
    } else if (view.kind === "smart-playlist") {
      content = <SmartPlaylistView key={view.playlistId} playlistId={view.playlistId} />
    } else if (view.kind === "folders") {
      content = <FoldersView />
    } else if (view.kind === "albums") {
      content = <AlbumsView />
    } else if (view.kind === "about") {
      content = <AboutView />
    } else {
      content = <SettingsView />
    }

    return (
      <AnimatePresence mode="wait">
        <Suspense fallback={
          <div className="flex items-center justify-center h-64">
            <div className="w-6 h-6 border-2 border-[var(--aurora-accent)] border-t-transparent rounded-full animate-spin" />
          </div>
        }>
          <motion.div
            key={view.kind === "playlist" || view.kind === "smart-playlist" ? `${view.kind}-${view.playlistId}` : view.kind}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: "easeOut" }}
          >
            {content}
          </motion.div>
        </Suspense>
      </AnimatePresence>
    )
  }

  return (
    <>
      <AuroraColorBridge />
      <ErrorBoundary
        fallback={
          <div className="flex flex-col items-center justify-center h-screen gap-4 p-10 bg-[var(--aurora-obsidian)]">
            <p className="font-display text-[24px] text-[var(--aurora-text)]">
              Something went wrong
            </p>
            <p className="text-[13px] text-[var(--aurora-text-secondary)]">
              An unexpected error occurred. Please reload the app.
            </p>
            <button
              onClick={() => window.location.reload()}
              className="mt-2 px-5 py-2 rounded-full text-[12px] font-semibold aurora-btn-press"
              style={{
                background: "var(--aurora-accent-interactive)",
                color: "var(--aurora-slate)",
              }}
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
        position="top-right"
        theme="dark"
        offset={{ top: 24, right: 24 }}
        toastOptions={{
          style: {
            background: "rgba(10, 12, 17, 0.95)",
            border: "1px solid var(--aurora-muted)",
            color: "var(--aurora-text)",
          },
        }}
      />
      <ToastClickDismiss />
      <KeyboardShortcutsOverlay
        open={isOverlayOpen}
        onOpenChange={(open) => {
          if (!open) closeOverlay()
        }}
      />
    </>
  )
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
    <button
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-all duration-150 ${
        active
          ? "text-[var(--aurora-text)]"
          : "text-[var(--aurora-text-secondary)] hover:text-[var(--aurora-text)]"
      }`}
      style={{
        background: active ? "rgba(45, 212, 191, 0.12)" : "transparent",
        border: active
          ? "1px solid rgba(45, 212, 191, 0.3)"
          : "1px solid var(--aurora-rim)",
      }}
    >
      {icon}
      <span>{label}</span>
    </button>
  )
}

export default App
