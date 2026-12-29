/* The plus beside Playlists, "Bring in from elsewhere": the same rows as in Settings, Music folders. */
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { SettingRow } from "./SettingRow"
import { useMoveIn } from "./useMoveIn"
import "./settings.css"

export function MoveInWindow({ onClose }: { onClose: () => void }) {
  const { settings, dialogs, found } = useMoveIn(onClose)
  return (
    <>
      <Dialog open={!found} onOpenChange={(open) => { if (!open && !found) onClose() }}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Playlists from elsewhere</DialogTitle>
            <DialogDescription>Songs you do not have stand as gray rows and fill in when they arrive.</DialogDescription>
          </DialogHeader>
          <div>{settings.map((s) => <SettingRow key={s.id} setting={s} />)}</div>
        </DialogContent>
      </Dialog>
      {dialogs}
    </>
  )
}
