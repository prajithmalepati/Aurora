import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ColourSwatches } from "@/components/playlists/ColourSwatches"
import { useSmartPlaylistStore } from "@/stores/smartPlaylistStore"
import { toast } from "@/lib/toast"

/**
 * Resolve the effective query for an edit PATCH.
 * Returns the supplied query unchanged if nonblank (after trim);
 * otherwise falls back to the stored query from the smart playlist.
 */
// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function resolveEditQuery(supplied: string, stored: string): string {
  return supplied.trim() ? supplied : stored
}

/** Build the PATCH payload for updating an existing smart playlist. */
// eslint-disable-next-line react-refresh/only-export-components -- helper shared with sibling modules; splitting the file is out of scope
export function buildUpdatePatch(fields: {
  name: string
  color: string
  emoji: string
  query: string
}): { name: string; color: string | null; emoji: string | null; query: string } {
  return {
    name: fields.name.trim(),
    color: fields.color.trim() || null,
    emoji: fields.emoji.trim() || null,
    query: fields.query,
  }
}

interface SaveSmartPlaylistDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The raw query being saved or edited. */
  query: string
  /** Called after a successful create so the parent can navigate to the new view. */
  onCreated?: (definition: { id: number }) => void
  /** What the query does not say exactly as it was picked. */
  notes?: string[]
}

export function SaveSmartPlaylistDialog({ open, onOpenChange, query, onCreated, notes = [] }: SaveSmartPlaylistDialogProps) {
  const editingSmartPlaylist = useSmartPlaylistStore((s) => s.editingSmartPlaylist)
  const createSmartPlaylist = useSmartPlaylistStore((s) => s.createSmartPlaylist)
  const updateSmartPlaylist = useSmartPlaylistStore((s) => s.updateSmartPlaylist)

  const isEditing = editingSmartPlaylist !== null
  const effectiveQuery = isEditing ? resolveEditQuery(query, editingSmartPlaylist.query) : query

  const [name, setName] = useState("")
  const [color, setColor] = useState("")
  const [emoji, setEmoji] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Each opening starts from what is being edited, or empty: set while drawing, so no frame shows old words
  const [filledFor, setFilledFor] = useState({ open: false, editing: editingSmartPlaylist })
  if (filledFor.open !== open || filledFor.editing !== editingSmartPlaylist) {
    setFilledFor({ open, editing: editingSmartPlaylist })
    if (open) {
      setName(editingSmartPlaylist?.name ?? "")
      setColor(editingSmartPlaylist?.color ?? "")
      setEmoji(editingSmartPlaylist?.emoji ?? "")
      setError(null)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    if (!name.trim()) {
      setError("Name is required")
      return
    }

    setSubmitting(true)
    try {
      if (isEditing) {
        await updateSmartPlaylist(editingSmartPlaylist.id, buildUpdatePatch({ name, color, emoji, query: effectiveQuery }))
        toast.success("Smart playlist updated")
        onOpenChange(false)
      } else {
        const created = await createSmartPlaylist({
          name: name.trim(),
          color: color.trim() || undefined,
          emoji: emoji.trim() || undefined,
          query,
        })
        toast.success("Smart playlist created")
        onOpenChange(false)
        onCreated?.(created)
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to save"
      setError(message)
      toast.error(message)
    } finally {
      setSubmitting(false)
    }
  }

  const handleClose = (nextOpen: boolean) => {
    onOpenChange(nextOpen)
    if (!nextOpen) {
      setName("")
      setColor("")
      setEmoji("")
      setError(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>{isEditing ? "Edit smart playlist" : "Save mix"}</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <label htmlFor="mix-name" className="dlg-label">Name</label>
              <Input
                id="mix-name"
                type="text"
                placeholder="My smart playlist"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>

            {isEditing && (
              <>
              <div className="space-y-1">
                <span className="dlg-label">Color</span>
                <ColourSwatches value={color} onChange={setColor} />
              </div>

              <div className="space-y-2">
                <label className="dlg-label">Emoji</label>
                <Input
                  type="text"
                  placeholder="🎸"
                  value={emoji}
                  onChange={(e) => setEmoji(e.target.value)}
                />
              </div>
              </>
            )}

            {/* Read-only query display */}
            <div className="space-y-2">
              <label className="dlg-label">Query</label>
              <div className="rounded-md px-3 py-2 text-[13px] font-mono text-[var(--text-3)] break-all" style={{ background: "var(--fill-soft)" }}>
                {effectiveQuery}
              </div>
              {notes.length > 0 && (
                <ul className="space-y-1 text-[13px] text-[var(--text-2)]" aria-label="How the saved mix differs">
                  {notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </div>

            {error && (
              <div className="text-[13px] text-[var(--danger)]">{error}</div>
            )}
          </div>

          <DialogFooter className="pt-5">
            <Button
              type="button"
              variant="ghost"
              onClick={() => handleClose(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Saving…" : isEditing ? "Save changes" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
