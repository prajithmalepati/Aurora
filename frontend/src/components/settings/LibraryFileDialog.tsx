import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { addedWords, type Added } from "@/lib/libraryFile"

interface LibraryFileDialogProps {
  /** what the chosen file would add; null while none is chosen */
  look: Added | null
  busy: boolean
  onBring: () => void
  onCancel: () => void
}

/** What a library file adds, before it does. */
export function LibraryFileDialog({ look, busy, onBring, onCancel }: LibraryFileDialogProps) {
  const words = look ? addedWords(look) : []
  const missing = look ? look.songs - look.found : 0
  return (
    <Dialog open={look !== null} onOpenChange={(open) => void (!open && !busy && onCancel())}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{words.length ? "This comes into your library" : "You have all of it"}</DialogTitle>
          <DialogDescription>
            {words.length ? "What you have stays as it is." : "There is nothing in this file that your library does not have."}
          </DialogDescription>
        </DialogHeader>
        {words.length > 0 && (
          <ul className="space-y-1.5 text-[14px] text-[var(--text)] tabular-nums">
            {words.map((line) => <li key={line}>{line}</li>)}
          </ul>
        )}
        {missing > 0 && look && (
          <div className="space-y-2 border-t border-[var(--hair)] pt-3 text-[13px] text-[var(--text-2)]">
            <p>
              {missing === 1 ? "1 song of the file is" : `${missing.toLocaleString()} songs of the file are`} not in this library.
              {" "}In your playlists they wait for a file of theirs. Open this file again once you have them, and they get their tags and plays.
            </p>
            {look.not_found.length > 0 && (
              <ul className="max-h-[120px] space-y-1 overflow-y-auto">
                {look.not_found.map((name, i) => <li key={i} className="truncate">{name}</li>)}
              </ul>
            )}
          </div>
        )}
        <DialogFooter className="pt-2">
          {words.length > 0 ? (
            <>
              <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
              <Button type="button" variant="primary" onClick={onBring} disabled={busy}>{busy ? "Bringing in…" : "Bring it in"}</Button>
            </>
          ) : (
            <Button type="button" variant="primary" onClick={onCancel}>Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
