import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"

export interface TagImportPreview {
  adds: number
  already_present: number
  unmatched: { path: string; title: string; artist: string }[]
  new_tags: string[]
  matched_by: { path: number; title_artist_duration: number }
}

const UNMATCHED_SHOWN = 20

interface TagImportDialogProps {
  open: boolean
  preview: TagImportPreview | null
  applying: boolean
  onApply: () => void
  onCancel: () => void
}

/** Dry-run preview for tag import. Result box borrows ScanDialog's results panel. */
export function TagImportDialog({ open, preview, applying, onApply, onCancel }: TagImportDialogProps) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !applying) onCancel() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import tags</DialogTitle>
          <DialogDescription>
            Review what will change. Tags are only ever added, never removed.
          </DialogDescription>
        </DialogHeader>

        {preview && (
          <div
            className="rounded-lg p-4 space-y-3 min-w-0"
            style={{
              background: "var(--aurora-surface-inset)",
              boxShadow: "inset 0 0 0 1px var(--aurora-rim)",
            }}
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[13px]">
                <span
                  className="w-1.5 h-1.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: "var(--aurora-accent-interactive-hover)", boxShadow: "0 0 6px var(--aurora-accent-interactive-hover)" }}
                />
                <span className="text-[var(--aurora-text)] tabular-nums">{preview.adds} to add</span>
              </div>
              <div className="flex items-center gap-2 text-[13px]">
                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--aurora-text-tertiary)]" />
                <span className="text-[var(--aurora-text-secondary)] tabular-nums">
                  {preview.already_present} already present
                </span>
              </div>
              <div className="flex items-center gap-2 text-[13px]">
                <span className="w-1.5 h-1.5 rounded-full flex-shrink-0 bg-[var(--aurora-text-tertiary)]" />
                <span className="text-[var(--aurora-text-secondary)] tabular-nums">
                  {preview.unmatched.length} not found in your library
                </span>
              </div>
            </div>

            {preview.new_tags.length > 0 && (
              <div className="pt-3" style={{ borderTop: "1px solid var(--aurora-rim)" }}>
                <div className="label-micro text-[9.5px] mb-2">
                  New tags <span className="tabular-nums">({preview.new_tags.length})</span>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-[88px] overflow-y-auto">
                  {preview.new_tags.map((t) => (
                    <span key={t} className="aurora-chip">{t}</span>
                  ))}
                </div>
              </div>
            )}

            {preview.unmatched.length > 0 && (
              <div className="pt-3" style={{ borderTop: "1px solid var(--aurora-rim)" }}>
                <div className="label-micro text-[9.5px] mb-2">
                  Not found{" "}
                  <span className="tabular-nums">
                    (showing {Math.min(UNMATCHED_SHOWN, preview.unmatched.length)} of {preview.unmatched.length})
                  </span>
                </div>
                <ul className="space-y-1 max-h-[120px] overflow-y-auto">
                  {preview.unmatched.slice(0, UNMATCHED_SHOWN).map((u, i) => (
                    <li key={i} className="text-[11px] text-[var(--aurora-text-secondary)] truncate">
                      <span className="text-[var(--aurora-text)]">{u.title || u.path}</span>
                      {u.artist ? ` — ${u.artist}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter className="pt-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={applying}>
            Cancel
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={onApply}
            disabled={applying || !preview || preview.adds === 0}
          >
            {applying ? "Applying…" : preview && preview.adds === 0 ? "Nothing to add" : "Apply"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
