import { create } from "zustand"
import { FLAT, toEqualizer, type Equalizer } from "@/lib/equalizer"

export type AudioEngine = "web" | "native"
export type CrossfadeCurve = "linear" | "equalpower" | "overlap" | "lagged"
export type LightShow = "full" | "calm" | "off"
export type Pulse = "off" | "soft" | "strong"

/** percent of the aurora's own brightness */
export const BRIGHTNESS = { min: 25, max: 150 }
const clampBrightness = (v: unknown) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(BRIGHTNESS.min, Math.min(BRIGHTNESS.max, v)) : 100

interface SettingsState {
  crossfadeEnabled: boolean
  crossfadeDuration: number
  crossfadeCurve: CrossfadeCurve
  replaygainMode: "off" | "track" | "album"
  respectTrims: boolean
  continuePlayback: boolean
  zoomLevel: number
  audioEngine: AudioEngine
  /** works in Aurora's own engine only */
  equalizer: Equalizer
  lyricsOnlineLookup: boolean
  /** Under each line of the words, how it sounds in Latin letters. */
  showPronunciation: boolean
  /** Under each line of the words, what it says in English. */
  showTranslation: boolean
  /** an assistant on this computer may control the player */
  assistant: boolean
  /** other programs on this computer may ask for a look at new songs */
  tools: boolean
  lightShow: LightShow
  /** the ring of light a new song sends out */
  pulse: Pulse
  coverBass: boolean
  floorCovers: boolean
  /** the covers of a list stand above it */
  coversAbove: boolean
  auroraBrightness: number
  dimWhenIdle: boolean

  setCrossfadeEnabled: (enabled: boolean) => void
  setCrossfadeDuration: (seconds: number) => void
  setCrossfadeCurve: (curve: CrossfadeCurve) => void
  setReplaygainMode: (mode: "off" | "track" | "album") => void
  setRespectTrims: (respect: boolean) => void
  setContinuePlayback: (continuePlayback: boolean) => void
  setAudioEngine: (engine: AudioEngine) => void
  setEqualizer: (equalizer: Equalizer) => void
  setLyricsOnlineLookup: (on: boolean) => void
  setShowPronunciation: (on: boolean) => void
  setShowTranslation: (on: boolean) => void
  setAssistant: (on: boolean) => void
  setTools: (on: boolean) => void
  setLightShow: (lightShow: LightShow) => void
  setPulse: (pulse: Pulse) => void
  setCoverBass: (on: boolean) => void
  setCoversAbove: (on: boolean) => void
  setFloorCovers: (on: boolean) => void
  setAuroraBrightness: (percent: number) => void
  setDimWhenIdle: (on: boolean) => void
  setZoomLevel: (level: number) => void
  zoomIn: () => void
  zoomOut: () => void
  zoomReset: () => void
  applyZoom: () => void
}

async function applyWebviewZoom(level: number) {
  try {
    const { getCurrentWebview } = await import("@tauri-apps/api/webview")
    await getCurrentWebview().setZoom(level / 100)
  } catch {
    // not running under Tauri (dev browser) or capability not granted — no-op
  }
}

function snapZoom(level: number): number {
  const clamped = Math.max(70, Math.min(130, level))
  return Math.round(clamped / 10) * 10
}

function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export const useSettingsStore = create<SettingsState>((set) => ({
  crossfadeEnabled: load("aurora-xfade-enabled", true),
  crossfadeDuration: Math.max(1, Math.min(12, load("aurora-xfade-duration", 5))),
  crossfadeCurve: (() => {
    const raw = load<string>("aurora-xfade-curve", "equalpower")
    const valid: CrossfadeCurve[] = ["linear", "equalpower", "overlap", "lagged"]
    return valid.includes(raw as CrossfadeCurve) ? (raw as CrossfadeCurve) : "equalpower"
  })(),
  replaygainMode: load<"off" | "track" | "album">("aurora-rg-mode", "track"),
  respectTrims: load("aurora-respect-trims", true),
  continuePlayback: load("aurora-continue-playback", true),
  audioEngine: load<string>("aurora-audio-engine", "web") === "native" ? "native" : "web",
  equalizer: toEqualizer(load<unknown>("aurora-equalizer", { on: false, gains: FLAT })),
  lyricsOnlineLookup: load<boolean>("aurora-lyrics-online", false) === true,
  showPronunciation: load<boolean>("aurora-pronunciation", false) === true,
  showTranslation: load<boolean>("aurora-translation", false) === true,
  assistant: load<boolean>("aurora-assistant", false) === true,
  tools: load<boolean>("aurora-tools", false) === true,

  lightShow: (() => {
    const raw = load<string>("aurora-light-show", "full")
    return raw === "calm" || raw === "off" ? raw : "full"
  })(),

  pulse: (() => {
    const raw = load<string>("aurora-pulse", "soft")
    return raw === "off" || raw === "strong" ? raw : "soft"
  })(),
  coverBass: load<boolean>("aurora-cover-bass", true) !== false,
  floorCovers: load<boolean>("aurora-floor-covers", true) !== false,
  coversAbove: load<boolean>("aurora-covers-above", true) !== false,
  auroraBrightness: clampBrightness(load("aurora-brightness", 100)),
  dimWhenIdle: load<boolean>("aurora-dim-idle", true) !== false,

  setPulse: (pulse) => {
    localStorage.setItem("aurora-pulse", JSON.stringify(pulse))
    set({ pulse })
  },
  setCoverBass: (coverBass) => {
    localStorage.setItem("aurora-cover-bass", JSON.stringify(coverBass))
    set({ coverBass })
  },
  setCoversAbove: (coversAbove) => {
    localStorage.setItem("aurora-covers-above", JSON.stringify(coversAbove))
    set({ coversAbove })
  },
  setFloorCovers: (floorCovers) => {
    localStorage.setItem("aurora-floor-covers", JSON.stringify(floorCovers))
    set({ floorCovers })
  },
  setAuroraBrightness: (percent) => {
    const auroraBrightness = clampBrightness(percent)
    localStorage.setItem("aurora-brightness", JSON.stringify(auroraBrightness))
    set({ auroraBrightness })
  },
  setDimWhenIdle: (dimWhenIdle) => {
    localStorage.setItem("aurora-dim-idle", JSON.stringify(dimWhenIdle))
    set({ dimWhenIdle })
  },

  setLightShow: (lightShow) => {
    localStorage.setItem("aurora-light-show", JSON.stringify(lightShow))
    set({ lightShow })
  },

  setCrossfadeEnabled: (enabled) => {
    localStorage.setItem("aurora-xfade-enabled", JSON.stringify(enabled))
    set({ crossfadeEnabled: enabled })
  },

  setCrossfadeDuration: (seconds) => {
    const clamped = Math.max(1, Math.min(12, seconds))
    localStorage.setItem("aurora-xfade-duration", JSON.stringify(clamped))
    set({ crossfadeDuration: clamped })
  },

  setCrossfadeCurve: (curve) => {
    localStorage.setItem("aurora-xfade-curve", JSON.stringify(curve))
    set({ crossfadeCurve: curve })
  },

  setReplaygainMode: (mode) => {
    localStorage.setItem("aurora-rg-mode", JSON.stringify(mode))
    set({ replaygainMode: mode })
  },

  setRespectTrims: (respect) => {
    localStorage.setItem("aurora-respect-trims", JSON.stringify(respect))
    set({ respectTrims: respect })
  },

  setContinuePlayback: (v) => {
    localStorage.setItem("aurora-continue-playback", JSON.stringify(v))
    set({ continuePlayback: v })
  },

  setAudioEngine: (engine) => {
    localStorage.setItem("aurora-audio-engine", JSON.stringify(engine))
    set({ audioEngine: engine })
  },

  setEqualizer: (value) => {
    const equalizer = toEqualizer(value)
    localStorage.setItem("aurora-equalizer", JSON.stringify(equalizer))
    set({ equalizer })
  },

  setShowPronunciation: (on) => {
    localStorage.setItem("aurora-pronunciation", JSON.stringify(on))
    set({ showPronunciation: on })
  },

  setShowTranslation: (on) => {
    localStorage.setItem("aurora-translation", JSON.stringify(on))
    set({ showTranslation: on })
  },

  setLyricsOnlineLookup: (on) => {
    localStorage.setItem("aurora-lyrics-online", JSON.stringify(on))
    set({ lyricsOnlineLookup: on })
  },

  setAssistant: (assistant) => {
    localStorage.setItem("aurora-assistant", JSON.stringify(assistant))
    set({ assistant })
  },

  setTools: (tools) => {
    localStorage.setItem("aurora-tools", JSON.stringify(tools))
    set({ tools })
  },

  zoomLevel: snapZoom(load("aurora-zoom", 100)),

  setZoomLevel: (level) => {
    const snapped = snapZoom(level)
    localStorage.setItem("aurora-zoom", JSON.stringify(snapped))
    set({ zoomLevel: snapped })
    applyWebviewZoom(snapped)
  },

  zoomIn: () => {
    const current = useSettingsStore.getState().zoomLevel
    const next = snapZoom(current + 10)
    localStorage.setItem("aurora-zoom", JSON.stringify(next))
    set({ zoomLevel: next })
    applyWebviewZoom(next)
  },

  zoomOut: () => {
    const current = useSettingsStore.getState().zoomLevel
    const next = snapZoom(current - 10)
    localStorage.setItem("aurora-zoom", JSON.stringify(next))
    set({ zoomLevel: next })
    applyWebviewZoom(next)
  },

  zoomReset: () => {
    localStorage.setItem("aurora-zoom", JSON.stringify(100))
    set({ zoomLevel: 100 })
    applyWebviewZoom(100)
  },

  applyZoom: () => {
    const level = useSettingsStore.getState().zoomLevel
    applyWebviewZoom(level)
  },
}))
