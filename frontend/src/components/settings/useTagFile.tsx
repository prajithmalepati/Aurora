import { useRef, useState } from "react"
import { TagImportDialog, type TagImportPreview } from "@/components/tags/TagImportDialog"
import { onAndroid } from "@/lib/android"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { useSongStore } from "@/stores/songStore"
import { useTagStore } from "@/stores/tagStore"
import { Action } from "./controls"
import type { Setting } from "./setting"

const saying = (e: unknown, otherwise: string) => (e instanceof Error ? e.message : otherwise)

/** The user's tags as a file: saved, and brought back after a look at what would change. */
export function useTagFile(): { settings: Setting[]; dialogs: React.ReactNode } {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<{ doc: unknown; preview: TagImportPreview } | null>(null)
  const [busy, setBusy] = useState(false)
  const [applying, setApplying] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      const data = await api.get<{ exported_at?: string }>("/tags/export")
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }))
      const a = Object.assign(document.createElement("a"), { href: url, download: `aurora-tags-${(data.exported_at ?? new Date().toISOString()).slice(0, 10)}.json` })
      document.body.append(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (e) {
      toast.error(saying(e, "The tags could not be saved"))
    } finally {
      setBusy(false)
    }
  }

  const read = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = e.target.files?.[0]
    e.target.value = ""
    if (!chosen) return
    setBusy(true)
    try {
      const doc: unknown = JSON.parse(await chosen.text())
      setFile({ doc, preview: await api.post<TagImportPreview>("/tags/import?dry_run=1", doc) })
    } catch (err) {
      toast.error(err instanceof SyntaxError ? "That is not a file with tags" : saying(err, "The tags could not be read"))
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    setApplying(true)
    try {
      const { adds } = await api.post<TagImportPreview>("/tags/import", file!.doc)
      toast.success(`${adds} ${adds === 1 ? "tag" : "tags"} added`)
      setFile(null)
      void useTagStore.getState().fetchTags()
      void useSongStore.getState().refetchSongs()
    } catch (e) {
      toast.error(saying(e, "The tags could not be added"))
    } finally {
      setApplying(false)
    }
  }

  return {
    settings: [
      // the window of a phone saves no files
      ...(onAndroid ? [] : [{
        id: "tags-save", group: "folders" as const, more: true, name: "Save your tags to a file", line: "For a new computer, or to be safe.", words: "export backup portable",
        control: <Action busy={busy} onClick={() => void save()}>Save</Action>, press: () => void save(),
      }]),
      {
        id: "tags-read", group: "folders", more: true, name: "Bring tags back from a file", line: "You see what would be added before anything changes.",
        words: "import restore portable", control: <Action busy={busy} onClick={() => input.current?.click()}>Choose a file</Action>, press: () => input.current?.click(),
      },
    ],
    dialogs: (
      <>
        <input ref={input} type="file" accept=".json,application/json" className="hidden" onChange={read} />
        <TagImportDialog open={file !== null} preview={file?.preview ?? null} applying={applying} onApply={() => void apply()} onCancel={() => setFile(null)} />
      </>
    ),
  }
}
