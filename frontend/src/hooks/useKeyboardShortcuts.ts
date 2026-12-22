import { useEffect, useState, useCallback, useRef } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { useSongStore } from "@/stores/songStore"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { stage } from "@/night/appStage"
import { useStage } from "@/night/stage"
import { nowPlayingKey } from "./nowPlayingKey"

/** Open, close or leave Now Playing as the key press asks. */
function moveNowPlaying(e: KeyboardEvent): void {
  const open = nowPlayingKey(e, {
    open: useStage.getState().lifted,
    hasSong: usePlayerStore.getState().currentSong !== null,
    covered: document.querySelector('[role="dialog"], [aria-label="Close queue panel"]') !== null,
  })
  if (open !== null) stage.lift(open)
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

      const meta = e.metaKey || e.ctrlKey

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

      // ? — show keyboard shortcuts overlay (only when not typing)
      if (e.key === "?" && !meta && !e.shiftKey) {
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

      // Cmd/Ctrl+F — focus filter / Mix search input
      if (meta && e.key === "f" && !e.shiftKey) {
        e.preventDefault()
        if (viewRef.current.kind !== "filter") {
          setView({ kind: "filter" })
        }
        focusSearch()
        return
      }

      // Cmd/Ctrl+K — command palette
      if (meta && e.key === "k" && !e.shiftKey) {
        e.preventDefault()
        setIsCommandPaletteOpen(true)
        return
      }

      // Cmd/Ctrl+Shift+F — toggle fullscreen
      if (meta && e.shiftKey && e.key === "f") {
        e.preventDefault()
        if (!document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {})
        } else {
          document.exitFullscreen().catch(() => {})
        }
        return
      }

      // Cmd/Ctrl + Plus/Equal — zoom in
      if (meta && (e.key === "=" || e.key === "+")) {
        e.preventDefault()
        useSettingsStore.getState().zoomIn()
        return
      }

      // Cmd/Ctrl + Minus — zoom out
      if (meta && e.key === "-") {
        e.preventDefault()
        useSettingsStore.getState().zoomOut()
        return
      }

      // Cmd/Ctrl + 0 — reset zoom
      if (meta && e.code === "Digit0") {
        e.preventDefault()
        useSettingsStore.getState().zoomReset()
        return
      }

      switch (e.code) {
        case "Space":
          e.preventDefault()
          togglePlay()
          break

        case "ArrowRight":
          e.preventDefault()
          next()
          break

        case "ArrowLeft":
          e.preventDefault()
          previous()
          break

        case "KeyF":
          moveNowPlaying(e)
          break

        case "KeyM":
          toggleMute()
          break

        case "KeyN":
          next()
          break

        case "KeyP":
          previous()
          break

        case "KeyL":
          toggleShuffle()
          break

        case "KeyR":
          cycleRepeat()
          break

        case "KeyS":
          // Toggle settings panel
          setView(
            viewRef.current.kind === "settings"
              ? { kind: "all-songs" }
              : { kind: "settings" }
          )
          break

        case "BracketLeft":
          // Decrease volume by 5%
          setVolume(Math.max(0, volumeRef.current - 0.05))
          break

        case "BracketRight":
          // Increase volume by 5%
          setVolume(Math.min(1, volumeRef.current + 0.05))
          break

        case "Slash":
          e.preventDefault()
          if (viewRef.current.kind !== "filter") {
            setView({ kind: "filter" })
          }
          focusSearch()
          break

        case "Digit1":
        case "Digit2":
        case "Digit3":
        case "Digit4":
        case "Digit5":
        case "Digit6":
        case "Digit7":
        case "Digit8":
        case "Digit9": {
          const idx = parseInt(e.code.replace("Digit", ""), 10) - 1
          const pl = playlistsRef.current[idx]
          if (pl) {
            setView({ kind: "playlist", playlistId: pl.id })
          }
          break
        }
      }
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
