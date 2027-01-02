import { useEffect, useState } from "react"
import { toast } from "@/lib/toast"
import { useLyricsAddressStore, useLyricsHost } from "@/stores/lyricsAddressStore"
import { device } from "@/lib/android"
import { useSettingsStore } from "@/stores/settingsStore"
import { useTranslatorStore } from "@/stores/translatorStore"
import { Action, Switch } from "../controls"
import { LyricsAddressForm } from "../LyricsAddressForm"
import { TranslatorLanguages } from "../TranslatorLanguages"
import { differs, type Setting } from "../setting"

const keep = (address: string | null) =>
  void useLyricsAddressStore.getState().save(address).catch(() => toast.error("The address could not be saved"))

export function useLyrics(): Setting[] {
  const on = useSettingsStore((s) => s.lyricsOnlineLookup)
  const set = useSettingsStore((s) => s.setLyricsOnlineLookup)
  const sound = useSettingsStore((s) => s.showPronunciation)
  const setSound = useSettingsStore((s) => s.setShowPronunciation)
  const english = useSettingsStore((s) => s.showTranslation)
  const setEnglish = useSettingsStore((s) => s.setShowTranslation)
  const languages = useTranslatorStore((s) => s.languages)
  const here = languages.filter((l) => l.state === "ready" || (l.state !== "loading" && l.here > 0))
  const address = useLyricsAddressStore((s) => s.address)
  const host = useLyricsHost()
  const [changing, setChanging] = useState(false)
  useEffect(() => {
    void useLyricsAddressStore.getState().load()
    void useTranslatorStore.getState().load()
  }, [])
  return [
    {
      id: "lyrics-online", group: "connections", section: "Lyrics", name: "Look up lyrics online",
      line: `Sends only the song's title, artist, album and length to ${host}. No files, no account, nothing else from your library. Words in your files, or in .lrc files beside them, are always shown without it.`,
      words: "lyrics words karaoke lrc lrclib internet text",
      control: <Switch label="Look up lyrics online" on={on} onChange={set} />,
      press: () => set(!on),
      ...differs(on, false, set),
    },
    {
      id: "lyrics-address", group: "connections", section: "Lyrics", name: "Look up lyrics at",
      line: address ?? "lrclib.net. You can use another server that answers the same way.",
      words: "lyrics words lrclib address server url own",
      control: !changing && <Action onClick={() => setChanging(true)}>Change</Action>,
      below: changing && <LyricsAddressForm onDone={() => setChanging(false)} />,
      ...differs(address, null, keep),
    },
    {
      id: "lyrics-pronunciation", group: "connections", section: "Lyrics", name: "Show pronunciation",
      line: `Under each line, how it sounds in Latin letters. Made on this ${device}; not a translation.`,
      words: "lyrics words romaji pinyin romanization transliteration latin japanese chinese korean hindi telugu tamil russian",
      control: <Switch label="Show pronunciation" on={sound} onChange={setSound} />,
      press: () => setSound(!sound),
      ...differs(sound, false, setSound),
    },
    {
      id: "lyrics-translation", group: "connections", section: "Lyrics", name: "Show translation",
      line: `Under each line, what it says in English, for songs in Japanese, Korean, Chinese, Russian, Spanish, Telugu, Hindi and Tamil. Made on this ${device}; it can be wrong.`,
      words: "lyrics words translate english japanese korean chinese russian spanish telugu hindi tamil language",
      control: <Switch label="Show translation" on={english} onChange={setEnglish} />,
      press: () => setEnglish(!english),
      below: here.length > 0 && <TranslatorLanguages languages={here} />,
      ...differs(english, false, setEnglish),
    },
  ]
}
