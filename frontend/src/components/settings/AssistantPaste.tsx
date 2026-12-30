import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import { config, type StartLine } from "@/lib/assistantConfig"
import { toast } from "@/lib/toast"

/** The configuration to hand an assistant, while one is let in. */
export function AssistantPaste() {
  const [text, setText] = useState("")
  useEffect(() => {
    api.get<StartLine>("/assistant/command").then((c) => setText(config(c)), () => {})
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
