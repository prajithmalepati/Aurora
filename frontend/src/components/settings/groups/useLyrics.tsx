import { useEffect, useState } from "react"
import { toast } from "@/lib/toast"
import { useLyricsAddressStore, useLyricsHost } from "@/stores/lyricsAddressStore"
import { useSettingsStore } from "@/stores/settingsStore"
import { Action, Switch } from "../controls"
import { LyricsAddressForm } from "../LyricsAddressForm"
import { differs, type Setting } from "../setting"

const keep = (address: string | null) =>
  void useLyricsAddressStore.getState().save(address).catch(() => toast.error("The address could not be saved"))

export function useLyrics(): Setting[] {
  const on = useSettingsStore((s) => s.lyricsOnlineLookup)
  const set = useSettingsStore((s) => s.setLyricsOnlineLookup)
  const sound = useSettingsStore((s) => s.showPronunciation)
  const setSound = useSettingsStore((s) => s.setShowPronunciation)
  const address = useLyricsAddressStore((s) => s.address)
  const host = useLyricsHost()
  const [changing, setChanging] = useState(false)
  useEffect(() => void useLyricsAddressStore.getState().load(), [])
  return [
    {
      id: "lyrics-online", group: "connections", section: "Lyrics", name: "Look up lyrics online",
      line: `Sends title, artist, album and length to ${host}. Words in your files, or in .lrc files beside them, are always shown without it.`,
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
      line: "Under each line, how it sounds in Latin letters. Made on this computer; not a translation.",
      words: "lyrics words romaji pinyin romanization transliteration latin japanese chinese korean hindi telugu tamil russian",
      control: <Switch label="Show pronunciation" on={sound} onChange={setSound} />,
      press: () => setSound(!sound),
      ...differs(sound, false, setSound),
    },
  ]
}
