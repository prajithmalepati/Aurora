/* Hearing a trim before it is saved: the song plays alone from handle to handle, and what was there comes back after. */
import { requestSeek } from "@/lib/seekBridge"
import { isPreviewing, keptQueue, usePlayerStore } from "@/stores/playerStore"
import type { Song } from "@/types"

const whatIsThere = () => {
  const now = usePlayerStore.getState()
  const { queueHistory, repeatMode, isPlaying, seek, duration } = now
  return { ...keptQueue(now), queueHistory, repeatMode, isPlaying, seek, duration }
}

let kept: ReturnType<typeof whatIsThere> | null = null

export function previewTrim(song: Song, startMs: number, endMs: number): void {
  const now = usePlayerStore.getState()
  if (!isPreviewing(now)) kept = whatIsThere()
  const currentSong = { ...song, start_time_ms: startMs, end_time_ms: endMs }
  const queueSeq = now.queueSeq + 1
  const same = now.currentSong?.id === song.id
  usePlayerStore.setState({
    queueSeq, previewSeq: queueSeq, currentSong, queue: [currentSong], queueIndex: 0, originalQueue: [], isShuffled: false,
    queueHistory: [], queuePlaylistId: null, queueByHand: [], queueFrom: null, repeatMode: "none", isPlaying: true,
    ...(!same && { seek: startMs / 1000, duration: song.duration ?? 0 }),
  })
  if (same) requestSeek(startMs / 1000)
}

/** The headphones are gone: what comes back must not start over the speakers. */
export function comeBackPaused(): void {
  if (kept) kept.isPlaying = false
}

/** Back to what was there, unless something else has been started since. */
export function endPreview(): void {
  const was = kept
  kept = null
  const now = usePlayerStore.getState()
  if (!was || !isPreviewing(now)) return
  const same = was.currentSong?.id === now.currentSong?.id
  // another song's engine is told its place before it loads
  usePlayerStore.setState({ ...was, queueSeq: now.queueSeq + 1, ...(!same && { broughtBack: was.currentSong?.id ?? null }) })
  if (same) requestSeek(was.seek)
}
