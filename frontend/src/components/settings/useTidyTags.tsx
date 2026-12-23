import { useState } from "react"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import type { ApiResponse } from "@/types"
import { Action } from "./controls"
import type { Setting } from "./setting"
import { TidyDialog, type TidyTag } from "./TidyDialog"

export function useTidyTags(): { settings: Setting[]; dialogs: React.ReactNode } {
  const [tags, setTags] = useState<TidyTag[] | null>(null)
  const [busy, setBusy] = useState(false)

  const open = async () => {
    setBusy(true)
    try {
      setTags((await api.get<ApiResponse<TidyTag[]>>("/tags/tidy")).data)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The tags could not be read")
    } finally {
      setBusy(false)
    }
  }

  return {
    settings: [
      {
        id: "tags-tidy", group: "folders", more: true, name: "Tidy up tags", line: "Choose which tags to remove. Your songs stay.",
        words: "tags remove delete genre clean", control: <Action busy={busy} onClick={() => void open()}>Tidy up</Action>, press: () => void open(),
      },
    ],
    dialogs: tags && <TidyDialog tags={tags} onClose={() => setTags(null)} />,
  }
}
