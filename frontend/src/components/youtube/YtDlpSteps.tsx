/* Installing yt-dlp by hand, where the system has no installer Aurora could ask, or the listener would rather. */
import { useEffect } from "react"
import { Copy } from "lucide-react"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { useAddonStore } from "@/stores/addonStore"
import type { Addon, ApiResponse } from "@/types"
import { stepsFor } from "./installLine"

/** how often it is looked for while the steps are on screen */
const LOOK_MS = 2500

/** Without a word when that fails: nobody has pressed anything. */
const lookAgain = () => api.get<ApiResponse<Addon[]>>("/addons").then(({ data }) => useAddonStore.setState({ addons: data }), () => {})

export function YtDlpSteps() {
  // eslint-disable-next-line aurora/no-new-effect -- what is installed on the computer is asked for while the steps are there
  useEffect(() => {
    const timer = setInterval(() => void (document.visibilityState === "visible" && lookAgain()), LOOK_MS)
    return () => clearInterval(timer)
  }, [])
  const { open, line } = stepsFor(navigator.platform)
  const copy = () => void navigator.clipboard.writeText(line).then(() => toast.success("Copied"), () => toast.error("Copying is not allowed here"))
  return (
    <ol className="steps">
      <li>{open}</li>
      <li>
        Paste this line there and press Enter:
        <span className="steps-line">
          <code>{line}</code>
          <button type="button" className="btn-sec btn-sm" onClick={copy}>
            <Copy size={14} strokeWidth={1.75} aria-hidden="true" /> Copy
          </button>
        </span>
      </li>
      <li>Come back here. Aurora notices when it is installed.</li>
    </ol>
  )
}
