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
import { usePlaylistStore } from "@/stores/playlistStore"
import { PlaylistImagePicker } from "@/components/playlists/PlaylistImagePicker"
import { api, dataUrlToBlob } from "@/lib/api"
import { toast } from "@/lib/toast"

interface CreatePlaylistDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** to the playlists of other services */
  onElsewhere: () => void
}

export function CreatePlaylistDialog({ open, onOpenChange, onElsewhere }: CreatePlaylistDialogProps) {
  const [name, setName] = useState("")
  const [imageDataUrl, setImageDataUrl] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const createPlaylist = usePlaylistStore((state) => state.createPlaylist)

  const handleSubmit = async (e: React.SubmitEvent) => {
    e.preventDefault()
    setError(null)

    if (!name.trim()) {
      setError("Name is required")
      return
    }

    try {
      const newId = await createPlaylist({ name: name.trim() })
      if (imageDataUrl?.startsWith("data:")) {
        const blob = dataUrlToBlob(imageDataUrl)
        const ext =
          blob.type === "image/png" ? "png"
          : blob.type === "image/gif" ? "gif"
          : blob.type === "image/webp" ? "webp"
          : "jpg"
        const formData = new FormData()
        formData.append("file", blob, `image.${ext}`)
        try {
          await api.upload(`/playlists/${newId}/image`, formData)
          await usePlaylistStore.getState().fetchPlaylists()
        } catch {
          // Create again would only say the name is taken
          toast.error("The playlist is there, its picture could not be added")
        }
      }
      setName("")
      setImageDataUrl(null)
      onOpenChange(false)
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to create playlist"
      setError(message)
      toast.error(message)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        onOpenChange(open)
        if (!open) {
          setName("")
          setImageDataUrl(null)
          setError(null)
        }
      }}
    >
      <DialogContent>
        <form onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle>New playlist</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 pt-4">
            <div className="space-y-2">
              <label htmlFor="new-playlist-name" className="dlg-label">Name</label>
              <Input
                id="new-playlist-name"
                type="text"
                placeholder="My playlist"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
              />
            </div>

            <div className="space-y-2">
              <span className="dlg-label">Cover (optional)</span>
              <PlaylistImagePicker
                name={name}
                imageDataUrl={imageDataUrl}
                onImageChange={setImageDataUrl}
              />
            </div>

            {error && (
              <div className="text-[13px] text-[var(--danger)]">{error}</div>
            )}
          </div>

          <DialogFooter className="pt-5">
            <Button type="button" variant="ghost" className="sm:mr-auto" onClick={onElsewhere}>
              Bring in from elsewhere
            </Button>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
