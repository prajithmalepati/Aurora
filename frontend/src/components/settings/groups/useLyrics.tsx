import { useSettingsStore } from "@/stores/settingsStore"
import { Switch } from "../controls"
import { differs, type Setting } from "../setting"

export function useLyrics(): Setting[] {
  const on = useSettingsStore((s) => s.lyricsOnlineLookup)
  const set = useSettingsStore((s) => s.setLyricsOnlineLookup)
  const sound = useSettingsStore((s) => s.showPronunciation)
  const setSound = useSettingsStore((s) => s.setShowPronunciation)
  return [
    {
      id: "lyrics-online", group: "connections", section: "Lyrics", name: "Look up lyrics online",
      line: "Sends only the song's title, artist, album and length to lrclib.net. No files, no account, nothing else from your library. Words in your files, or in .lrc files beside them, are always shown without it.",
      words: "lyrics words karaoke lrc lrclib internet text",
      control: <Switch label="Look up lyrics online" on={on} onChange={set} />,
      press: () => set(!on),
      ...differs(on, false, set),
    },
    {
      id: "lyrics-pronunciation", group: "connections", section: "Lyrics", name: "Show pronunciation",
      line: "Under each line, how it sounds in Latin letters. Made on this computer; not a translation.",
      words: "lyrics words romaji pinyin romanization transliteration latin japanese chinese korean hindi telugu tamil russian",
      control: <Switch label="Show pronunciation" on={sound} onChange={setSound} />,
      press: () => setSound(!sound),
      ...differs(sound, false, setSound),
    },
  ]
}
