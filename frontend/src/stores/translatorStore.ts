/* The files a language needs to be translated on this computer: what is here, what is on its way, what was asked for. */
import { create } from "zustand"
import { api } from "@/lib/api"
import type { TranslatorId } from "@/lib/lyricsLanguage"
import { engineHolds, stopEngine } from "@/lib/translate/engine"
import { useSettingsStore } from "@/stores/settingsStore"

export interface TranslatorLanguage {
  id: TranslatorId
  /** what is still to be downloaded, in bytes, with the engine while it is not here */
  download: number
  size: number
  /** what its files take up here, also those of a download that did not get to its end */
  here: number
  state: "absent" | "loading" | "ready" | "failed"
  done: number
  reason?: "offline" | "disk_full" | "damaged" | "other"
}

type Answer = { data: { languages: TranslatorLanguage[]; engine_ready: boolean } }

export const LANGUAGE_NAMES: Record<TranslatorId, string> = {
  ja: "Japanese", ko: "Korean", ru: "Russian", es: "Spanish", "zh-Hans": "Simplified Chinese", "zh-Hant": "Traditional Chinese",
  indic: "Telugu, Hindi and Tamil",
}

/** The number and its unit stay on one line. */
export const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1e6))}\u00a0MB`

/** How often a download is looked at. */
export const LOOK_MS = 700
/** Where Aurora's server did not say what it can translate, it is asked again after this. */
export const AGAIN_MS = 5000

interface TranslatorState {
  languages: TranslatorLanguage[]
  /** Aurora's server was asked and has answered, or cannot */
  known: boolean
  /** the language whose download is being talked about beside the words */
  asking: TranslatorId | null
  load: () => Promise<void>
  ask: (id: TranslatorId | null) => void
  download: (id: TranslatorId) => Promise<void>
  /** Stops its download, or removes its files. Throws when that did not work. */
  remove: (id: TranslatorId) => Promise<void>
}

let look: ReturnType<typeof setTimeout> | undefined
/** answers that were asked for before the last one that counted say nothing new */
let turn = 0

export const useTranslatorStore = create<TranslatorState>((set, get) => {
  const take = async (request: () => Promise<Answer>) => {
    const mine = ++turn
    clearTimeout(look)
    try {
      const { data } = await request()
      if (mine !== turn) return
      set({ languages: data.languages, known: true })
      const { asking } = get()
      if (asking && data.languages.some((l) => l.id === asking && l.state === "ready")) {
        useSettingsStore.getState().setShowTranslation(true)
        set({ asking: null })
      }
    } finally {
      if (mine === turn && get().languages.some((l) => l.state === "loading")) look = setTimeout(() => void get().load(), LOOK_MS)
    }
  }
  return {
    languages: [],
    known: false,
    asking: null,
    load: () => take(() => api.get<Answer>("/translator")).catch(() => {
      set({ known: true })
      if (!get().languages.length) look = setTimeout(() => void get().load(), AGAIN_MS)
    }),
    ask: (asking) => set({ asking }),
    download: async (id) => {
      const say = (now: Partial<TranslatorLanguage>) =>
        set({ languages: get().languages.map((l) => (l.id === id ? { ...l, ...now } : l)) })
      say({ state: "loading", done: 0, reason: undefined })
      await take(() => api.post<Answer>(`/translator/${id}`, {})).catch(() => {
        clearTimeout(look)
        say({ state: "failed", reason: "other" })
      })
    },
    remove: async (id) => {
      if (engineHolds() === id) stopEngine()
      await take(() => api.delete<Answer>(`/translator/${id}`))
    },
  }
})

export const useTranslatorLanguage = (id: TranslatorId | null) =>
  useTranslatorStore((s) => (id ? s.languages.find((l) => l.id === id) : undefined))
