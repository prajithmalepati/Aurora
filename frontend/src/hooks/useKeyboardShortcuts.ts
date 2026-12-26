import { useEffect, useState, useCallback, useRef } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { keySeek } from "@/night/seek"
import { goBack, requestSeek } from "@/lib/seekBridge"
import { nowPlayingKey } from "./nowPlayingKey"
import { shortcutFor, type Shortcut } from "./shortcutFor"

const DIALOG = '[role="dialog"], [role="alertdialog"]'

/** Open, close or leave Now Playing as the key press asks. */
function moveNowPlaying(e: KeyboardEvent): void {
  const open = nowPlayingKey(e, {
    open: useStage.getState().lifted,
    hasSong: usePlayerStore.getState().currentSong !== null,
    covered: document.querySelector(`${DIALOG}, [data-side-panel]`) !== null,
  })
  if (open !== null) stage.lift(open)
}

/** Five seconds back or on, unless what has the focus used the arrow itself (the Mix wall does). */
function seekBy(e: KeyboardEvent, way: -1 | 1): void {
  const { currentSong, seek, duration } = usePlayerStore.getState()
  if (e.defaultPrevented || !currentSong) return
  e.preventDefault()
  const to = keySeek(way < 0 ? "ArrowLeft" : "ArrowRight", seek, duration || Number.MAX_SAFE_INTEGER)
  if (to !== null) requestSeek(to)
}

/** The page's own search field, where it has one in sight. */
function ownSearch(): HTMLInputElement | null {
  const input = document.querySelector<HTMLInputElement>(".view-search input")
  if (!input?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null
  const { top, bottom, width } = input.getBoundingClientRect()
  return width > 0 && bottom > 0 && top < window.innerHeight ? input : null
}

/** The Mix search box, or the typed query's. The view may still be on its way. */
function focusSearch(selector = '.mix .view-search input, .mix-query-bar input[type="text"]', triesLeft = 10): void {
  setTimeout(() => {
    const input = document.querySelector<HTMLInputElement>(selector)
    if (input) input.focus()
    else if (triesLeft) focusSearch(selector, triesLeft - 1)
  }, 50)
}

export function useKeyboardShortcuts() {
  const [isOverlayOpen, setIsOverlayOpen] = useState(false)

  // Player actions
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.skip)
  const toggleMute = usePlayerStore((s) => s.toggleMute)
  const setVolume = usePlayerStore((s) => s.setVolume)
  const volume = usePlayerStore((s) => s.volume)
  const cycleRepeat = usePlayerStore((s) => s.cycleRepeat)
  const toggleShuffle = usePlayerStore((s) => s.toggleShuffle)

  // Navigation
  const view = useSongStore((s) => s.view)
  const setView = useSongStore((s) => s.setView)
  const playlists = usePlaylistStore((s) => s.playlists)

  // Use refs for values that change but we don't want to re-attach listener for
  const volumeRef = useRef(volume)
  const viewRef = useRef(view)
  const playlistsRef = useRef(playlists)

  // Keep refs in sync so the keydown handler doesn't need to re-attach
  useEffect(() => {
    volumeRef.current = volume
    viewRef.current = view
    playlistsRef.current = playlists
  }, [volume, view, playlists])

  const openOverlay = useCallback(() => setIsOverlayOpen(true), [])
  const closeOverlay = useCallback(() => setIsOverlayOpen(false), [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      const tag = active?.tagName ?? ""
      const isTyping =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        // letters look for a choice there
        tag === "SELECT" ||
        active?.isContentEditable === true

      // Escape — blur, allow dialog to handle rest
      if (e.key === "Escape") {
        moveNowPlaying(e)
        // Always blur on Escape, even when typing
        active?.blur()
        return
      }

      const shortcut = shortcutFor(e)
      if (!shortcut) return

      // nothing happens behind a dialog, nor behind a question
      if (active?.closest(DIALOG)) return

      // the overview (only when not typing)
      if (shortcut === "help") {
        if (!isTyping) {
          e.preventDefault()
          setIsOverlayOpen(true)
        }
        return
      }

      // All remaining shortcuts only fire when NOT typing
      if (isTyping) return

      // F5 would reload the window, F3 open the browser's own search
      if (/^F\d/.test(e.key)) e.preventDefault()

      // reached with the keyboard, a button takes Space for itself; after a click Space still plays or pauses
      if (e.code === "Space" && active?.matches('button:focus-visible, [role="button"]:focus-visible')) return

      if (typeof shortcut === "object") {
        const playlist = playlistsRef.current[shortcut.playlist]
        if (playlist) setView({ kind: "playlist", playlistId: playlist.id })
        return
      }

      actions[shortcut](e)
    }

    /** Ctrl+F and /: the page's search field; in Settings, the search there; else the filter, with its box focused. */
    const find = (e: KeyboardEvent) => {
      e.preventDefault()
      if (viewRef.current.kind === "settings") return focusSearch("[data-settings-search]")
      const own = ownSearch()
      if (own) {
        own.focus()
        return own.select()
      }
      if (viewRef.current.kind !== "filter") setView({ kind: "filter" })
      focusSearch()
    }

    const actions: Record<Exclude<Shortcut, object | "help">, (e: KeyboardEvent) => void> = {
      find,
      fullscreen: (e) => {
        e.preventDefault()
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {})
        } else {
          document.exitFullscreen().catch(() => {})
        }
      },
      "zoom-in": (e) => {
        e.preventDefault()
        useSettingsStore.getState().zoomIn()
      },
      "zoom-out": (e) => {
        e.preventDefault()
        useSettingsStore.getState().zoomOut()
      },
      "zoom-reset": (e) => {
        e.preventDefault()
        useSettingsStore.getState().zoomReset()
      },
      play: (e) => {
        e.preventDefault()
        togglePlay()
      },
      back: (e) => seekBy(e, -1),
      forward: (e) => seekBy(e, 1),
      "now-playing": moveNowPlaying,
      mute: () => toggleMute(),
      next: () => next(),
      previous: goBack,
      shuffle: () => toggleShuffle(),
      repeat: () => cycleRepeat(),
      settings: () => setView(viewRef.current.kind === "settings" ? { kind: "all-songs" } : { kind: "settings" }),
      "open-settings": (e) => {
        e.preventDefault()
        stage.lift(false)
        setView({ kind: "settings" })
        focusSearch("[data-settings-search]")
      },
      "volume-down": () => setVolume(Math.max(0, volumeRef.current - 0.05)),
      "volume-up": () => setVolume(Math.min(1, volumeRef.current + 0.05)),
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [
    togglePlay,
    next,
    toggleMute,
    setVolume,
    cycleRepeat,
    toggleShuffle,
    setView,
  ])

  return {
    isOverlayOpen,
    openOverlay,
    closeOverlay,
  }
}
