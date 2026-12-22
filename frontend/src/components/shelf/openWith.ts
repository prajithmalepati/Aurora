import { stage } from "@/night/appStage"
import { usePlayerStore } from "@/stores/playerStore"

/** Open the song page as soon as this song is the current one. */
export function openWith(id: number) {
  if (usePlayerStore.getState().currentSong?.id === id) return stage.lift(true)
  const stop = () => {
    off()
    clearTimeout(late)
  }
  const off = usePlayerStore.subscribe((s) => {
    if (s.currentSong?.id !== id) return
    stop()
    // the queue is in the scene once every listener of this change has run
    queueMicrotask(() => stage.lift(true))
  })
  const late = setTimeout(stop, 4000)
}
