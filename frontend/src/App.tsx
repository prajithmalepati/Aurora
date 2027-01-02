import { playListed } from "@/mix/play"
import { ViewHeader } from "@/components/layout/ViewHeader"
import { isPlayable } from "@/stores/playerStore"
import { useEffect, useState, lazy, Suspense, type ComponentType, type ReactNode } from "react"
import { useImportStore } from "@/stores/importStore"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useTagStore } from "@/stores/tagStore"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { useAddonStore } from "@/stores/addonStore"
import { useServerStore } from "@/stores/serverStore"
import { followKept } from "@/stores/keptStore"
import { followPlayed } from "@/stores/playedStore"
import { followLibrary } from "@/mix/ground"
import { useReveal } from "@/stores/revealStore"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { useKeyboardShortcuts } from "@/hooks/useKeyboardShortcuts"
import { useMediaSession } from "@/hooks/useMediaSession"
import { AppMenu } from "@/components/menu/AppMenu"
import { SongDragChip } from "@/components/songs/SongDragChip"
import { ScanDialog } from "@/components/scanner/ScanDialog"
import { KeyboardShortcutsOverlay } from "@/components/layout/KeyboardShortcutsOverlay"
import { AppShell } from "@/components/layout/AppShell"
import { Sidebar } from "@/components/layout/Sidebar"
import { PlayerBar } from "@/components/layout/PlayerBar"
import { ErrorBoundary } from "@/components/ui/ErrorBoundary"
import { Toaster } from "sonner"
import { ToastClickDismiss } from "@/components/ui/ToastClickDismiss"
import { Page } from "@/components/layout/PageSwap"
import { useShownView } from "@/components/layout/useShownView"
import { WelcomeOverlay, dismissWelcome, isWelcomeDismissed } from "@/components/welcome/WelcomeOverlay"
import { Cloud, HardDrive, Server } from "lucide-react"
import type { Song } from "@/types"
import type { Place } from "@/lib/emptyPlace"
import { scheduleStartupUpdateCheck } from "@/lib/updater"
import { usePhone } from "@/lib/phone"
import { onAndroid } from "@/lib/android"
import { followQueueEnd } from "@/lib/similar"
import { usePhoneStore } from "@/stores/phoneStore"

// Lazy-loaded views — only one renders at a time
const fetches: (() => Promise<unknown>)[] = []
/** A page that comes with its first visit, or before it. Once it is here React gets it without a pause:
    any pause, however short, shows an empty page for 300 ms. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- as in React's own type of lazy
function page<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  let here: { default: T } | undefined
  const bring = async () => (here = await load())
  const ready = { then: (done: (m: typeof here) => void) => done(here) } as unknown as Promise<{ default: T }>
  fetches.push(bring)
  return lazy(() => (here ? ready : bring()))
}
const OnlineResults = page(() => import("@/components/songs/OnlineResults").then(m => ({ default: m.OnlineResults })))
const SongTable = page(() => import("@/components/songs/SongTable").then(m => ({ default: m.SongTable })))
const PlaylistDetail = page(() => import("@/components/playlists/PlaylistDetail").then(m => ({ default: m.PlaylistDetail })))
const MixScreen = page(() => import("@/components/mix/MixScreen").then(m => ({ default: m.MixScreen })))
const SettingsView = page(() => import("@/components/settings/SettingsView").then(m => ({ default: m.SettingsView })))
const AlbumsView = page(() => import("@/components/albums/AlbumsView").then(m => ({ default: m.AlbumsView })))
const YouTubeView = page(() => import("@/components/youtube/YouTubeView").then(m => ({ default: m.YouTubeView })))
const FoldersView = page(() => import("@/components/folders/FoldersView").then(m => ({ default: m.FoldersView })))
const HistoryView = page(() => import("@/components/history/HistoryView").then(m => ({ default: m.HistoryView })))
const SmartPlaylistView = page(() => import("@/components/smart-playlists/SmartPlaylistView").then(m => ({ default: m.SmartPlaylistView })))
const fetchViews = () => fetches.forEach((bring) => void bring().catch(() => {}))

const keepScroll = (key: string, scroll: number) =>
  useSongStore.setState((s) => ({ scrollPositions: { ...s.scrollPositions, [key]: scroll } }))

/** One key per screen: each keeps its own scroll position. */
const viewKey = (v: ReturnType<typeof useSongStore.getState>["view"]) =>
  v.kind === "playlist" || v.kind === "smart-playlist" ? `${v.kind}-${v.playlistId}` : v.kind

function App() {
  const [searchQuery, setSearchQuery] = useState("")
  // on a phone All Songs has no search field until the bar at the bottom asks for it
  const phone = usePhone()
  const searching = usePhoneStore((state) => state.searching) && !!phone
  const [wasSearching, setWasSearching] = useState(searching)
  if (wasSearching !== searching) {
    setWasSearching(searching)
    if (!searching) setSearchQuery("")
  }

  // "Show in list" is not to find its row searched away
  useEffect(() => useReveal.subscribe(({ reveal }) => void (reveal?.place.kind === "all-songs" && setSearchQuery(""))), [])

  const fetchSongs = useSongStore((state) => state.fetchSongs)
  const songs = useSongStore((state) => state.songs)
  const songsLoading = useSongStore((state) => state.loading)
  const songsError = useSongStore((state) => state.error)
  const lastSearch = useSongStore((state) => state.lastSearch)
  const near = useSongStore((state) => state.near)
  const totalCount = useSongStore((state) => state.totalCount)
  const view = useSongStore((state) => state.view)
  const setView = useSongStore((state) => state.setView)
  const sourceFilter = useSongStore((state) => state.sourceFilter)
  const setSourceFilter = useSongStore((state) => state.setSourceFilter)
  const addons = useAddonStore((state) => state.addons)
  const fetchAddons = useAddonStore((state) => state.fetchAddons)
  const servers = useServerStore((state) => state.servers)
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
    void fetchSongs()
    void fetchPlaylists()
    void fetchTags()
    void fetchAddons()
    void fetchSmartPlaylists()
  }, [fetchSongs, fetchPlaylists, fetchTags, fetchAddons, fetchSmartPlaylists])

  // The user's servers, at the start and then each at its own pace
  useEffect(() => {
    const { readStale, lookAtDue } = useServerStore.getState()
    void readStale()
    const id = window.setInterval(() => void lookAtDue(), 60_000)
    return () => window.clearInterval(id)
  }, [])

  useEffect(followKept, [])
  // eslint-disable-next-line aurora/no-new-effect -- the sidecar keeps the songs
  useEffect(followPlayed, [])

  // eslint-disable-next-line aurora/no-new-effect -- the queue goes on for as long as the app is there; on a phone its player sees to that
  useEffect(() => (onAndroid ? undefined : followQueueEnd()), [])

  // eslint-disable-next-line aurora/no-new-effect -- the ground follows the library for as long as the app is there
  useEffect(followLibrary, [])

  // One-shot queue restore from saved ids (independent of the songs list)
  useEffect(() => {
    void restoreQueueFromServer()
  }, [restoreQueueFromServer])

  // One-shot update check 10s after mount + apply saved zoom
  useEffect(() => {
    scheduleStartupUpdateCheck()
    useSettingsStore.getState().applyZoom()
  }, [])

  // Debounced search handler
  const activeSearch = view.kind === "recently-added" ? "" : searchQuery.trim()
  useEffect(() => {
    if ((useSongStore.getState().lastSearch ?? "") === activeSearch) return
    const timer = setTimeout(() => fetchSongs(activeSearch || undefined), 120)
    return () => clearTimeout(timer)
  }, [activeSearch, fetchSongs])

  // Dismiss welcome overlay once songs exist
  useEffect(() => {
    if (songs.length > 0 && !songsLoading) {
      dismissWelcome()
    }
  }, [songs.length, songsLoading])

  const scrollToTop = useSongStore((state) => state.scrollToTop)
  // the page on screen follows the side bar once the old one has gone; how far it was scrolled is kept
  const { shown, leaving } = useShownView(view, viewKey, keepScroll)
  const scrollPositions = useSongStore((state) => state.scrollPositions)

  // Same-nav click: scroll to top
  useEffect(() => {
    if (scrollToTop === 0) return
    const el = document.querySelector<HTMLElement>("[data-scroll-main]")
    if (el) {
      el.scrollTo({ top: 0, behavior: "smooth" })
    }
  }, [scrollToTop])

  // Global keyboard shortcuts
  const { isOverlayOpen, closeOverlay } = useKeyboardShortcuts()
  useMediaSession()

  // All Songs and Recently Added play the whole list, of which `songs` is only the loaded part
  const playAll = (how: { from?: Song; shuffle?: boolean }) => void playListed(how)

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
    if (importing || (songs.length === 0 && !songsLoading && !songsError && !isWelcomeDismissed())) {
      return <WelcomeOverlay />
    }

    let content: ReactNode
    if (shown.kind === "all-songs") {
      // Server-backed source filter — songs already filtered by API
      content = (
        <div className="pb-4">
          <ViewHeader
            title={searching ? "Search" : "All Songs"}
            {...(searching ? {} : listHeader)}
            // searching, no covers stand above: the room is for what is found
            shelf={{ songs: searching ? [] : songs, onPlay: handlePlaySong }}
            pending={songsLoading}
            shuffleLabel="Shuffle all songs"
            search={!phone || searching ? { value: searchQuery, onChange: setSearchQuery, placeholder: searching ? "Songs, artists, albums" : "Search titles, artists, albums, tags...", focus: searching } : undefined}
          />
          <div className="px-4 md:px-4">
          {/* Source filter chips — visible when there is another source or a filter is active */}
          {(addons.some((a) => !a.built_in) || servers.length > 0 || sourceFilter !== null) && (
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
              {servers.map((server) => (
                <SourceFilterChip
                  key={server.id}
                  label={server.name}
                  icon={<Server className="h-3 w-3" />}
                  active={sourceFilter === `server:${server.id}`}
                  onClick={() => setSourceFilter(`server:${server.id}`)}
                />
              ))}
            </div>
          )}
          <OnlineResults searchQuery={searchQuery} source={sourceFilter} />
          {near && lastSearch && <p role="status" className="px-4 pb-3 text-[13px] text-[var(--text-2)]">Nothing is called “{lastSearch}”. These come close:</p>}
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
    } else if (shown.kind === "recently-added") {
      content = (
        <div className="pb-4">
          <ViewHeader title="Recently Added" {...listHeader} shelf={{ songs, onPlay: handlePlaySong }} pending={songsLoading} />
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
    } else if (shown.kind === "history") {
      content = <HistoryView />
    } else if (shown.kind === "filter") {
      content = <MixScreen />
    } else if (shown.kind === "playlist") {
      content = <PlaylistDetail key={shown.playlistId} playlistId={shown.playlistId} />
    } else if (shown.kind === "smart-playlist") {
      content = <SmartPlaylistView key={shown.playlistId} playlistId={shown.playlistId} />
    } else if (shown.kind === "folders") {
      content = <FoldersView />
    } else if (shown.kind === "albums") {
      content = <AlbumsView />
    } else if (shown.kind === "youtube") {
      content = <YouTubeView />
    } else {
      content = <SettingsView />
    }

    return (
      <Suspense fallback={<div className="h-64" />}>
        <Page key={viewKey(shown)} leaving={leaving} scroll={scrollPositions[viewKey(shown)]}>
          {content}
        </Page>
      </Suspense>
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
        mobileOffset={{ bottom: "calc(var(--night-dock, 88px) + 8px)", left: 16, right: 16 }}
        toastOptions={{
          style: { background: "var(--panel)", color: "var(--text)", fontFamily: "inherit" },
          actionButtonStyle: { height: 30, padding: "0 12px", borderRadius: 15, fontSize: 13, fontWeight: 600, background: "var(--fill-2)", color: "var(--text)" },
        }}
      />
      <ToastClickDismiss />
      <ScanDialog />
      <AppMenu />
      <SongDragChip />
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
    <button onClick={onClick} aria-pressed={active} className="chip">
      {icon}
      <span>{label}</span>
    </button>
  )
}

export default App
