/* A setting that differs from how Aurora came offers to go back. */
import { useSettingsStore } from "@/stores/settingsStore"
import type { Target } from "./types"

type Settings = ReturnType<typeof useSettingsStore.getState>

const SETTINGS = {
  crossfade: ["crossfadeEnabled", true, "setCrossfadeEnabled"],
  duration: ["crossfadeDuration", 5, "setCrossfadeDuration"],
  curve: ["crossfadeCurve", "equalpower", "setCrossfadeCurve"],
  replaygain: ["replaygainMode", "track", "setReplaygainMode"],
  trims: ["respectTrims", true, "setRespectTrims"],
  continue: ["continuePlayback", true, "setContinuePlayback"],
  engine: ["audioEngine", "web", "setAudioEngine"],
  lyrics: ["lyricsOnlineLookup", false, "setLyricsOnlineLookup"],
  lightShow: ["lightShow", "full", "setLightShow"],
  pulse: ["pulse", "soft", "setPulse"],
  coverBass: ["coverBass", true, "setCoverBass"],
  floorCovers: ["floorCovers", true, "setFloorCovers"],
  brightness: ["auroraBrightness", 100, "setAuroraBrightness"],
  dim: ["dimWhenIdle", true, "setDimWhenIdle"],
  zoom: ["zoomLevel", 100, "setZoomLevel"],
} as const

export type SettingName = keyof typeof SETTINGS

export const isChanged = (name: SettingName, state: Settings) => state[SETTINGS[name][0]] !== SETTINGS[name][1]

export function settingTarget(name: SettingName): Target {
  const [, fallback, setter] = SETTINGS[name]
  const state = useSettingsStore.getState()
  return {
    kind: "setting",
    changed: isChanged(name, state),
    reset: () => (state[setter] as (value: typeof fallback) => void)(fallback),
  }
}
