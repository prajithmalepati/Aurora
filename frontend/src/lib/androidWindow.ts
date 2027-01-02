/* The window on a phone: what the system's bars and the keyboard take, and Back. Apart from android.ts, which the player
   reads and which should bring nothing of the pages with it. */
import { addPluginListener, invoke } from "@tauri-apps/api/core"
import { PLUGIN } from "@/lib/android"
import { back, keepPlaces } from "@/lib/androidBack"
import { pressSlowly } from "@/lib/slowPress"
import { stage } from "@/night/appStage"
import { usePlayerStore } from "@/stores/playerStore"
import { useSettingsStore } from "@/stores/settingsStore"

/** The stores and the scene, for the checks on the emulator; not in an app that is handed out. */
export function installAndroid(): void {
  if (import.meta.env.VITE_ANDROID_CHECKS) Object.assign(window, { __auroraAndroid: { player: usePlayerStore, settings: useSettingsStore, stage } })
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
  // what stands on the bars moves with them without changing its size: whoever measured it measures again
  requestAnimationFrame(() => window.dispatchEvent(new Event("resize")))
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

export function followWindow(): void {
  keepPlaces()
  pressSlowly()
  void followPhone().catch((e) => console.warn(`[android] window: ${String(e)}`))
}
