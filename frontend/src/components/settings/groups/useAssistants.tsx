import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { useSettingsStore } from "@/stores/settingsStore"
import { Switch } from "../controls"
import { differs, type Setting } from "../setting"

interface Command {
  command: string
  args: string[]
}

/** What an assistant is given: the usual shape of an MCP client's configuration. */
export const config = ({ command, args }: Command) => JSON.stringify({ mcpServers: { aurora: { command, args } } }, null, 2)

function Paste() {
  const [text, setText] = useState("")
  useEffect(() => {
    api.get<Command>("/assistant/command").then((c) => setText(config(c)), () => {})
  }, [])
  if (!text) return null
  const copy = () =>
    void navigator.clipboard.writeText(text).then(() => toast.success("Copied"), () => toast.error("Copying is not allowed here"))
  return (
    <div className="set-paste">
      <p className="set-line">Add this to your assistant, and keep Aurora open.</p>
      <pre>{text}</pre>
      <button type="button" className="btn-sec btn-sm" onClick={copy}>Copy</button>
    </div>
  )
}

export function useAssistants(): Setting[] {
  const on = useSettingsStore((s) => s.assistant)
  const set = useSettingsStore((s) => s.setAssistant)
  return [
    {
      id: "assistant", group: "connections", section: "Assistants", name: "Let an assistant control Aurora",
      line: "It can search, play, queue, make playlists and add tags. It cannot delete, change settings or see your files or sign-ins. What it reads goes where the assistant sends it.",
      words: "assistant ai agent mcp claude control automation",
      control: <Switch label="Let an assistant control Aurora" on={on} onChange={set} />,
      press: () => set(!on),
      below: on ? <Paste /> : undefined,
      ...differs(on, false, set),
    },
  ]
}
