import { create } from "zustand"
import { onAndroid } from "@/lib/android"
import { FLAT, toEqualizer, type Equalizer } from "@/lib/equalizer"
import { toKeys, type ChangedKeys } from "@/lib/shortcuts"
import { store, stored } from "@/lib/storage"

type AudioEngine = "web" | "native"
export type CrossfadeCurve = "linear" | "equalpower" | "overlap" | "lagged"
export type LightShow = "full" | "calm" | "off"
/** what the northern lights look like */
export type Aurora = "ribbons" | "silk" | "curtains"
export type Pulse = "off" | "soft" | "strong"

/** "Aurora behind lists" until it is changed. On a phone the covers that stand on the ground are too wide for the screen. */
export const SKY_AROUND = onAndroid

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
  aurora: Aurora
  /** the aurora goes on behind lists that have covers above them */
  skyAround: boolean
  auroraBrightness: number
  dimWhenIdle: boolean
  /** the shortcuts that have another key than usual */
  shortcutKeys: ChangedKeys

  setShortcutKeys: (keys: ChangedKeys) => void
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
  setAurora: (aurora: Aurora) => void
  setSkyAround: (on: boolean) => void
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

/** What was saved, or `fallback` where that is nothing, or of another type. */
function load<T>(key: string, fallback: T): T {
  try {
    const value: unknown = JSON.parse(stored(key) ?? "null")
    return typeof value === typeof fallback ? (value as T) : fallback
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
  aurora: (() => {
    const raw = load<string>("aurora-sky-kind", "ribbons")
    return raw === "silk" || raw === "curtains" ? raw : "ribbons"
  })(),
  skyAround: load<boolean>("aurora-sky-around", SKY_AROUND) === true,
  auroraBrightness: clampBrightness(load("aurora-brightness", 100)),
  dimWhenIdle: load<boolean>("aurora-dim-idle", true) !== false,

  shortcutKeys: toKeys(load<unknown>("aurora-shortcut-keys", {})),
  setShortcutKeys: (keys) => {
    const shortcutKeys = toKeys(keys)
    set({ shortcutKeys })
    store("aurora-shortcut-keys", JSON.stringify(shortcutKeys))
  },
  setPulse: (pulse) => {
    set({ pulse })
    store("aurora-pulse", JSON.stringify(pulse))
  },
  setCoverBass: (coverBass) => {
    set({ coverBass })
    store("aurora-cover-bass", JSON.stringify(coverBass))
  },
  setCoversAbove: (coversAbove) => {
    set({ coversAbove })
    store("aurora-covers-above", JSON.stringify(coversAbove))
  },
  setAurora: (aurora) => {
    set({ aurora })
    store("aurora-sky-kind", JSON.stringify(aurora))
  },
  setSkyAround: (skyAround) => {
    set({ skyAround })
    store("aurora-sky-around", JSON.stringify(skyAround))
  },
  setFloorCovers: (floorCovers) => {
    set({ floorCovers })
    store("aurora-floor-covers", JSON.stringify(floorCovers))
  },
  setAuroraBrightness: (percent) => {
    const auroraBrightness = clampBrightness(percent)
    set({ auroraBrightness })
    store("aurora-brightness", JSON.stringify(auroraBrightness))
  },
  setDimWhenIdle: (dimWhenIdle) => {
    set({ dimWhenIdle })
    store("aurora-dim-idle", JSON.stringify(dimWhenIdle))
  },

  setLightShow: (lightShow) => {
    set({ lightShow })
    store("aurora-light-show", JSON.stringify(lightShow))
  },

  setCrossfadeEnabled: (enabled) => {
    set({ crossfadeEnabled: enabled })
    store("aurora-xfade-enabled", JSON.stringify(enabled))
  },

  setCrossfadeDuration: (seconds) => {
    const clamped = Math.max(1, Math.min(12, seconds))
    set({ crossfadeDuration: clamped })
    store("aurora-xfade-duration", JSON.stringify(clamped))
  },

  setCrossfadeCurve: (curve) => {
    set({ crossfadeCurve: curve })
    store("aurora-xfade-curve", JSON.stringify(curve))
  },

  setReplaygainMode: (mode) => {
    set({ replaygainMode: mode })
    store("aurora-rg-mode", JSON.stringify(mode))
  },

  setRespectTrims: (respect) => {
    set({ respectTrims: respect })
    store("aurora-respect-trims", JSON.stringify(respect))
  },

  setContinuePlayback: (v) => {
    set({ continuePlayback: v })
    store("aurora-continue-playback", JSON.stringify(v))
  },

  setAudioEngine: (engine) => {
    set({ audioEngine: engine })
    store("aurora-audio-engine", JSON.stringify(engine))
  },

  setEqualizer: (value) => {
    const equalizer = toEqualizer(value)
    set({ equalizer })
    store("aurora-equalizer", JSON.stringify(equalizer))
  },

  setShowPronunciation: (on) => {
    set({ showPronunciation: on })
    store("aurora-pronunciation", JSON.stringify(on))
  },

  setShowTranslation: (on) => {
    set({ showTranslation: on })
    store("aurora-translation", JSON.stringify(on))
  },

  setLyricsOnlineLookup: (on) => {
    set({ lyricsOnlineLookup: on })
    store("aurora-lyrics-online", JSON.stringify(on))
  },

  setAssistant: (assistant) => {
    // stored first: the assistant's door opens with the state, and looks here whether it is wanted
    store("aurora-assistant", JSON.stringify(assistant))
    set({ assistant })
  },

  setTools: (tools) => {
    // stored first, as for the assistant
    store("aurora-tools", JSON.stringify(tools))
    set({ tools })
  },

  zoomLevel: snapZoom(load("aurora-zoom", 100)),

  setZoomLevel: (level) => {
    const snapped = snapZoom(level)
    set({ zoomLevel: snapped })
    store("aurora-zoom", JSON.stringify(snapped))
    void applyWebviewZoom(snapped)
  },

  zoomIn: () => {
    const current = useSettingsStore.getState().zoomLevel
    const next = snapZoom(current + 10)
    set({ zoomLevel: next })
    store("aurora-zoom", JSON.stringify(next))
    void applyWebviewZoom(next)
  },

  zoomOut: () => {
    const current = useSettingsStore.getState().zoomLevel
    const next = snapZoom(current - 10)
    set({ zoomLevel: next })
    store("aurora-zoom", JSON.stringify(next))
    void applyWebviewZoom(next)
  },

  zoomReset: () => {
    set({ zoomLevel: 100 })
    store("aurora-zoom", JSON.stringify(100))
    void applyWebviewZoom(100)
  },

  applyZoom: () => {
    const level = useSettingsStore.getState().zoomLevel
    void applyWebviewZoom(level)
  },
}))
