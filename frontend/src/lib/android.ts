/* The Android trial: asks for the music and tells the phone's media session what plays. Does nothing elsewhere. */
import { addPluginListener, invoke } from "@tauri-apps/api/core"
import { requestSeek } from "@/lib/seekBridge"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"

export const onAndroid =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && /Android/.test(navigator.userAgent)

const PLUGIN = "plugin:aurora-mobile|"

/** Ask for the right to read music and give back the phone's music folder. */
export async function androidMusicFolder(): Promise<string> {
  // a refusal or a fault here must not leave the button dead: the scan then says what it cannot read
  const failed = (step: string) => (e: unknown) => console.warn(`[android] ${step}: ${JSON.stringify(e)} ${String(e)}`)
  await invoke(`${PLUGIN}request_permissions`, { permissions: ["audio", "storage", "notifications"] }).catch(failed("permission"))
  const found = await invoke<{ path: string }>(`${PLUGIN}music_dir`).catch(failed("folder"))
  return found?.path ?? "/storage/emulated/0/Music"
}

/** What the checks on the emulator reach for. */
const trial = {
  player: usePlayerStore,
  settings: useSettingsStore,
  /** Off while Android's own player is tried. */
  mirror: true,
  focus: false,
  /** On to try whether a web view that is not paused goes on to the next song. */
  awake: false,
}

function tellSession() {
  const { currentSong, isPlaying, seek, duration } = usePlayerStore.getState()
  if (!trial.mirror || !currentSong) return
  const session = {
    playing: isPlaying,
    title: currentSong.title,
    artist: currentSong.artist ?? "",
    position: seek,
    duration,
    focus: trial.focus,
    awake: trial.awake,
  }
  invoke(`${PLUGIN}session`, { ...session }).catch((e) => console.warn("[android] session", e))
}

function pressed({ action, position }: { action: string; position: number }) {
  console.log("[android] pressed", action)
  const player = usePlayerStore.getState()
  if (action === "play" && !player.isPlaying) player.togglePlay()
  if (action === "pause" && player.isPlaying) player.togglePlay()
  if (action === "next") player.skip()
  if (action === "previous") player.previous()
  if (action === "seek") requestSeek(position)
}

export function installAndroid(): void {
  Object.assign(window, { __auroraAndroid: trial })
  addPluginListener("aurora-mobile", "media", pressed).catch((e) => console.warn("[android] listen", e))
  usePlayerStore.subscribe((now, before) => {
    if (now.isPlaying !== before.isPlaying || now.currentSong?.id !== before.currentSong?.id) tellSession()
  })
  // the place in the song, for the lock screen's bar
  setInterval(() => {
    if (usePlayerStore.getState().isPlaying) tellSession()
  }, 5000)
}
