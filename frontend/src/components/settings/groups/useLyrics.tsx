import { useSettingsStore } from "@/stores/settingsStore"
import { Switch } from "../controls"
import type { Setting } from "../setting"

export function useLyrics(): Setting[] {
  const on = useSettingsStore((s) => s.lyricsOnlineLookup)
  const set = useSettingsStore((s) => s.setLyricsOnlineLookup)
  return [
    {
      id: "lyrics-online", group: "connections", section: "Lyrics", name: "Look up lyrics online",
      line: "Sends title, artist, album and length to lrclib.net. Words in your files, or in .lrc files beside them, are always shown without it.",
      words: "lyrics words karaoke lrc lrclib internet text",
      control: <Switch label="Look up lyrics online" on={on} onChange={set} />,
      press: () => set(!on),
      reset: on ? () => set(false) : undefined,
    },
  ]
}
