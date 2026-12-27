import { onAndroid } from "@/lib/android"
import { useSettingsStore } from "@/stores/settingsStore"
import { Switch } from "../controls"
import { differs, type Setting } from "../setting"

const NAME = "Let other programs on this computer ask Aurora to look for new songs"

export function useTools(): Setting[] {
  const on = useSettingsStore((s) => s.tools)
  const set = useSettingsStore((s) => s.setTools)
  // other programs on a phone cannot reach it
  if (onAndroid) return []
  return [
    {
      id: "tools", group: "connections", section: "Other programs", name: NAME,
      line: "They can have a folder of your library looked through, and hear how many songs were found. They cannot play, change anything or see your songs.",
      words: "tool program script download api key automation scan rescan",
      control: <Switch label={NAME} on={on} onChange={set} />,
      press: () => set(!on),
      below: on ? <p className="set-line">The port and the key are in the file tools.json in Aurora's data folder, while Aurora is open.</p> : undefined,
      ...differs(on, false, set),
    },
  ]
}
