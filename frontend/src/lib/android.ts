/* What only a phone needs from the window: whether this is one, and asking for the music. */
import { addPluginListener, invoke } from "@tauri-apps/api/core"
import { back, keepPlaces } from "@/lib/androidBack"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"

export const onAndroid =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window && /Android/.test(navigator.userAgent)

const PLUGIN = "plugin:aurora-mobile|"

/** Ask for the right to read music and give back the phone's music folder. */
export async function androidMusicFolder(): Promise<string> {
  // a refusal or a fault here must not leave the button dead: the scan then says what it cannot read
  const failed = (step: string) => (e: unknown) => console.warn(`[android] ${step}: ${JSON.stringify(e)} ${String(e)}`)
  // which rights there are to ask for depends on the Android version
  const found = await invoke<{ path: string; ask: string[] }>(`${PLUGIN}music_dir`).catch(failed("folder"))
  if (found) await invoke(`${PLUGIN}request_permissions`, { permissions: found.ask }).catch(failed("permission"))
  return found?.path ?? "/storage/emulated/0/Music"
}

interface Bars {
  top: number
  right: number
  bottom: number
  left: number
  keyboard: boolean
}

/** What phone.css keeps clear of: the system's bars, and the bar at the bottom while the keyboard is open. */
function showBars({ keyboard, ...sides }: Bars): void {
  const root = document.documentElement
  for (const [side, size] of Object.entries(sides)) root.style.setProperty(`--bar-${side}`, `${size}px`)
  root.toggleAttribute("data-keyboard", !!keyboard)
}

/** The system's bars and Back. */
async function followPhone(): Promise<void> {
  await addPluginListener("aurora-mobile", "bars", showBars)
  await addPluginListener("aurora-mobile", "back", () => {
    if (!back()) void invoke(`${PLUGIN}leave`)
  })
  // the first answer comes before the system has said anything
  const now = await invoke<Partial<Bars>>(`${PLUGIN}bars`)
  if (now.top !== undefined) showBars(now as Bars)
}

export function installAndroid(): void {
  keepPlaces()
  void followPhone().catch((e) => console.warn(`[android] phone: ${String(e)}`))
  // the stores, for the checks on the emulator; not in an app that is handed out
  if (import.meta.env.VITE_ANDROID_CHECKS) Object.assign(window, { __auroraAndroid: { player: usePlayerStore, settings: useSettingsStore } })
}
