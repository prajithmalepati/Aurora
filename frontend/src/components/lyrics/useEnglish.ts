import { useEffect, useMemo, useState } from "react"
import { lyricsLanguage } from "@/lib/lyricsLanguage"
import { useSettingsStore } from "@/stores/settingsStore"
import { songKey, useTranslationStore, type English } from "@/stores/translationStore"
import { useTranslatorLanguage, useTranslatorStore, type TranslatorLanguage } from "@/stores/translatorStore"
import type { Lyrics } from "@/types/lyrics"

const NO_LINES: string[] = []

export interface SongEnglish {
  /** the song's language, when it can be translated */
  file: TranslatorLanguage | undefined
  /** it is not known yet whether it can be translated */
  waiting: boolean
  /** line by line, while it is shown */
  english: English | undefined
  state: "off" | "working" | "done" | "failed"
  again: () => void
}

/** The words of a song in English while they are on screen and wanted. */
export function useEnglish(lyrics: Lyrics | null, open: boolean): SongEnglish {
  const lines = useMemo(
    () => (lyrics?.synced?.length ? lyrics.synced.map((l) => l.line) : lyrics?.plain?.split("\n") ?? NO_LINES),
    [lyrics],
  )
  const { language, from, wanted } = useMemo(() => lyricsLanguage(lines), [lines])
  const key = useMemo(() => (language ? songKey(language, lines) : ""), [language, lines])
  const file = useTranslatorLanguage(language)
  const on = useSettingsStore((s) => s.showTranslation) && file?.state === "ready"
  const song = useTranslationStore((s) => (on ? s.songs.get(key) : undefined))
  const [turn, setTurn] = useState(0)

  const known = useTranslatorStore((s) => s.known)
  const missing = open && language !== null && !file
  useEffect(() => {
    if (missing) void useTranslatorStore.getState().load()
  }, [missing])

  useEffect(() => {
    if (open && on && language) return useTranslationStore.getState().translate(language, lines, wanted, from)
  }, [open, on, language, from, lines, wanted, turn])

  return {
    file,
    waiting: missing && !known,
    english: song?.english,
    state: !on ? "off" : song?.failed ? "failed" : song?.finished ? "done" : "working",
    again: () => setTurn((t) => t + 1),
  }
}
