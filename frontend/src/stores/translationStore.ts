/* The English of the last songs, line by line as it comes in. */
import { create } from "zustand"
import type { TranslatorId } from "@/lib/lyricsLanguage"
import { stopEngine, translateAll } from "@/lib/translate/engine"
import type { IndicLanguage } from "@/lib/translate/indic"
import { englishOf, textOf, versesOf } from "@/lib/translate/verses"
import { useSettingsStore } from "@/stores/settingsStore"

export const KEPT_SONGS = 20

export type English = (string | null)[]

export interface Translation {
  english: English
  /** verses that were through the engine */
  verses: number
  finished: boolean
  failed: boolean
}

interface TranslationState {
  /** by what was translated, the last used at the end */
  songs: Map<string, Translation>
  /** Translates what is still missing. Returns what stops it; what came in until then is kept. */
  translate: (id: TranslatorId, lines: readonly string[], wanted: readonly boolean[], from?: IndicLanguage) => () => void
}

export const songKey = (id: TranslatorId, lines: readonly string[]) => `${id}\n${lines.join("\n")}`

export const useTranslationStore = create<TranslationState>((set, get) => ({
  songs: new Map(),
  translate: (id, lines, wanted, from) => {
    const key = songKey(id, lines)
    const verses = versesOf(lines, wanted)
    const now = () => get().songs.get(key) ?? { english: lines.map(() => null), verses: 0, finished: verses.length === 0, failed: false }
    const keep = (song: Translation) => {
      const songs = new Map(get().songs)
      songs.delete(key)
      songs.set(key, song)
      for (const old of songs.keys()) {
        if (songs.size <= KEPT_SONGS) break
        songs.delete(old)
      }
      set({ songs })
    }
    keep({ ...now(), failed: false })
    let stopped = now().finished
    if (stopped) return () => {}

    let text = ""
    const next = () => {
      const verse = stopped ? undefined : verses[now().verses]
      return verse && (text = textOf(lines, verse))
    }
    translateAll(id, next, (answer) => {
      if (stopped) return
      const song = now()
      const english = [...song.english]
      englishOf(text, answer).forEach((line, i) => (english[verses[song.verses][i]] = line))
      keep({ english, verses: song.verses + 1, finished: song.verses + 1 === verses.length, failed: false })
    }, from).catch(() => {
      if (!stopped) keep({ ...now(), failed: true })
    })
    return () => {
      stopped = true
    }
  },
}))

useSettingsStore.subscribe((now, before) => {
  if (before.showTranslation && !now.showTranslation) stopEngine()
})
