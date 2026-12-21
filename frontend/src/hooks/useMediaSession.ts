import { useEffect } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { getAuroraToken, getBaseUrl } from "@/lib/api"
import { songToMediaMetadata } from "@/lib/mediaSession"
import { addonIdOf, artworkProxyUrl } from "@/lib/remoteArtwork"
import { requestSeek } from "@/lib/seekBridge"

/** Same rule as the PlayerBar previous button: past 3 s restart, otherwise go back. */
export function previousTrackAction(seek: number): "restart" | "previous" {
  return seek > 3 ? "restart" : "previous"
}

/** Mirrors the current song and transport onto the OS media controls. */
export function useMediaSession(): void {
  const currentSong = usePlayerStore((s) => s.currentSong)
  const isPlaying = usePlayerStore((s) => s.isPlaying)

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    const ms = navigator.mediaSession
    if (!currentSong) {
      ms.metadata = null
      return
    }
    // Metadata is handed to the OS (MPRIS/D-Bus, SMTC), where any local
    // process can read it, so artwork never carries the sidecar token or a
    // remote URL: it is fetched from the sidecar (remote art through its proxy)
    // with the token in a header and passed as a blob: URL.
    ms.metadata = new MediaMetadata(songToMediaMetadata(currentSong))
    const artPath = currentSong.album_art_path
    const artUrl = artPath
      ? `${getBaseUrl()}/api/album-art/${encodeURIComponent(artPath)}`
      : artworkProxyUrl(currentSong.artwork_url, addonIdOf(currentSong.source))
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
  }, [currentSong])

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    navigator.mediaSession.playbackState = currentSong ? (isPlaying ? "playing" : "paused") : "none"
  }, [currentSong, isPlaying])

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return
    const ms = navigator.mediaSession
    const st = () => usePlayerStore.getState()
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ["play", () => { if (!st().isPlaying) st().togglePlay() }],
      ["pause", () => { if (st().isPlaying) st().togglePlay() }],
      ["nexttrack", () => st().skip()],
      ["previoustrack", () => {
        const action = previousTrackAction(st().seek)
        requestSeek(0)
        if (action === "previous") st().previous()
      }],
      ["seekto", (d) => { if (typeof d.seekTime === "number") requestSeek(d.seekTime) }],
    ]
    for (const [action, fn] of handlers) {
      try { ms.setActionHandler(action, fn) } catch { /* unsupported action */ }
    }
    return () => {
      for (const [action] of handlers) {
        try { ms.setActionHandler(action, null) } catch { /* unsupported action */ }
      }
    }
  }, [])
}
