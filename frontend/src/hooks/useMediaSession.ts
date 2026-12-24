import { useEffect } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { getAuroraToken } from "@/lib/api"
import { songToMediaMetadata } from "@/lib/mediaSession"
import { requestSeek } from "@/lib/seekBridge"
import { connectShellMedia, coverOf, useShellMedia, type Button } from "@/lib/shellMedia"
import { watchSoundDevice } from "@/lib/soundDevice"

/** Same rule as the PlayerBar previous button: past 3 s restart, otherwise go back. */
export function previousTrackAction(seek: number): "restart" | "previous" {
  return seek > 3 ? "restart" : "previous"
}

/** What the system's buttons do, whether the page or the shell got them. */
export function press(button: Button): void {
  const player = usePlayerStore.getState()
  switch (button.action) {
    case "play":
    case "pause":
      if (player.isPlaying !== (button.action === "play")) player.togglePlay()
      return
    case "toggle":
      return player.togglePlay()
    case "next":
      return player.skip()
    case "previous": {
      const action = previousTrackAction(player.seek)
      requestSeek(0)
      if (action === "previous") player.previous()
      return
    }
    case "seek":
      return requestSeek(button.to)
  }
}

/** Mirrors the current song and transport onto the OS media controls: the page's own for sound the page makes, the
 *  shell's for the songs of Aurora's own engine. */
export function useMediaSession(): void {
  const currentSong = usePlayerStore((s) => s.currentSong)
  const isPlaying = usePlayerStore((s) => s.isPlaying)
  const byShell = useShellMedia((s) => s.shows)

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    const ms = navigator.mediaSession
    if (!currentSong || byShell) {
      ms.metadata = null
      return
    }
    // Metadata is handed to the OS (MPRIS/D-Bus, SMTC), where any local
    // process can read it, so artwork never carries the sidecar token or a
    // remote URL: it is fetched from the sidecar (remote art through its proxy)
    // with the token in a header and passed as a blob: URL.
    ms.metadata = new MediaMetadata(songToMediaMetadata(currentSong))
    const artUrl = coverOf(currentSong)
    if (!artUrl) return
    let objectUrl: string | null = null
    let cancelled = false
    const token = getAuroraToken()
    fetch(artUrl, {
      headers: token ? { "X-Aurora-Token": token } : {},
    })
      .then((res) => (res.ok ? res.blob() : null))
      .then((blob) => {
        if (!blob || cancelled) return
        objectUrl = URL.createObjectURL(blob)
        ms.metadata = new MediaMetadata(songToMediaMetadata(currentSong, objectUrl))
      })
      .catch(() => { /* artwork is optional */ })
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [currentSong, byShell])

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    navigator.mediaSession.playbackState = currentSong && !byShell ? (isPlaying ? "playing" : "paused") : "none"
  }, [currentSong, isPlaying, byShell])

  useEffect(() => {
    if (byShell || typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    const ms = navigator.mediaSession
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => press({ action: "play" })],
      ["pause", () => press({ action: "pause" })],
      ["nexttrack", () => press({ action: "next" })],
      ["previoustrack", () => press({ action: "previous" })],
      ["seekto", (d) => { if (typeof d.seekTime === "number") press({ action: "seek", to: d.seekTime }) }],
    ]
    for (const [action, fn] of handlers) {
      try { ms.setActionHandler(action, fn) } catch { /* unsupported action */ }
    }
    return () => {
      for (const [action] of handlers) {
        try { ms.setActionHandler(action, null) } catch { /* unsupported action */ }
      }
    }
  }, [byShell])

  useEffect(() => connectShellMedia(press), [])
  useEffect(watchSoundDevice, [])
}
