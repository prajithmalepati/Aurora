import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { TagImportDialog, type TagImportPreview } from "@/components/tags/TagImportDialog"
import { api } from "@/lib/api"
import { toast } from "@/lib/toast"
import { useTagStore } from "@/stores/tagStore"
import { useSongStore } from "@/stores/songStore"

/** Tag export and import. Row borrows the "Manual skip fade" row in SettingsView. */
export function TagPortabilitySection() {
  const fileRef = useRef<HTMLInputElement>(null)
  const [doc, setDoc] = useState<unknown>(null)
  const [preview, setPreview] = useState<TagImportPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [applying, setApplying] = useState(false)
  const fetchTags = useTagStore((s) => s.fetchTags)
  const fetchSongs = useSongStore((s) => s.fetchSongs)

  // Same blob + anchor download the playlist export uses.
  const handleExport = async () => {
    setBusy(true)
    try {
      const data = await api.get<{ exported_at?: string }>("/tags/export")
      const date = (data.exported_at ?? new Date().toISOString()).slice(0, 10)
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `aurora-tags-${date}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Export failed")
    } finally {
      setBusy(false)
    }
  }

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    setBusy(true)
    try {
      const parsed: unknown = JSON.parse(await file.text())
      const result = await api.post<TagImportPreview>("/tags/import?dry_run=1", parsed)
      setDoc(parsed)
      setPreview(result)
    } catch (err: unknown) {
      toast.error(err instanceof SyntaxError ? "That file is not valid JSON" : err instanceof Error ? err.message : "Import failed")
    } finally {
      setBusy(false)
    }
  }

  const close = () => {
    setPreview(null)
    setDoc(null)
  }

  const handleApply = async () => {
    setApplying(true)
    try {
      const result = await api.post<TagImportPreview>("/tags/import", doc)
      toast.success(`Added ${result.adds} tag${result.adds === 1 ? "" : "s"}`)
      close()
      void fetchTags()
      void fetchSongs()
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : "Import failed")
    } finally {
      setApplying(false)
    }
  }

  return (
    <div className="px-5 py-4 border-t border-[var(--aurora-rim)] flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="text-[13px] text-[var(--aurora-text)] font-medium">Portable tags</p>
        <p className="text-[11px] text-[var(--aurora-text-secondary)] mt-0.5">
          Save your tags to a file, or bring them back later. Your music files are never changed.
        </p>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <Button type="button" variant="ghost" size="sm" onClick={handleExport} disabled={busy}>
          Export tags
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => fileRef.current?.click()} disabled={busy}>
          Import tags
        </Button>
      </div>
      <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={handleFile} />
      <TagImportDialog
        open={preview !== null}
        preview={preview}
        applying={applying}
        onApply={handleApply}
        onCancel={close}
      />
    </div>
  )
}
