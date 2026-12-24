/* What only a phone needs from the window: whether this is one, and asking for the music. */
import { invoke } from "@tauri-apps/api/core"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"

export const onAndroid =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && /Android/.test(navigator.userAgent)

export const PLUGIN = "plugin:aurora-mobile|"

/** Ask for the right to read music and give back the phone's music folder. */
export async function androidMusicFolder(): Promise<string> {
  // a refusal or a fault here must not leave the button dead: the scan then says what it cannot read
  const failed = (step: string) => (e: unknown) => console.warn(`[android] ${step}: ${JSON.stringify(e)} ${String(e)}`)
  // which rights there are to ask for depends on the Android version
  const found = await invoke<{ path: string; ask: string[] }>(`${PLUGIN}music_dir`).catch(failed("folder"))
  if (found) await invoke(`${PLUGIN}request_permissions`, { permissions: found.ask }).catch(failed("permission"))
  return found?.path ?? "/storage/emulated/0/Music"
}

/** The stores, for the checks on the emulator; not in an app that is handed out. */
export function installAndroid(): void {
  if (import.meta.env.VITE_ANDROID_CHECKS) Object.assign(window, { __auroraAndroid: { player: usePlayerStore, settings: useSettingsStore } })
}
