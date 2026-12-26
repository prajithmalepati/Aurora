import { songStart, usePlayerStore } from "@/stores/playerStore"

// Lets code outside PlayerBar (OS media controls) reach the player's seek path,
// which lives in the one useAudioPlayer instance mounted by PlayerBar.
let seekImpl: ((seconds: number) => void) | null = null

export function registerSeek(fn: ((seconds: number) => void) | null): void {
  seekImpl = fn
}

export function requestSeek(seconds: number): void {
  seekImpl?.(seconds)
}

/** Previous: past 3 s the song starts again, at its cut if it has one; before that the song before it plays. */
export function goBack(): void {
  const { currentSong, seek, previous } = usePlayerStore.getState()
  const start = songStart(currentSong)
  requestSeek(start)
  if (seek - start <= 3) previous()
}
