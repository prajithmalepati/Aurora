import { onAndroid } from "@/lib/android"
import { useSettingsStore } from "@/stores/settingsStore"
import { AssistantPaste } from "../AssistantPaste"
import { Switch } from "../controls"
import { differs, type Setting } from "../setting"

export function useAssistants(): Setting[] {
  const on = useSettingsStore((s) => s.assistant)
  const set = useSettingsStore((s) => s.setAssistant)
  // the assistant is a program beside Aurora on a computer
  if (onAndroid) return []
  return [
    {
      id: "assistant", group: "connections", section: "Assistants", name: "Let an assistant control Aurora",
      line: "It can search, play, queue, make playlists and add or remove tags. It cannot delete, change settings or see your files or sign-ins. What it reads goes where the assistant sends it.",
      words: "assistant ai agent mcp claude control automation",
      control: <Switch label="Let an assistant control Aurora" on={on} onChange={set} />,
      press: () => set(!on),
      below: on ? <AssistantPaste /> : undefined,
      ...differs(on, false, set),
    },
  ]
}
