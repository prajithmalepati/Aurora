import { useRef, useState } from "react"
import { ImagePlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { CoverImage } from "@/components/ui/CoverImage"
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Choice, Slider } from "@/components/settings/controls"
import { Curves } from "@/components/settings/Curves"
import { FadePicture } from "@/components/settings/FadePicture"
import "@/components/settings/settings.css"
import { api, dataUrlToBlob, getBaseUrl, withToken } from "@/lib/api"
import { toast } from "@/lib/toast"
import { usePlaylistStore } from "@/stores/playlistStore"
import { useSettingsStore } from "@/stores/settingsStore"
import type { Playlist } from "@/types"
import { fadeDraft, fadePatch, type FadeDraft, type FadeMode } from "./betweenSongs"
import { ColourSwatches } from "./ColourSwatches"
import "./editPlaylist.css"

interface EditPlaylistDialogProps {
  playlist: Playlist
  /** what stands for a playlist without a picture of its own */
  fallback: React.ReactNode
  onClose: () => void
}

const pictureOf = (p: Playlist) =>
  p.image_url ? withToken(`${getBaseUrl()}${p.image_url}?v=${encodeURIComponent(p.updated_at || "")}`) : null

/** The picture: large, a press or a dropped file changes it. */
function Cover({ image, fallback, onChange }: { image: string | null; fallback: React.ReactNode; onChange: (image: string | null) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const take = (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith("image/")) return void toast.error("That file is not a picture")
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === "string" && onChange(reader.result)
    reader.readAsDataURL(file)
  }
  const choose = () => input.current?.click()

  return (
    <div className="pl-cover">
      <button
        type="button"
        aria-label={image ? "Change the picture" : "Choose a picture"}
        data-over={over || undefined}
        onClick={choose}
        onDragOver={(e) => {
          e.preventDefault()
          setOver(true)
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault()
          setOver(false)
          take(e.dataTransfer.files[0])
        }}
      >
        <CoverImage src={image} alt="" className="h-full w-full object-cover" fallback={fallback} />
        <span><ImagePlus className="h-6 w-6" aria-hidden="true" />{image ? "Change" : "Choose or drop a picture"}</span>
      </button>
      <div>
        <button type="button" className="btn-sec btn-sm" onClick={choose}>{image ? "Change" : "Choose a picture"}</button>
        {image && <button type="button" className="btn-quiet btn-sm" onClick={() => onChange(null)}>Remove</button>}
      </div>
      <input
        ref={input} type="file" accept="image/*" className="hidden"
        onChange={(e) => {
          take(e.target.files?.[0])
          e.target.value = ""
        }}
      />
    </div>
  )
}

function BetweenSongs({ draft, onChange }: { draft: FadeDraft; onChange: (draft: FadeDraft) => void }) {
  const enabled = useSettingsStore((s) => s.crossfadeEnabled)
  const seconds = useSettingsStore((s) => s.crossfadeDuration)
  return (
    <div className="pl-fade">
      <div className="pl-fade-head">
        <span className="dlg-label">Between songs</span>
        <Choice<FadeMode>
          name="between" label="Between songs" value={draft.mode} onChange={(mode) => onChange({ ...draft, mode })}
          options={[["settings", "As in Settings"], ["own", "Own"], ["none", "No fade"]]}
        />
      </div>
      {draft.mode === "settings" && <p>{enabled ? `Now: songs fade over ${seconds} s.` : "Now: no fade."}</p>}
      {draft.mode === "none" && <p>Each song starts when the one before it has ended.</p>}
      {draft.mode === "own" && (
        <>
          <div className="pl-fade-length">
            <span className="text-[13px] text-[var(--text-2)]">Length of the fade</span>
            <Slider label="Length of the fade" value={draft.seconds} min={1} max={12} text={`${draft.seconds} s`} onChange={(s) => onChange({ ...draft, seconds: s })} />
          </div>
          <Curves name="playlist-shape" value={draft.curve} onChange={(curve) => onChange({ ...draft, curve })} />
          <FadePicture seconds={draft.seconds} curve={draft.curve} />
        </>
      )}
    </div>
  )
}

/** Uploads or removes the picture, when it was changed. */
async function savePicture(playlist: Playlist, image: string | null, was: string | null) {
  if (image === was) return
  let url: string | null = null
  if (image) {
    const blob = dataUrlToBlob(image)
    const ext = blob.type === "image/png" ? "png" : blob.type === "image/gif" ? "gif" : blob.type === "image/webp" ? "webp" : "jpg"
    const form = new FormData()
    form.append("file", blob, `image.${ext}`)
    url = (await api.upload<{ data: { image_url: string } }>(`/playlists/${playlist.id}/image`, form)).data.image_url
  } else {
    await api.delete(`/playlists/${playlist.id}/image`)
  }
  // the head of the page shows it without waiting for a reload
  const { activePlaylist } = usePlaylistStore.getState()
  if (activePlaylist?.id === playlist.id) usePlaylistStore.setState({ activePlaylist: { ...activePlaylist, image_url: url } })
}

/** Mount it to open it: what is typed starts from the playlist as it is then. */
export function EditPlaylistDialog({ playlist, fallback, onClose }: EditPlaylistDialogProps) {
  const [was] = useState(() => {
    const s = useSettingsStore.getState()
    return {
      image: pictureOf(playlist),
      fade: fadeDraft(playlist, { enabled: s.crossfadeEnabled, duration: s.crossfadeDuration, curve: s.crossfadeCurve }),
    }
  })
  const [name, setName] = useState(playlist.name)
  const [colour, setColour] = useState(playlist.color ?? "")
  const [emoji, setEmoji] = useState(playlist.emoji ?? "")
  const [askEmoji, setAskEmoji] = useState(!!playlist.emoji)
  const [image, setImage] = useState(was.image)
  const [fade, setFade] = useState(was.fade)
  const [saving, setSaving] = useState(false)

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!name.trim()) return void toast.error("Name is required")
    setSaving(true)
    try {
      await savePicture(playlist, image, was.image)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The picture could not be saved")
      return setSaving(false)
    }
    try {
      await usePlaylistStore.getState().updatePlaylist(playlist.id, {
        name: name.trim(),
        color: colour,
        emoji: emoji.trim(),
        ...fadePatch(was.fade, fade),
      })
      onClose()
    } catch {
      // the store has said why
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={save}>
          <DialogHeader>
            <DialogTitle>Edit playlist</DialogTitle>
          </DialogHeader>

          <div className="pl-edit">
            <Cover image={image} fallback={fallback} onChange={setImage} />
            <div className="min-w-0 space-y-4">
              <div className="space-y-2">
                <label htmlFor="playlist-name" className="dlg-label">Name</label>
                <Input id="playlist-name" type="text" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="space-y-1">
                <span className="dlg-label">Colour</span>
                <ColourSwatches value={colour} onChange={setColour} />
              </div>
              {askEmoji ? (
                <div className="space-y-2">
                  <label htmlFor="playlist-emoji" className="dlg-label">Emoji</label>
                  <Input id="playlist-emoji" type="text" className="w-24" value={emoji} onChange={(e) => setEmoji(e.target.value)} />
                </div>
              ) : (
                <button type="button" className="btn-quiet btn-sm -ml-2" onClick={() => setAskEmoji(true)}>Add an emoji</button>
              )}
            </div>
          </div>

          <BetweenSongs draft={fade} onChange={setFade} />

          <DialogFooter className="pl-foot">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={saving}>{saving ? "Saving…" : "Save"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
