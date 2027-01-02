/* Headphones pulled out or Bluetooth gone: the song is paused at its place. Aurora's own engine says so itself
   (`devicelost`); for the web view, which goes on over the speakers, the shell watches while a song plays. */
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { onAndroid } from "@/lib/android"
import { toast } from "@/lib/toast"
import { comeBackPaused } from "@/lib/trimPreview"
import { usePlayerStore } from "@/stores/playerStore"

/** `atPlay`: there was no device when Play was pressed. */
export function pauseWithoutDevice(atPlay = false): void {
  comeBackPaused()
  if (!usePlayerStore.getState().isPlaying) return
  usePlayerStore.getState().togglePlay()
  toast.warning(
    atPlay
      ? "No headphones or speakers found. Connect some and press Play."
      : "Paused: your headphones or speakers are gone. Press Play to go on.",
    { id: "sound-device", duration: 6000 },
  )
}

export function watchSoundDevice(): () => void {
  // Android's own player pauses by itself
  if (onAndroid || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return () => {}
  let watched: boolean | null = null
  const look = () => {
    const { isPlaying } = usePlayerStore.getState()
    if (isPlaying === watched) return
    watched = isPlaying
    void invoke("audio_watch_device", { on: isPlaying }).catch(() => {})
  }
  look()
  const stop = usePlayerStore.subscribe(look)
  const deaf = listen("aurora-device-lost", () => pauseWithoutDevice()).catch(() => () => {})
  return () => {
    stop()
    void deaf.then((end) => end())
  }
}
