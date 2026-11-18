import { useEffect } from "react"
import { usePlayerStore } from "@/stores/playerStore"
import { getBaseUrl, withToken } from "@/lib/api"
import { songToMediaMetadata } from "@/lib/mediaSession"
import { requestSeek } from "@/lib/seekBridge"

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
    const m = songToMediaMetadata(currentSong, (p) =>
      withToken(`${getBaseUrl()}/api/album-art/${p}`),
    )
    ms.metadata = new MediaMetadata(m)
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
      ["previoustrack", () => { requestSeek(0); st().previous() }],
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
