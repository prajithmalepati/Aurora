import { useEffect, useState, useCallback, useRef } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { keySeek } from "@/night/seek"
import { requestSeek } from "@/lib/seekBridge"
import { nowPlayingKey } from "./nowPlayingKey"
import { shortcutFor, type Shortcut } from "./shortcutFor"

/** Open, close or leave Now Playing as the key press asks. */
function moveNowPlaying(e: KeyboardEvent): void {
  const open = nowPlayingKey(e, {
    open: useStage.getState().lifted,
    hasSong: usePlayerStore.getState().currentSong !== null,
    covered: document.querySelector('[role="dialog"], [data-side-panel]') !== null,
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

/** The Mix search box, or the typed query's. The view may still be on its way. */
function focusSearch(triesLeft = 10): void {
  setTimeout(() => {
    const input = document.querySelector<HTMLInputElement>('.mix-search input, .mix-query-bar input[type="text"]')
    if (input) input.focus()
    else if (triesLeft) focusSearch(triesLeft - 1)
  }, 50)
}

export function useKeyboardShortcuts() {
  const [isOverlayOpen, setIsOverlayOpen] = useState(false)
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false)
  const isCommandPaletteOpenRef = useRef(false)

  // Player actions
  const togglePlay = usePlayerStore((s) => s.togglePlay)
  const next = usePlayerStore((s) => s.skip)
  const previous = usePlayerStore((s) => s.previous)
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
    isCommandPaletteOpenRef.current = isCommandPaletteOpen
    volumeRef.current = volume
    viewRef.current = view
    playlistsRef.current = playlists
  }, [isCommandPaletteOpen, volume, view, playlists])

  const openOverlay = useCallback(() => setIsOverlayOpen(true), [])
  const closeOverlay = useCallback(() => setIsOverlayOpen(false), [])
  const openCommandPalette = useCallback(() => setIsCommandPaletteOpen(true), [])
  const closeCommandPalette = useCallback(() => setIsCommandPaletteOpen(false), [])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      const tag = active?.tagName ?? ""
      const isTyping =
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        active?.isContentEditable === true

      // Escape — close command palette, blur, allow dialog to handle rest
      if (e.key === "Escape") {
        if (isCommandPaletteOpenRef.current) {
          setIsCommandPaletteOpen(false)
          return
        }
        moveNowPlaying(e)
        // Always blur on Escape, even when typing
        active?.blur()
        return
      }

      const shortcut = shortcutFor(e)
      if (!shortcut) return

      // the overview (only when not typing)
      if (shortcut === "help") {
        if (!isTyping) {
          e.preventDefault()
          setIsOverlayOpen(true)
        }
        return
      }

      const isInDialog = active?.closest('[role="dialog"]') !== null || 
                         active?.closest('[data-slot="dialog-content"]') !== null

      // All remaining shortcuts only fire when NOT typing and NOT in a dialog
      if (isTyping || isInDialog) return

      if (typeof shortcut === "object") {
        const playlist = playlistsRef.current[shortcut.playlist]
        if (playlist) setView({ kind: "playlist", playlistId: playlist.id })
        return
      }

      actions[shortcut](e)
    }

    /** Ctrl+F and /: the filter, with its search box focused. */
    const find = (e: KeyboardEvent) => {
      e.preventDefault()
      if (viewRef.current.kind !== "filter") setView({ kind: "filter" })
      focusSearch()
    }

    const actions: Record<Exclude<Shortcut, object | "help">, (e: KeyboardEvent) => void> = {
      find,
      palette: (e) => {
        e.preventDefault()
        setIsCommandPaletteOpen(true)
      },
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
      previous: () => previous(),
      shuffle: () => toggleShuffle(),
      repeat: () => cycleRepeat(),
      settings: () => setView(viewRef.current.kind === "settings" ? { kind: "all-songs" } : { kind: "settings" }),
      "volume-down": () => setVolume(Math.max(0, volumeRef.current - 0.05)),
      "volume-up": () => setVolume(Math.min(1, volumeRef.current + 0.05)),
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [
    togglePlay,
    next,
    previous,
    toggleMute,
    setVolume,
    cycleRepeat,
    toggleShuffle,
    setView,
  ])

  return {
    isOverlayOpen,
    isCommandPaletteOpen,
    openOverlay,
    closeOverlay,
    openCommandPalette,
    closeCommandPalette,
  }
}
